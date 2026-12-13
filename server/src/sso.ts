import * as crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { decryptSecret, encryptSecret, generateId, hashOpaqueToken, signJwt, type UserRole } from './auth';

export interface OidcConfigRecord {
  organizationId: string;
  issuerUrl: string;
  clientId: string;
  hasClientSecret: boolean;
  authorizationEndpoint?: string;
  tokenEndpoint?: string;
  userinfoEndpoint?: string;
  allowedDomains: string[];
  defaultRole: UserRole;
  enabled: boolean;
}

interface PendingPkceState {
  orgId: string;
  codeVerifier: string;
  redirectUri: string;
  expiresAt: number;
}

const pendingStates = new Map<string, PendingPkceState>();

export function ensureSsoAndScimTables(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS org_sso_configs (
      organization_id TEXT PRIMARY KEY,
      issuer_url TEXT NOT NULL,
      client_id TEXT NOT NULL,
      client_secret_enc TEXT,
      authorization_endpoint TEXT,
      token_endpoint TEXT,
      userinfo_endpoint TEXT,
      allowed_domains_json TEXT NOT NULL DEFAULT '[]',
      default_role TEXT NOT NULL DEFAULT 'end_user',
      enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS org_scim_tokens (
      organization_id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
    );
  `);
}

export async function discoverOidcMetadata(issuerUrl: string): Promise<{
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint?: string;
}> {
  const cleanIssuer = issuerUrl.replace(/\/$/, '');
  const discoveryUrl = cleanIssuer.endsWith('/.well-known/openid-configuration')
    ? cleanIssuer
    : `${cleanIssuer}/.well-known/openid-configuration`;

  const res = await fetch(discoveryUrl, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) {
    throw new Error(`OIDC discovery failed (${res.status}) for ${discoveryUrl}`);
  }
  const meta = (await res.json()) as any;
  if (!meta.authorization_endpoint || !meta.token_endpoint) {
    throw new Error('OIDC discovery response missing authorization_endpoint or token_endpoint');
  }
  return {
    authorization_endpoint: meta.authorization_endpoint,
    token_endpoint: meta.token_endpoint,
    userinfo_endpoint: meta.userinfo_endpoint,
  };
}

export function upsertOidcConfig(
  db: DatabaseSync,
  orgId: string,
  input: {
    issuerUrl: string;
    clientId: string;
    clientSecret?: string;
    authorizationEndpoint?: string;
    tokenEndpoint?: string;
    userinfoEndpoint?: string;
    allowedDomains?: string[];
    defaultRole?: UserRole;
    enabled?: boolean;
  }
): OidcConfigRecord {
  const existing = db
    .prepare('SELECT client_secret_enc FROM org_sso_configs WHERE organization_id = ?')
    .get(orgId) as { client_secret_enc?: string } | undefined;

  const secretEnc = input.clientSecret?.trim()
    ? encryptSecret(input.clientSecret.trim())
    : existing?.client_secret_enc || null;

  const now = new Date().toISOString();
  const allowedDomains = Array.isArray(input.allowedDomains)
    ? input.allowedDomains.map((d) => d.trim().toLowerCase()).filter(Boolean)
    : [];
  const defaultRole: UserRole =
    input.defaultRole === 'technician' || input.defaultRole === 'org_admin'
      ? input.defaultRole
      : 'end_user';

  db.prepare(
    `INSERT INTO org_sso_configs (
      organization_id, issuer_url, client_id, client_secret_enc,
      authorization_endpoint, token_endpoint, userinfo_endpoint,
      allowed_domains_json, default_role, enabled, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(organization_id) DO UPDATE SET
      issuer_url = excluded.issuer_url,
      client_id = excluded.client_id,
      client_secret_enc = excluded.client_secret_enc,
      authorization_endpoint = excluded.authorization_endpoint,
      token_endpoint = excluded.token_endpoint,
      userinfo_endpoint = excluded.userinfo_endpoint,
      allowed_domains_json = excluded.allowed_domains_json,
      default_role = excluded.default_role,
      enabled = excluded.enabled,
      updated_at = excluded.updated_at`
  ).run(
    orgId,
    input.issuerUrl.trim(),
    input.clientId.trim(),
    secretEnc,
    input.authorizationEndpoint || null,
    input.tokenEndpoint || null,
    input.userinfoEndpoint || null,
    JSON.stringify(allowedDomains),
    defaultRole,
    input.enabled === false ? 0 : 1,
    now
  );

  return getOidcConfig(db, orgId)!;
}

export function getOidcConfig(db: DatabaseSync, orgId: string): OidcConfigRecord | null {
  const row = db
    .prepare('SELECT * FROM org_sso_configs WHERE organization_id = ?')
    .get(orgId) as any;
  if (!row) return null;
  return {
    organizationId: row.organization_id,
    issuerUrl: row.issuer_url,
    clientId: row.client_id,
    hasClientSecret: Boolean(row.client_secret_enc),
    authorizationEndpoint: row.authorization_endpoint || undefined,
    tokenEndpoint: row.token_endpoint || undefined,
    userinfoEndpoint: row.userinfo_endpoint || undefined,
    allowedDomains: JSON.parse(row.allowed_domains_json || '[]'),
    defaultRole: row.default_role,
    enabled: Boolean(row.enabled),
  };
}

export async function buildOidcAuthorizeUrl(
  db: DatabaseSync,
  orgId: string,
  redirectUri: string
): Promise<{ authorizeUrl: string; state: string }> {
  const row = db
    .prepare('SELECT * FROM org_sso_configs WHERE organization_id = ? AND enabled = 1')
    .get(orgId) as any;
  if (!row) throw new Error('OIDC SSO is not enabled for this organization.');

  let authEndpoint = row.authorization_endpoint as string | null;
  let tokenEndpoint = row.token_endpoint as string | null;
  let userinfoEndpoint = row.userinfo_endpoint as string | null;

  if (!authEndpoint || !tokenEndpoint) {
    const discovered = await discoverOidcMetadata(row.issuer_url);
    authEndpoint = discovered.authorization_endpoint;
    tokenEndpoint = discovered.token_endpoint;
    userinfoEndpoint = discovered.userinfo_endpoint || null;
    db.prepare(
      'UPDATE org_sso_configs SET authorization_endpoint = ?, token_endpoint = ?, userinfo_endpoint = ? WHERE organization_id = ?'
    ).run(authEndpoint, tokenEndpoint, userinfoEndpoint, orgId);
  }

  const state = crypto.randomBytes(16).toString('base64url');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

  pendingStates.set(state, {
    orgId,
    codeVerifier,
    redirectUri,
    expiresAt: Date.now() + 10 * 60 * 1000,
  });

  const url = new URL(authEndpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', row.client_id);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('scope', 'openid profile email');
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');

  return { authorizeUrl: url.toString(), state };
}

export async function handleOidcCallback(
  db: DatabaseSync,
  code: string,
  state: string
): Promise<{ token: string; user: any; organization: any }> {
  const pending = pendingStates.get(state);
  pendingStates.delete(state);
  if (!pending || pending.expiresAt < Date.now()) {
    throw new Error('Invalid or expired OIDC state parameter.');
  }

  const ssoRow = db
    .prepare('SELECT * FROM org_sso_configs WHERE organization_id = ? AND enabled = 1')
    .get(pending.orgId) as any;
  if (!ssoRow || !ssoRow.token_endpoint) {
    throw new Error('OIDC configuration incomplete.');
  }

  const clientSecret = ssoRow.client_secret_enc ? decryptSecret(ssoRow.client_secret_enc) : null;
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: pending.redirectUri,
    client_id: ssoRow.client_id,
    code_verifier: pending.codeVerifier,
  });
  if (clientSecret) form.set('client_secret', clientSecret);

  const tokenRes = await fetch(ssoRow.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  const tokenJson = (await tokenRes.json().catch(() => ({}))) as any;
  if (!tokenRes.ok || (!tokenJson.id_token && !tokenJson.access_token)) {
    throw new Error(tokenJson.error_description || 'OIDC token exchange failed.');
  }

  let claims: any = {};
  if (tokenJson.id_token) {
    const payloadB64 = String(tokenJson.id_token).split('.')[1];
    if (payloadB64) {
      claims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8'));
    }
  }
  if (!claims.email && ssoRow.userinfo_endpoint && tokenJson.access_token) {
    const infoRes = await fetch(ssoRow.userinfo_endpoint, {
      headers: { Authorization: `Bearer ${tokenJson.access_token}` },
    });
    if (infoRes.ok) claims = { ...claims, ...(await infoRes.json()) };
  }

  const email = String(claims.email || claims.preferred_username || '').trim().toLowerCase();
  if (!email || !email.includes('@')) {
    throw new Error('Identity provider did not return a valid email claim.');
  }

  const allowedDomains = JSON.parse(ssoRow.allowed_domains_json || '[]') as string[];
  const domain = email.split('@')[1];
  if (allowedDomains.length > 0 && !allowedDomains.includes(domain)) {
    throw new Error(`Email domain "${domain}" is not permitted by this organization's SSO policy.`);
  }

  const name = String(claims.name || email.split('@')[0]);
  const avatar = name
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .toUpperCase()
    .slice(0, 2) || 'U';

  let user = db
    .prepare('SELECT * FROM users WHERE email = ? AND organization_id = ?')
    .get(email, pending.orgId) as any;

  if (!user) {
    const id = generateId('USR');
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO users (id, organization_id, email, name, avatar, role, password_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, pending.orgId, email, name, avatar, ssoRow.default_role || 'end_user', 'sso-jit-only', now);
    user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  }

  const org = db.prepare('SELECT * FROM organizations WHERE id = ?').get(pending.orgId) as any;
  const token = signJwt({
    sub: user.id,
    orgId: user.organization_id,
    role: user.role,
    email: user.email,
    name: user.name,
  });

  return {
    token,
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      avatar: user.avatar,
      role: user.role,
    },
    organization: {
      id: org.id,
      name: org.name,
      aiOpsPolicy: org.ai_ops_policy,
      hasGeminiApiKey: Boolean(org.gemini_api_key_enc || process.env.GEMINI_API_KEY),
    },
  };
}

export function rotateScimToken(db: DatabaseSync, orgId: string): string {
  const token = `fxscim_${crypto.randomBytes(24).toString('base64url')}`;
  const hash = hashOpaqueToken(token);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO org_scim_tokens (organization_id, token_hash, created_at)
     VALUES (?, ?, ?)
     ON CONFLICT(organization_id) DO UPDATE SET token_hash = excluded.token_hash, created_at = excluded.created_at`
  ).run(orgId, hash, now);
  return token;
}

export function verifyScimToken(db: DatabaseSync, bearerToken: string): string | null {
  if (!bearerToken) return null;
  const row = db
    .prepare('SELECT organization_id FROM org_scim_tokens WHERE token_hash = ?')
    .get(hashOpaqueToken(bearerToken)) as { organization_id: string } | undefined;
  return row?.organization_id || null;
}

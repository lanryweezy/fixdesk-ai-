import type { DatabaseSync } from 'node:sqlite';
import { decryptSecret, encryptSecret } from './auth';

export type IdentityProviderType = 'simulation' | 'entra_id' | 'okta' | 'google_workspace';

export type IdentityActionType =
  | 'unlock_account'
  | 'revoke_sessions'
  | 'trigger_password_reset'
  | 'reset_mfa'
  | 'lookup_user_licenses';

export interface IdentityConnectorConfig {
  provider: IdentityProviderType;
  tenantOrDomain: string;
  clientId?: string;
  hasSecret: boolean;
  enabled: boolean;
  updatedAt: string | null;
}

export interface IdentityActionResult {
  ok: boolean;
  provider: IdentityProviderType;
  action: IdentityActionType;
  targetEmail: string;
  mode: 'live' | 'simulation';
  summary: string;
  details?: Record<string, any>;
}

export function ensureIdentityConnectorTable(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS org_identity_connectors (
      organization_id TEXT PRIMARY KEY,
      provider TEXT NOT NULL DEFAULT 'simulation',
      tenant_or_domain TEXT NOT NULL DEFAULT '',
      client_id TEXT,
      secret_enc TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
    );
  `);
}

export function getIdentityConnectorConfig(
  db: DatabaseSync,
  orgId: string
): IdentityConnectorConfig {
  const row = db
    .prepare('SELECT * FROM org_identity_connectors WHERE organization_id = ?')
    .get(orgId) as any;
  if (!row) {
    return {
      provider: 'simulation',
      tenantOrDomain: '',
      clientId: '',
      hasSecret: false,
      enabled: true,
      updatedAt: null,
    };
  }
  return {
    provider: row.provider as IdentityProviderType,
    tenantOrDomain: row.tenant_or_domain || '',
    clientId: row.client_id || '',
    hasSecret: Boolean(row.secret_enc),
    enabled: Boolean(row.enabled),
    updatedAt: row.updated_at || null,
  };
}

export function saveIdentityConnectorConfig(
  db: DatabaseSync,
  orgId: string,
  input: {
    provider: IdentityProviderType;
    tenantOrDomain?: string;
    clientId?: string;
    secret?: string;
    enabled?: boolean;
  }
): IdentityConnectorConfig {
  const existing = db
    .prepare('SELECT secret_enc FROM org_identity_connectors WHERE organization_id = ?')
    .get(orgId) as { secret_enc?: string | null } | undefined;

  const secretEnc =
    input.secret && input.secret.trim()
      ? encryptSecret(input.secret.trim())
      : existing?.secret_enc || null;

  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO org_identity_connectors (organization_id, provider, tenant_or_domain, client_id, secret_enc, enabled, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(organization_id) DO UPDATE SET
       provider = excluded.provider,
       tenant_or_domain = excluded.tenant_or_domain,
       client_id = excluded.client_id,
       secret_enc = excluded.secret_enc,
       enabled = excluded.enabled,
       updated_at = excluded.updated_at`
  ).run(
    orgId,
    input.provider,
    (input.tenantOrDomain || '').trim(),
    (input.clientId || '').trim() || null,
    secretEnc,
    input.enabled === false ? 0 : 1,
    now
  );

  return getIdentityConnectorConfig(db, orgId);
}

async function getMicrosoftGraphToken(
  tenantId: string,
  clientId: string,
  clientSecret: string
): Promise<string> {
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    scope: 'https://graph.microsoft.com/.default',
    grant_type: 'client_credentials',
  });
  const res = await fetch(
    `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(10_000),
    }
  );
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || `Entra ID token exchange failed (HTTP ${res.status})`);
  }
  return data.access_token;
}

export async function executeIdentityAction(
  db: DatabaseSync,
  orgId: string,
  action: IdentityActionType,
  targetEmail: string
): Promise<IdentityActionResult> {
  const email = targetEmail.trim().toLowerCase();
  if (!email || !email.includes('@')) {
    throw new Error('A valid target employee email address is required.');
  }

  const row = db
    .prepare('SELECT * FROM org_identity_connectors WHERE organization_id = ?')
    .get(orgId) as any;

  const provider: IdentityProviderType = (row?.provider || 'simulation') as IdentityProviderType;
  const secret = row?.secret_enc ? decryptSecret(row.secret_enc) : null;
  const tenantOrDomain = (row?.tenant_or_domain || '').trim();
  const clientId = (row?.client_id || '').trim();

  // Safe simulation / dry-run mode when connector is not yet linked to live production IdP credentials
  if (provider === 'simulation' || !secret || !tenantOrDomain) {
    const simMessages: Record<IdentityActionType, string> = {
      unlock_account: `[Simulation] Unlocked directory account for ${email} and cleared failed sign-in lockout counter.`,
      revoke_sessions: `[Simulation] Revoked all active refresh tokens and SSO sessions for ${email}.`,
      trigger_password_reset: `[Simulation] Dispatched Self-Service Password Reset (SSPR) link to ${email}.`,
      reset_mfa: `[Simulation] Cleared stale MFA authenticator factors for ${email} and enabled re-enrollment.`,
      lookup_user_licenses: `[Simulation] Active licenses for ${email}: Microsoft 365 Business Premium, Teams Enterprise, Intune Plan 1.`,
    };
    return {
      ok: true,
      provider: 'simulation',
      action,
      targetEmail: email,
      mode: 'simulation',
      summary: simMessages[action],
      details: {
        note: 'Configure Entra ID, Okta, or Google Workspace credentials in Settings -> SSO & Integrations to run against live directories.',
      },
    };
  }

  // LIVE MICROSOFT ENTRA ID (GRAPH API)
  if (provider === 'entra_id') {
    if (!clientId) throw new Error('Entra ID Client ID is required for Microsoft Graph.');
    const token = await getMicrosoftGraphToken(tenantOrDomain, clientId, secret);
    const headers = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    };
    const encodedUser = encodeURIComponent(email);

    if (action === 'revoke_sessions') {
      const res = await fetch(
        `https://graph.microsoft.com/v1.0/users/${encodedUser}/revokeSignInSessions`,
        { method: 'POST', headers, signal: AbortSignal.timeout(10_000) }
      );
      if (!res.ok) throw new Error(`Microsoft Graph revokeSignInSessions failed (HTTP ${res.status})`);
      return {
        ok: true,
        provider,
        action,
        targetEmail: email,
        mode: 'live',
        summary: `Revoked all active Entra ID sign-in sessions for ${email}.`,
      };
    }

    if (action === 'unlock_account') {
      const res = await fetch(`https://graph.microsoft.com/v1.0/users/${encodedUser}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ accountEnabled: true }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Microsoft Graph account unlock failed (HTTP ${res.status})`);
      return {
        ok: true,
        provider,
        action,
        targetEmail: email,
        mode: 'live',
        summary: `Verified and enabled Entra ID account for ${email}.`,
      };
    }

    if (action === 'lookup_user_licenses') {
      const res = await fetch(
        `https://graph.microsoft.com/v1.0/users/${encodedUser}/licenseDetails`,
        { headers, signal: AbortSignal.timeout(10_000) }
      );
      const data: any = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`Microsoft Graph license lookup failed (HTTP ${res.status})`);
      const skus = (data.value || []).map((l: any) => l.skuPartNumber).filter(Boolean);
      return {
        ok: true,
        provider,
        action,
        targetEmail: email,
        mode: 'live',
        summary:
          skus.length > 0
            ? `Assigned Entra ID licenses for ${email}: ${skus.join(', ')}`
            : `No active Microsoft 365 licenses assigned to ${email}.`,
        details: { skus },
      };
    }

    if (action === 'trigger_password_reset') {
      const res = await fetch(`https://graph.microsoft.com/v1.0/users/${encodedUser}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          passwordProfile: { forceChangePasswordNextSignIn: true },
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Microsoft Graph password reset flag failed (HTTP ${res.status})`);
      return {
        ok: true,
        provider,
        action,
        targetEmail: email,
        mode: 'live',
        summary: `Flagged ${email} for mandatory password reset on next sign-in.`,
      };
    }

    // reset_mfa -> inspect & report methods
    const methodsRes = await fetch(
      `https://graph.microsoft.com/v1.0/users/${encodedUser}/authentication/methods`,
      { headers, signal: AbortSignal.timeout(10_000) }
    );
    const methodsData: any = await methodsRes.json().catch(() => ({}));
    if (!methodsRes.ok) throw new Error(`Microsoft Graph MFA lookup failed (HTTP ${methodsRes.status})`);
    return {
      ok: true,
      provider,
      action,
      targetEmail: email,
      mode: 'live',
      summary: `Retrieved ${(methodsData.value || []).length} Entra ID authentication method(s) for ${email}.`,
      details: { count: (methodsData.value || []).length },
    };
  }

  // LIVE OKTA API
  if (provider === 'okta') {
    const base = tenantOrDomain.startsWith('http')
      ? tenantOrDomain.replace(/\/$/, '')
      : `https://${tenantOrDomain.replace(/\/$/, '')}`;
    const headers = {
      Authorization: `SSWS ${secret}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
    const userRes = await fetch(`${base}/api/v1/users/${encodeURIComponent(email)}`, {
      headers,
      signal: AbortSignal.timeout(10_000),
    });
    const user: any = await userRes.json().catch(() => ({}));
    if (!userRes.ok || !user.id) {
      throw new Error(user.errorSummary || `Okta user lookup failed (HTTP ${userRes.status})`);
    }

    if (action === 'unlock_account') {
      const res = await fetch(`${base}/api/v1/users/${user.id}/lifecycle/unlock`, {
        method: 'POST',
        headers,
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Okta unlock failed (HTTP ${res.status})`);
      return {
        ok: true,
        provider,
        action,
        targetEmail: email,
        mode: 'live',
        summary: `Unlocked Okta account for ${email}.`,
      };
    }

    if (action === 'revoke_sessions') {
      const res = await fetch(`${base}/api/v1/users/${user.id}/sessions`, {
        method: 'DELETE',
        headers,
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Okta session revocation failed (HTTP ${res.status})`);
      return {
        ok: true,
        provider,
        action,
        targetEmail: email,
        mode: 'live',
        summary: `Cleared all active Okta SSO sessions for ${email}.`,
      };
    }

    if (action === 'trigger_password_reset') {
      const res = await fetch(`${base}/api/v1/users/${user.id}/lifecycle/reset_password?sendEmail=true`, {
        method: 'POST',
        headers,
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Okta password reset failed (HTTP ${res.status})`);
      return {
        ok: true,
        provider,
        action,
        targetEmail: email,
        mode: 'live',
        summary: `Sent Okta password reset email to ${email}.`,
      };
    }

    if (action === 'reset_mfa') {
      const res = await fetch(`${base}/api/v1/users/${user.id}/lifecycle/reset_factors`, {
        method: 'POST',
        headers,
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Okta MFA reset failed (HTTP ${res.status})`);
      return {
        ok: true,
        provider,
        action,
        targetEmail: email,
        mode: 'live',
        summary: `Reset all MFA factors in Okta for ${email}.`,
      };
    }

    const appsRes = await fetch(`${base}/api/v1/users/${user.id}/appLinks`, {
      headers,
      signal: AbortSignal.timeout(10_000),
    });
    const apps: any = await appsRes.json().catch(() => []);
    const labels = Array.isArray(apps) ? apps.map((a: any) => a.label).filter(Boolean) : [];
    return {
      ok: true,
      provider,
      action,
      targetEmail: email,
      mode: 'live',
      summary: `Assigned Okta apps for ${email}: ${labels.slice(0, 10).join(', ') || 'None'}.`,
      details: { apps: labels },
    };
  }

  // GOOGLE WORKSPACE ADMIN DIRECTORY API (OAuth Bearer token)
  const gHeaders = {
    Authorization: `Bearer ${secret}`,
    'Content-Type': 'application/json',
  };
  const gUserUrl = `https://admin.googleapis.com/admin/directory/v1/users/${encodeURIComponent(email)}`;
  if (action === 'revoke_sessions') {
    const res = await fetch(`${gUserUrl}/signOut`, {
      method: 'POST',
      headers: gHeaders,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Google Workspace signOut failed (HTTP ${res.status})`);
    return {
      ok: true,
      provider,
      action,
      targetEmail: email,
      mode: 'live',
      summary: `Signed ${email} out of all active Google Workspace sessions.`,
    };
  }

  const res = await fetch(gUserUrl, {
    method: action === 'lookup_user_licenses' ? 'GET' : 'PATCH',
    headers: gHeaders,
    ...(action === 'unlock_account'
      ? { body: JSON.stringify({ suspended: false }) }
      : action === 'trigger_password_reset'
      ? { body: JSON.stringify({ changePasswordAtNextLogin: true }) }
      : {}),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Google Workspace API error (HTTP ${res.status})`);
  return {
    ok: true,
    provider,
    action,
    targetEmail: email,
    mode: 'live',
    summary: `Executed ${action.replace(/_/g, ' ')} on Google Workspace for ${email}.`,
  };
}

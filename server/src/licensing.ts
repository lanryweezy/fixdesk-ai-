import * as crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export type PlanId =
  | 'starter_free'
  | 'team_cloud'
  | 'enterprise_cloud'
  | 'smb_perpetual'
  | 'company_perpetual'
  | 'site_perpetual';

export interface PlanEntitlements {
  planId: PlanId;
  displayName: string;
  billingType: 'free' | 'subscription' | 'perpetual';
  maxEndpoints: number | null; // null = unlimited
  maxTechnicians: number | null; // null = unlimited
  features: {
    autonomousAi: boolean;
    chatBots: boolean;
    batchPlaybooks: boolean;
    ssoAndScim: boolean;
    itsmIntegrations: boolean;
    whiteLabel: boolean;
  };
}

export const PLAN_CATALOG: Record<PlanId, PlanEntitlements> = {
  starter_free: {
    planId: 'starter_free',
    displayName: 'Starter (Free)',
    billingType: 'free',
    maxEndpoints: 15,
    maxTechnicians: 2,
    features: {
      autonomousAi: true,
      chatBots: true,
      batchPlaybooks: true,
      ssoAndScim: false,
      itsmIntegrations: false,
      whiteLabel: false,
    },
  },
  team_cloud: {
    planId: 'team_cloud',
    displayName: 'Team Cloud',
    billingType: 'subscription',
    maxEndpoints: 250,
    maxTechnicians: null,
    features: {
      autonomousAi: true,
      chatBots: true,
      batchPlaybooks: true,
      ssoAndScim: false,
      itsmIntegrations: true,
      whiteLabel: false,
    },
  },
  enterprise_cloud: {
    planId: 'enterprise_cloud',
    displayName: 'Enterprise Cloud',
    billingType: 'subscription',
    maxEndpoints: null,
    maxTechnicians: null,
    features: {
      autonomousAi: true,
      chatBots: true,
      batchPlaybooks: true,
      ssoAndScim: true,
      itsmIntegrations: true,
      whiteLabel: false,
    },
  },
  smb_perpetual: {
    planId: 'smb_perpetual',
    displayName: 'SMB Perpetual (One-Time)',
    billingType: 'perpetual',
    maxEndpoints: 100,
    maxTechnicians: null,
    features: {
      autonomousAi: true,
      chatBots: true,
      batchPlaybooks: true,
      ssoAndScim: false,
      itsmIntegrations: true,
      whiteLabel: false,
    },
  },
  company_perpetual: {
    planId: 'company_perpetual',
    displayName: 'Company Perpetual (One-Time)',
    billingType: 'perpetual',
    maxEndpoints: 500,
    maxTechnicians: null,
    features: {
      autonomousAi: true,
      chatBots: true,
      batchPlaybooks: true,
      ssoAndScim: true,
      itsmIntegrations: true,
      whiteLabel: false,
    },
  },
  site_perpetual: {
    planId: 'site_perpetual',
    displayName: 'Site / Air-Gapped Perpetual',
    billingType: 'perpetual',
    maxEndpoints: null,
    maxTechnicians: null,
    features: {
      autonomousAi: true,
      chatBots: true,
      batchPlaybooks: true,
      ssoAndScim: true,
      itsmIntegrations: true,
      whiteLabel: true,
    },
  },
};

export interface SignedLicensePayload {
  v: 1;
  licenseId: string;
  planId: PlanId;
  licensedTo: string;
  maxEndpoints: number | null;
  maxTechnicians: number | null;
  issuedAt: string;
  updatesUntil: string | null; // null = lifetime updates
  expiresAt: string | null; // null = perpetual (never expires)
}

export interface OrganizationLicenseStatus {
  planId: PlanId;
  displayName: string;
  billingType: 'free' | 'subscription' | 'perpetual';
  licensedTo: string | null;
  licenseId: string | null;
  issuedAt: string | null;
  updatesUntil: string | null;
  expiresAt: string | null;
  isValid: boolean;
  maxEndpoints: number | null;
  maxTechnicians: number | null;
  currentEndpoints: number;
  currentTechnicians: number;
  features: PlanEntitlements['features'];
}

function getSigningSecret(): string {
  return (
    process.env.FIXDESK_LICENSE_SIGNING_SECRET ||
    process.env.FIXDESK_JWT_SECRET ||
    'fixdesk-commercial-license-signing-secret-change-in-production'
  );
}

function signPayloadEncoded(encodedPayload: string): string {
  return crypto
    .createHmac('sha256', getSigningSecret())
    .update(encodedPayload)
    .digest('base64url');
}

export function generateSignedLicenseKey(params: {
  planId: PlanId;
  licensedTo: string;
  maxEndpoints?: number | null;
  maxTechnicians?: number | null;
  updateMonths?: number | null;
  subscriptionDays?: number | null;
}): { licenseKey: string; payload: SignedLicensePayload } {
  const plan = PLAN_CATALOG[params.planId];
  if (!plan) {
    throw new Error(`Unknown planId: ${params.planId}`);
  }
  const now = new Date();
  const updatesUntil =
    params.updateMonths === null
      ? null
      : new Date(now.getTime() + (params.updateMonths ?? 12) * 30 * 24 * 60 * 60 * 1000).toISOString();
  const expiresAt =
    params.subscriptionDays && params.subscriptionDays > 0
      ? new Date(now.getTime() + params.subscriptionDays * 24 * 60 * 60 * 1000).toISOString()
      : null;

  const payload: SignedLicensePayload = {
    v: 1,
    licenseId: `LIC-${crypto.randomBytes(5).toString('hex').toUpperCase()}`,
    planId: params.planId,
    licensedTo: params.licensedTo.trim() || 'Licensed Organization',
    maxEndpoints: params.maxEndpoints !== undefined ? params.maxEndpoints : plan.maxEndpoints,
    maxTechnicians:
      params.maxTechnicians !== undefined ? params.maxTechnicians : plan.maxTechnicians,
    issuedAt: now.toISOString(),
    updatesUntil,
    expiresAt,
  };

  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signPayloadEncoded(encoded);
  return {
    licenseKey: `FXLIC-${encoded}.${sig}`,
    payload,
  };
}

export function verifySignedLicenseKey(licenseKey: string): {
  valid: boolean;
  payload?: SignedLicensePayload;
  error?: string;
} {
  const trimmed = (licenseKey || '').trim();
  if (!trimmed.startsWith('FXLIC-')) {
    return { valid: false, error: 'License key must start with FXLIC-' };
  }
  const body = trimmed.slice(6);
  const parts = body.split('.');
  if (parts.length !== 2) {
    return { valid: false, error: 'Malformed license key format' };
  }
  const [encoded, providedSig] = parts;
  const expectedSig = signPayloadEncoded(encoded);

  const a = Buffer.from(providedSig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, error: 'Invalid license signature' };
  }

  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SignedLicensePayload;
    if (!payload.planId || !PLAN_CATALOG[payload.planId]) {
      return { valid: false, error: 'Unsupported license plan' };
    }
    if (payload.expiresAt && Date.now() > new Date(payload.expiresAt).getTime()) {
      return { valid: false, error: 'Subscription license has expired', payload };
    }
    return { valid: true, payload };
  } catch {
    return { valid: false, error: 'Corrupted license payload' };
  }
}

export function ensureLicenseColumns(db: DatabaseSync): void {
  for (const col of [
    "ALTER TABLE organizations ADD COLUMN plan_id TEXT NOT NULL DEFAULT 'starter_free';",
    'ALTER TABLE organizations ADD COLUMN license_key TEXT;',
  ]) {
    try {
      db.exec(col);
    } catch {
      // Column already exists
    }
  }
}

export function getOrganizationLicenseStatus(
  db: DatabaseSync,
  orgId: string
): OrganizationLicenseStatus {
  const org = db
    .prepare('SELECT name, plan_id, license_key FROM organizations WHERE id = ?')
    .get(orgId) as { name?: string; plan_id?: string; license_key?: string | null } | undefined;

  const deviceRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM devices WHERE organization_id = ?')
    .get(orgId) as { cnt: number };
  const techRow = db
    .prepare(
      "SELECT COUNT(*) AS cnt FROM users WHERE organization_id = ? AND role IN ('technician', 'org_admin')"
    )
    .get(orgId) as { cnt: number };

  const currentEndpoints = Number(deviceRow?.cnt || 0);
  const currentTechnicians = Number(techRow?.cnt || 0);

  if (org?.license_key) {
    const verified = verifySignedLicenseKey(org.license_key);
    if (verified.valid && verified.payload) {
      const plan = PLAN_CATALOG[verified.payload.planId];
      return {
        planId: plan.planId,
        displayName: plan.displayName,
        billingType: plan.billingType,
        licensedTo: verified.payload.licensedTo,
        licenseId: verified.payload.licenseId,
        issuedAt: verified.payload.issuedAt,
        updatesUntil: verified.payload.updatesUntil,
        expiresAt: verified.payload.expiresAt,
        isValid: true,
        maxEndpoints: verified.payload.maxEndpoints,
        maxTechnicians: verified.payload.maxTechnicians,
        currentEndpoints,
        currentTechnicians,
        features: plan.features,
      };
    }
  }

  const fallbackPlan = PLAN_CATALOG.starter_free;
  return {
    planId: fallbackPlan.planId,
    displayName: fallbackPlan.displayName,
    billingType: fallbackPlan.billingType,
    licensedTo: org?.name || null,
    licenseId: null,
    issuedAt: null,
    updatesUntil: null,
    expiresAt: null,
    isValid: true,
    maxEndpoints: fallbackPlan.maxEndpoints,
    maxTechnicians: fallbackPlan.maxTechnicians,
    currentEndpoints,
    currentTechnicians,
    features: fallbackPlan.features,
  };
}

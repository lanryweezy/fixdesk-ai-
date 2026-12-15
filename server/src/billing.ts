import * as crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { generateId } from './auth';
import { generateSignedLicenseKey, PLAN_CATALOG, type PlanId } from './licensing';
import { sendLicenseKeyEmail } from './mailer';

export type BillingProvider = 'paystack' | 'stripe' | 'lemonsqueezy';

export interface BillingOrderRecord {
  id: string;
  provider: BillingProvider;
  externalRef: string;
  organizationId: string | null;
  customerEmail: string;
  customerName: string;
  planId: PlanId;
  amountMinor: number;
  currency: string;
  licenseKey: string;
  emailDelivered: boolean;
  autoActivated: boolean;
  createdAt: string;
}

export function ensureBillingTables(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS billing_orders (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      external_ref TEXT NOT NULL,
      organization_id TEXT,
      customer_email TEXT NOT NULL,
      customer_name TEXT NOT NULL,
      plan_id TEXT NOT NULL,
      amount_minor INTEGER NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'USD',
      license_key TEXT NOT NULL,
      email_delivered INTEGER NOT NULL DEFAULT 0,
      auto_activated INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      UNIQUE(provider, external_ref)
    );
    CREATE INDEX IF NOT EXISTS idx_billing_orders_org ON billing_orders(organization_id, created_at);
  `);
}

function safeHexCompare(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex.trim().toLowerCase(), 'utf8');
  const b = Buffer.from(bHex.trim().toLowerCase(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Paystack uses HMAC-SHA512 over raw JSON body with PAYSTACK_SECRET_KEY */
export function verifyPaystackSignature(
  rawBody: string,
  headerSig: string,
  secret: string
): boolean {
  if (!headerSig || !secret) return false;
  const expected = crypto.createHmac('sha512', secret).update(rawBody, 'utf8').digest('hex');
  return safeHexCompare(headerSig, expected);
}

/** Stripe uses stripe-signature: t=<unix>,v1=<hmac-sha256(t + "." + rawBody)> */
export function verifyStripeSignature(
  rawBody: string,
  stripeSigHeader: string,
  secret: string,
  toleranceSec = 300
): boolean {
  if (!stripeSigHeader || !secret) return false;
  const parts = stripeSigHeader.split(',').map((p) => p.trim());
  let timestamp = '';
  const signatures: string[] = [];
  for (const part of parts) {
    const [k, v] = part.split('=');
    if (k === 't' && v) timestamp = v;
    if (k === 'v1' && v) signatures.push(v);
  }
  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum) || signatures.length === 0) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - tsNum) > toleranceSec) return false;

  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`, 'utf8')
    .digest('hex');
  return signatures.some((sig) => safeHexCompare(sig, expected));
}

/** LemonSqueezy uses X-Signature: HMAC-SHA256 hex over raw JSON body */
export function verifyLemonSqueezySignature(
  rawBody: string,
  headerSig: string,
  secret: string
): boolean {
  if (!headerSig || !secret) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  return safeHexCompare(headerSig, expected);
}

export function resolvePlanFromHint(rawPlan?: string | null, amountMinor?: number): PlanId {
  const cleaned = String(rawPlan || '').toLowerCase().trim();
  if (cleaned in PLAN_CATALOG) return cleaned as PlanId;
  if (cleaned.includes('site') || cleaned.includes('airgap')) return 'site_perpetual';
  if (cleaned.includes('company')) return 'company_perpetual';
  if (cleaned.includes('smb') || cleaned.includes('perpetual') || cleaned.includes('one-time')) {
    return 'smb_perpetual';
  }
  if (cleaned.includes('enterprise')) return 'enterprise_cloud';
  if (cleaned.includes('team')) return 'team_cloud';
  if (typeof amountMinor === 'number' && amountMinor >= 1_000_000) return 'site_perpetual';
  if (typeof amountMinor === 'number' && amountMinor >= 400_000) return 'company_perpetual';
  return 'smb_perpetual';
}

export async function fulfillPaidOrder(
  db: DatabaseSync,
  params: {
    provider: BillingProvider;
    externalRef: string;
    customerEmail: string;
    customerName?: string;
    organizationId?: string | null;
    planHint?: string | null;
    amountMinor?: number;
    currency?: string;
  }
): Promise<{ order: BillingOrderRecord; duplicate: boolean }> {
  const existing = db
    .prepare('SELECT * FROM billing_orders WHERE provider = ? AND external_ref = ?')
    .get(params.provider, params.externalRef) as any;

  if (existing) {
    return {
      duplicate: true,
      order: {
        id: existing.id,
        provider: existing.provider,
        externalRef: existing.external_ref,
        organizationId: existing.organization_id || null,
        customerEmail: existing.customer_email,
        customerName: existing.customer_name,
        planId: existing.plan_id,
        amountMinor: existing.amount_minor,
        currency: existing.currency,
        licenseKey: existing.license_key,
        emailDelivered: Boolean(existing.email_delivered),
        autoActivated: Boolean(existing.auto_activated),
        createdAt: existing.created_at,
      },
    };
  }

  const planId = resolvePlanFromHint(params.planHint, params.amountMinor);
  const plan = PLAN_CATALOG[planId];
  const customerName = (params.customerName || params.customerEmail.split('@')[0] || 'Customer').trim();

  const { licenseKey } = generateSignedLicenseKey({
    planId,
    licensedTo: customerName,
    subscriptionDays: plan.billingType === 'subscription' ? 35 : null,
    updateMonths: plan.billingType === 'perpetual' ? 12 : null,
  });

  let autoActivated = false;
  let resolvedOrgId: string | null = params.organizationId || null;

  if (resolvedOrgId) {
    const org = db
      .prepare('SELECT id FROM organizations WHERE id = ?')
      .get(resolvedOrgId) as { id: string } | undefined;
    if (org) {
      db.prepare('UPDATE organizations SET plan_id = ?, license_key = ? WHERE id = ?').run(
        planId,
        licenseKey,
        org.id
      );
      autoActivated = true;
    } else {
      resolvedOrgId = null;
    }
  }

  const mailRes = await sendLicenseKeyEmail({
    to: params.customerEmail,
    customerName,
    planName: plan.displayName,
    licenseKey,
    orderRef: params.externalRef,
    autoActivated,
  });

  const id = generateId('ORD');
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO billing_orders (
      id, provider, external_ref, organization_id, customer_email, customer_name,
      plan_id, amount_minor, currency, license_key, email_delivered, auto_activated, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    params.provider,
    params.externalRef,
    resolvedOrgId,
    params.customerEmail.toLowerCase(),
    customerName,
    planId,
    Math.round(Number(params.amountMinor) || 0),
    (params.currency || 'USD').toUpperCase(),
    licenseKey,
    mailRes.delivered ? 1 : 0,
    autoActivated ? 1 : 0,
    now
  );

  return {
    duplicate: false,
    order: {
      id,
      provider: params.provider,
      externalRef: params.externalRef,
      organizationId: resolvedOrgId,
      customerEmail: params.customerEmail.toLowerCase(),
      customerName,
      planId,
      amountMinor: Math.round(Number(params.amountMinor) || 0),
      currency: (params.currency || 'USD').toUpperCase(),
      licenseKey,
      emailDelivered: mailRes.delivered,
      autoActivated,
      createdAt: now,
    },
  };
}

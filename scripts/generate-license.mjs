#!/usr/bin/env node
/**
 * FixDesk Founder License Key Generator (Offline HMAC-SHA256 Signed Keys)
 *
 * Usage:
 *   node scripts/generate-license.mjs --plan smb_perpetual --org "Acme Logistics"
 *   node scripts/generate-license.mjs --plan company_perpetual --org "Globex Corp" --months 12
 *   node scripts/generate-license.mjs --plan site_perpetual --org "First Bank"
 *   node scripts/generate-license.mjs --plan team_cloud --org "Startup Inc" --endpoints 50 --days 365
 *
 * Set FIXDESK_LICENSE_SIGNING_SECRET in your server environment and when running this script
 * so keys match your production signing secret.
 */
import crypto from 'node:crypto';

const PLANS = {
  team_cloud: { maxEndpoints: 250, maxTechnicians: null },
  enterprise_cloud: { maxEndpoints: null, maxTechnicians: null },
  smb_perpetual: { maxEndpoints: 100, maxTechnicians: null },
  company_perpetual: { maxEndpoints: 500, maxTechnicians: null },
  site_perpetual: { maxEndpoints: null, maxTechnicians: null },
};

const args = process.argv.slice(2);
function getArg(flag, fallback = null) {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return fallback;
  return args[idx + 1];
}

const planId = getArg('--plan', 'smb_perpetual');
const licensedTo = getArg('--org', 'Licensed Organization');
const monthsRaw = getArg('--months', '12');
const daysRaw = getArg('--days', null);
const endpointsRaw = getArg('--endpoints', null);

if (!PLANS[planId]) {
  console.error(`Invalid --plan "${planId}". Valid plans: ${Object.keys(PLANS).join(', ')}`);
  process.exit(1);
}

const secret =
  process.env.FIXDESK_LICENSE_SIGNING_SECRET ||
  process.env.FIXDESK_JWT_SECRET ||
  'fixdesk-commercial-license-signing-secret-change-in-production';

const now = new Date();
const updateMonths = monthsRaw === 'lifetime' ? null : Number(monthsRaw);
const updatesUntil =
  updateMonths === null
    ? null
    : new Date(now.getTime() + updateMonths * 30 * 24 * 60 * 60 * 1000).toISOString();
const expiresAt =
  daysRaw && Number(daysRaw) > 0
    ? new Date(now.getTime() + Number(daysRaw) * 24 * 60 * 60 * 1000).toISOString()
    : null;

const payload = {
  v: 1,
  licenseId: `LIC-${crypto.randomBytes(5).toString('hex').toUpperCase()}`,
  planId,
  licensedTo,
  maxEndpoints:
    endpointsRaw === 'unlimited'
      ? null
      : endpointsRaw !== null
      ? Number(endpointsRaw)
      : PLANS[planId].maxEndpoints,
  maxTechnicians: PLANS[planId].maxTechnicians,
  issuedAt: now.toISOString(),
  updatesUntil,
  expiresAt,
};

const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
const sig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
const licenseKey = `FXLIC-${encoded}.${sig}`;

console.log('\n=== FixDesk Commercial License Generated ===');
console.log(`License ID:     ${payload.licenseId}`);
console.log(`Plan:           ${payload.planId}`);
console.log(`Licensed To:    ${payload.licensedTo}`);
console.log(`Max Endpoints:  ${payload.maxEndpoints === null ? 'Unlimited' : payload.maxEndpoints}`);
console.log(`Updates Until:  ${payload.updatesUntil || 'Lifetime'}`);
console.log(`Expires:        ${payload.expiresAt || 'Never (Perpetual)'}`);
console.log('\nPaste this key in Settings -> Billing & License:\n');
console.log(licenseKey);
console.log('');

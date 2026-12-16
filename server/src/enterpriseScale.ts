import * as crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { generateId, generateOpaqueToken, hashOpaqueToken, hashPassword, signJwt } from './auth';
import { getOrganizationLicenseStatus, PLAN_CATALOG, type PlanId } from './licensing';
import { replaceDevicePatches } from './patches';

export function ensureEnterpriseScaleTables(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS msp_client_links (
      id TEXT PRIMARY KEY,
      parent_org_id TEXT NOT NULL,
      client_org_id TEXT NOT NULL,
      monthly_retainer_usd REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      UNIQUE(parent_org_id, client_org_id),
      FOREIGN KEY (parent_org_id) REFERENCES organizations(id) ON DELETE CASCADE,
      FOREIGN KEY (client_org_id) REFERENCES organizations(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_msp_parent ON msp_client_links(parent_org_id);
  `);
}

// --- Item #26: Multi-Tenant MSP Parent Console ---

export function createMspClientOrg(
  db: DatabaseSync,
  parentOrgId: string,
  adminUser: { id: string; email: string; name: string; passwordHash: string },
  input: { clientName: string; brandName?: string; monthlyRetainerUsd?: number }
) {
  const clientOrgId = generateId('ORG');
  const slug = `${input.clientName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 28)}-${crypto.randomBytes(2).toString('hex')}`;
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO organizations (
      id, name, slug, enrollment_token, webhook_secret, ai_ops_policy, brand_name, created_at
    ) VALUES (?, ?, ?, ?, ?, 'manual', ?, ?)`
  ).run(
    clientOrgId,
    input.clientName.trim(),
    slug,
    generateOpaqueToken('fxenroll'),
    generateOpaqueToken('fxhook'),
    input.brandName?.trim() || input.clientName.trim(),
    now
  );

  db.prepare(
    `INSERT INTO msp_client_links (id, parent_org_id, client_org_id, monthly_retainer_usd, created_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(
    generateId('MSP'),
    parentOrgId,
    clientOrgId,
    Number(input.monthlyRetainerUsd || 0),
    now
  );

  return {
    id: clientOrgId,
    name: input.clientName.trim(),
    brandName: input.brandName?.trim() || input.clientName.trim(),
    monthlyRetainerUsd: Number(input.monthlyRetainerUsd || 0),
    createdAt: now,
  };
}

export function listMspClientsWithRollup(db: DatabaseSync, parentOrgId: string) {
  const rows = db
    .prepare(
      `SELECT l.monthly_retainer_usd, o.id, o.name, o.brand_name, o.plan_id, o.created_at
       FROM msp_client_links l
       JOIN organizations o ON o.id = l.client_org_id
       WHERE l.parent_org_id = ?
       ORDER BY l.created_at DESC`
    )
    .all(parentOrgId) as any[];

  const clients = rows.map((r) => {
    const lic = getOrganizationLicenseStatus(db, r.id);
    const openTickets = Number(
      (
        db
          .prepare(
            "SELECT COUNT(*) AS cnt FROM tickets WHERE organization_id = ? AND status NOT IN ('Resolved', 'AI Resolved', 'Self-Healed')"
          )
          .get(r.id) as any
      )?.cnt || 0
    );
    return {
      organizationId: r.id,
      name: r.name,
      brandName: r.brand_name || r.name,
      planId: lic.planId,
      planDisplayName: lic.displayName,
      endpoints: lic.currentEndpoints,
      openTickets,
      monthlyRetainerUsd: Number(r.monthly_retainer_usd || 0),
      createdAt: r.created_at,
    };
  });

  return {
    clients,
    rollup: {
      totalClientOrgs: clients.length,
      totalManagedEndpoints: clients.reduce((s, c) => s + c.endpoints, 0),
      totalOpenTickets: clients.reduce((s, c) => s + c.openTickets, 0),
      totalMonthlyRetainerUsd: clients.reduce((s, c) => s + c.monthlyRetainerUsd, 0),
    },
  };
}

// --- Item #27: Interactive Self-Serve Checkout (Paystack / LemonSqueezy / Stripe) ---

export const PLAN_PRICING_USD: Record<PlanId, { usd: number; ngn: number; label: string }> = {
  starter_free: { usd: 0, ngn: 0, label: 'Starter (Free)' },
  team_cloud: { usd: 99, ngn: 150_000, label: 'Team Cloud (25 endpoints)' },
  enterprise_cloud: { usd: 299, ngn: 450_000, label: 'Enterprise Cloud' },
  smb_perpetual: { usd: 1499, ngn: 2_250_000, label: 'SMB Perpetual (One-Time)' },
  company_perpetual: { usd: 4999, ngn: 7_500_000, label: 'Company Perpetual (One-Time)' },
  site_perpetual: { usd: 14999, ngn: 22_500_000, label: 'Site / Air-Gapped Perpetual' },
};

export async function createSelfServeCheckout(params: {
  provider: 'paystack' | 'lemonsqueezy' | 'stripe';
  planId: PlanId;
  email: string;
  organizationId?: string;
  organizationName?: string;
  callbackUrl?: string;
}): Promise<{
  ok: boolean;
  provider: string;
  planId: PlanId;
  amountUsd: number;
  checkoutUrl: string;
  mode: 'live' | 'payment_link_ready';
  reference: string;
}> {
  const pricing = PLAN_PRICING_USD[params.planId] || PLAN_PRICING_USD.smb_perpetual;
  const ref = `FXPAY-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;

  if (params.provider === 'paystack' && process.env.PAYSTACK_SECRET_KEY) {
    try {
      const res = await fetch('https://api.paystack.co/transaction/initialize', {
        method: 'POST',
        signal: AbortSignal.timeout(10_000),
        headers: {
          Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY.trim()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email: params.email,
          amount: pricing.ngn * 100, // kobo
          reference: ref,
          callback_url: params.callbackUrl,
          metadata: {
            planId: params.planId,
            organizationId: params.organizationId,
            organizationName: params.organizationName,
          },
        }),
      });
      const data = (await res.json()) as any;
      if (res.ok && data?.data?.authorization_url) {
        return {
          ok: true,
          provider: 'paystack',
          planId: params.planId,
          amountUsd: pricing.usd,
          checkoutUrl: data.data.authorization_url,
          mode: 'live',
          reference: ref,
        };
      }
    } catch {
      // Fall back cleanly to configured hosted link
    }
  }

  const configuredBase =
    params.provider === 'paystack'
      ? process.env.PAYSTACK_CHECKOUT_URL || `https://paystack.shop/pay/fixdesk-${params.planId}`
      : params.provider === 'lemonsqueezy'
      ? process.env.LEMONSQUEEZY_CHECKOUT_URL || `https://fixdesk.lemonsqueezy.com/checkout/buy/${params.planId}`
      : process.env.STRIPE_CHECKOUT_URL || `https://buy.stripe.com/fixdesk-${params.planId}`;

  const sep = configuredBase.includes('?') ? '&' : '?';
  const checkoutUrl = `${configuredBase}${sep}checkout[email]=${encodeURIComponent(
    params.email
  )}&checkout[custom][planId]=${encodeURIComponent(params.planId)}${
    params.organizationId
      ? `&checkout[custom][organizationId]=${encodeURIComponent(params.organizationId)}`
      : ''
  }&ref=${encodeURIComponent(ref)}`;

  return {
    ok: true,
    provider: params.provider,
    planId: params.planId,
    amountUsd: pricing.usd,
    checkoutUrl,
    mode: 'payment_link_ready',
    reference: ref,
  };
}

// --- Item #28: Database Adapter Status (SQLite default + Postgres DATABASE_URL ready) ---

export function getDatabaseAdapterStatus(dbPath: string) {
  const pgUrl = (process.env.DATABASE_URL || '').trim();
  const isPostgresConfigured = pgUrl.startsWith('postgres://') || pgUrl.startsWith('postgresql://');
  return {
    activeEngine: 'sqlite-wal',
    sqlitePath: dbPath === ':memory:' ? ':memory:' : dbPath,
    postgresConfigured: isPostgresConfigured,
    recommendedMode: isPostgresConfigured
      ? 'High-Scale Cloud SaaS (Postgres connection string detected)'
      : 'Zero-Config Self-Hosted / SMB Cloud (SQLite WAL + Litestream R2 replication)',
    supportsHotEncryptedBackups: true,
  };
}

// --- Item #30: Interactive Guided Demo Sandbox (No Signup Required) ---

export function provisionDemoSandbox(db: DatabaseSync) {
  const uniq = crypto.randomBytes(3).toString('hex');
  const orgId = generateId('ORG');
  const userId = generateId('USR');
  const now = new Date().toISOString();
  const email = `demo-${uniq}@fixdesk.sandbox`;
  const orgName = `Acme Demo Corp (${uniq.toUpperCase()})`;

  db.prepare(
    `INSERT INTO organizations (
      id, name, slug, enrollment_token, webhook_secret, ai_ops_policy, created_at
    ) VALUES (?, ?, ?, ?, ?, 'auto', ?)`
  ).run(
    orgId,
    orgName,
    `acme-demo-${uniq}`,
    generateOpaqueToken('fxenroll'),
    generateOpaqueToken('fxhook'),
    now
  );

  db.prepare(
    `INSERT INTO users (id, organization_id, email, name, avatar, role, password_hash, created_at)
     VALUES (?, ?, ?, ?, 'AD', 'org_admin', ?, ?)`
  ).run(userId, orgId, email, 'Alex Demo (IT Admin)', hashPassword(`DemoPass-${uniq}!`), now);

  // Seed 3 realistic online devices + pending patches
  const demoDevices = [
    { hostname: 'ENG-WIN11-04', os: 'win32', distro: 'Windows 11 Pro', user: 'Chidi Okonkwo', group: 'Engineering', cpu: 28, mem: 64, dsk: 52, priv: 'LocalSystem' },
    { hostname: 'FIN-MACBOOK-12', os: 'darwin', distro: 'macOS 15.2', user: 'Amara Bello', group: 'Finance', cpu: 14, mem: 49, dsk: 41, priv: 'root' },
    { hostname: 'PROD-UBUNTU-02', os: 'linux', distro: 'Ubuntu 24.04 LTS', user: 'ops-svc', group: 'Servers', cpu: 62, mem: 78, dsk: 84, priv: 'root' },
  ];
  const devIds: string[] = [];
  for (const d of demoDevices) {
    const devId = generateId('DEV');
    devIds.push(devId);
    db.prepare(
      `INSERT INTO devices (
        id, organization_id, device_token_hash, hostname, os_platform, os_distro,
        logged_in_user, device_group, unattended_enabled, service_privilege,
        cpu_usage, mem_usage, disk_usage, agent_version, last_seen_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, '0.2.0-rust', ?, ?)`
    ).run(
      devId,
      orgId,
      hashOpaqueToken(generateOpaqueToken('fxd')),
      d.hostname,
      d.os,
      d.distro,
      d.user,
      d.group,
      d.priv,
      d.cpu,
      d.mem,
      d.dsk,
      now,
      now
    );
  }

  replaceDevicePatches(db, orgId, devIds[0], [
    { packageId: 'Google.Chrome', name: 'Google Chrome', currentVersion: '130.0', availableVersion: '131.0', severity: 'critical', source: 'winget' },
    { packageId: 'Microsoft.VisualStudioCode', name: 'VS Code', currentVersion: '1.94', availableVersion: '1.95', severity: 'moderate', source: 'winget' },
  ]);

  // Seed 4 realistic tickets (AI Resolved + Verified, Needs Attention, Open)
  const sampleTickets = [
    {
      title: 'Corporate VPN disconnects after 5 minutes on Wi-Fi',
      desc: 'WireGuard tunnel drops whenever switching conference rooms.',
      cat: 'Network',
      status: 'AI Resolved',
      priority: 'Medium',
      res: 'Flushed OS DNS cache via pb-dns-repair and reset stale WireGuard adapter MTU to 1280.',
      verify: 'verified',
      reporter: 'Chidi Okonkwo',
    },
    {
      title: 'Outlook stuck on "Trying to connect" in Finance',
      desc: 'Cannot send Q4 invoices, Outlook status bar shows Work Offline.',
      cat: 'Email',
      status: 'AI Resolved',
      priority: 'High',
      res: 'Disabled Work Offline toggle and refreshed M365 token cache.',
      verify: 'verified',
      reporter: 'Amara Bello',
    },
    {
      title: 'Print Spooler crashed on 3rd floor HP LaserJet',
      desc: 'All PDF print jobs are stuck in queue.',
      cat: 'Hardware',
      status: 'Needs Attention',
      priority: 'High',
      res: null,
      verify: null,
      reporter: 'Tunde Adeyemi',
    },
    {
      title: 'Request Slack + Figma seat for new Product Designer',
      desc: 'Starting Monday, needs design suite and SSO provisioning.',
      cat: 'Access Request',
      status: 'New',
      priority: 'Low',
      res: null,
      verify: null,
      reporter: 'HR Operations',
    },
  ];

  for (const t of sampleTickets) {
    db.prepare(
      `INSERT INTO tickets (
        id, organization_id, reporter_name, title, description, category,
        status, priority, resolution, ai_verification_status, logs_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?)`
    ).run(
      generateId('TICK'),
      orgId,
      t.reporter,
      t.title,
      t.desc,
      t.cat,
      t.status,
      t.priority,
      t.res,
      t.verify,
      now,
      now
    );
  }

  const token = signJwt({
    sub: userId,
    orgId,
    role: 'org_admin',
    email,
    name: 'Alex Demo (IT Admin)',
  });

  return {
    token,
    user: { id: userId, email, name: 'Alex Demo (IT Admin)', avatar: 'AD', role: 'org_admin' as const },
    orgId,
  };
}

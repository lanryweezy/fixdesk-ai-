import type { DatabaseSync } from 'node:sqlite';
import { generateId } from './auth';
import type { AiProviderConfig } from './ai';
import { attemptAutonomousResolution, pickLeastLoadedTechnician } from './autonomousResolver';
import { executeIdentityAction } from './identityActions';
import { sendEmail } from './mailer';
import { detectLanguage, localizedEscalationFooter, localizedGreeting } from './language';

export interface SlaPolicyConfig {
  highMinutes: number;
  mediumMinutes: number;
  lowMinutes: number;
  businessHoursOnly: boolean;
  businessStartHour: number;
  businessEndHour: number;
  timezone: string;
  breachWarningMinutes: number;
}

export const DEFAULT_SLA_POLICY: SlaPolicyConfig = {
  highMinutes: 240,
  mediumMinutes: 1440,
  lowMinutes: 4320,
  businessHoursOnly: false,
  businessStartHour: 9,
  businessEndHour: 17,
  timezone: 'UTC',
  breachWarningMinutes: 30,
};

export function ensureServiceDeskTables(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS org_sla_policies (
      organization_id TEXT PRIMARY KEY,
      high_minutes INTEGER NOT NULL DEFAULT 240,
      medium_minutes INTEGER NOT NULL DEFAULT 1440,
      low_minutes INTEGER NOT NULL DEFAULT 4320,
      business_hours_only INTEGER NOT NULL DEFAULT 0,
      business_start_hour INTEGER NOT NULL DEFAULT 9,
      business_end_hour INTEGER NOT NULL DEFAULT 17,
      timezone TEXT NOT NULL DEFAULT 'UTC',
      breach_warning_minutes INTEGER NOT NULL DEFAULT 30,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS it_assets (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      asset_type TEXT NOT NULL CHECK(asset_type IN ('hardware', 'software')),
      name TEXT NOT NULL,
      serial_or_key TEXT,
      assigned_to TEXT,
      warranty_expiry TEXT,
      seats_total INTEGER NOT NULL DEFAULT 1,
      seats_used INTEGER NOT NULL DEFAULT 1,
      monthly_cost_usd REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ticket_forms (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'Access Request',
      requires_approval INTEGER NOT NULL DEFAULT 1,
      approver_email TEXT,
      fields_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS approval_requests (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      ticket_id TEXT NOT NULL,
      form_id TEXT,
      requester_name TEXT NOT NULL,
      approver_email TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'rejected')),
      decision_by TEXT,
      decision_note TEXT,
      created_at TEXT NOT NULL,
      decided_at TEXT,
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_assets_org ON it_assets(organization_id, asset_type);
    CREATE INDEX IF NOT EXISTS idx_forms_org ON ticket_forms(organization_id);
    CREATE INDEX IF NOT EXISTS idx_approvals_org ON approval_requests(organization_id, status);
  `);
}

// --- Item #21: Custom SLA Policies & Breach Alerts ---

export function getSlaPolicy(db: DatabaseSync, orgId: string): SlaPolicyConfig {
  const row = db
    .prepare('SELECT * FROM org_sla_policies WHERE organization_id = ?')
    .get(orgId) as any;
  if (!row) return { ...DEFAULT_SLA_POLICY };
  return {
    highMinutes: Number(row.high_minutes),
    mediumMinutes: Number(row.medium_minutes),
    lowMinutes: Number(row.low_minutes),
    businessHoursOnly: Boolean(row.business_hours_only),
    businessStartHour: Number(row.business_start_hour),
    businessEndHour: Number(row.business_end_hour),
    timezone: row.timezone || 'UTC',
    breachWarningMinutes: Number(row.breach_warning_minutes),
  };
}

export function saveSlaPolicy(
  db: DatabaseSync,
  orgId: string,
  input: Partial<SlaPolicyConfig>
): SlaPolicyConfig {
  const cur = getSlaPolicy(db, orgId);
  const next: SlaPolicyConfig = {
    highMinutes: Math.max(5, Number(input.highMinutes ?? cur.highMinutes)),
    mediumMinutes: Math.max(15, Number(input.mediumMinutes ?? cur.mediumMinutes)),
    lowMinutes: Math.max(30, Number(input.lowMinutes ?? cur.lowMinutes)),
    businessHoursOnly: Boolean(input.businessHoursOnly ?? cur.businessHoursOnly),
    businessStartHour: Math.max(0, Math.min(23, Number(input.businessStartHour ?? cur.businessStartHour))),
    businessEndHour: Math.max(1, Math.min(24, Number(input.businessEndHour ?? cur.businessEndHour))),
    timezone: String(input.timezone ?? cur.timezone).slice(0, 60),
    breachWarningMinutes: Math.max(5, Number(input.breachWarningMinutes ?? cur.breachWarningMinutes)),
  };
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO org_sla_policies (
      organization_id, high_minutes, medium_minutes, low_minutes,
      business_hours_only, business_start_hour, business_end_hour,
      timezone, breach_warning_minutes, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(organization_id) DO UPDATE SET
      high_minutes = excluded.high_minutes,
      medium_minutes = excluded.medium_minutes,
      low_minutes = excluded.low_minutes,
      business_hours_only = excluded.business_hours_only,
      business_start_hour = excluded.business_start_hour,
      business_end_hour = excluded.business_end_hour,
      timezone = excluded.timezone,
      breach_warning_minutes = excluded.breach_warning_minutes,
      updated_at = excluded.updated_at`
  ).run(
    orgId,
    next.highMinutes,
    next.mediumMinutes,
    next.lowMinutes,
    next.businessHoursOnly ? 1 : 0,
    next.businessStartHour,
    next.businessEndHour,
    next.timezone,
    next.breachWarningMinutes,
    now
  );
  return next;
}

export function computeCustomSlaDeadline(db: DatabaseSync, orgId: string, priority: string): string {
  const policy = getSlaPolicy(db, orgId);
  const mins =
    priority === 'High'
      ? policy.highMinutes
      : priority === 'Low'
      ? policy.lowMinutes
      : policy.mediumMinutes;
  return new Date(Date.now() + mins * 60 * 1000).toISOString();
}

export function listSlaBreachAlerts(db: DatabaseSync, orgId: string) {
  const policy = getSlaPolicy(db, orgId);
  const openTickets = db
    .prepare(
      "SELECT id, title, priority, status, sla_deadline, assigned_to_name FROM tickets WHERE organization_id = ? AND status NOT IN ('Resolved', 'AI Resolved', 'Self-Healed')"
    )
    .all(orgId) as any[];
  const now = Date.now();
  const warnMs = policy.breachWarningMinutes * 60 * 1000;

  return openTickets
    .filter((t) => t.sla_deadline)
    .map((t) => {
      const remainingMs = new Date(t.sla_deadline).getTime() - now;
      return {
        ticketId: t.id,
        title: t.title,
        priority: t.priority,
        assignedTo: t.assigned_to_name || 'Unassigned',
        slaDeadline: t.sla_deadline,
        minutesRemaining: Math.round(remainingMs / 60000),
        severity: remainingMs <= 0 ? 'breached' : remainingMs <= warnMs ? 'warning' : 'ok',
      };
    })
    .filter((a) => a.severity !== 'ok');
}

// --- Item #20: Email-to-Ticket Ingestion ---

export async function ingestInboundEmail(
  db: DatabaseSync,
  orgId: string,
  aiConfig: AiProviderConfig,
  payload: { fromEmail: string; fromName?: string; subject: string; body: string }
) {
  const cleanEmail = payload.fromEmail.trim().toLowerCase();
  const senderName = (payload.fromName || cleanEmail.split('@')[0] || 'Employee').trim();
  const subject = (payload.subject || 'IT Support Request').trim();
  const body = (payload.body || '').trim();
  const now = new Date().toISOString();
  const lang = detectLanguage(`${subject} ${body}`);

  const ticketMatch = subject.match(/\b(TICK-[A-Z0-9]+)\b/i);
  const existing = ticketMatch
    ? (db
        .prepare('SELECT * FROM tickets WHERE id = ? AND organization_id = ?')
        .get(ticketMatch[1].toUpperCase(), orgId) as any)
    : undefined;

  let ticketId: string;
  if (existing) {
    ticketId = existing.id;
    db.prepare(
      `INSERT INTO ticket_activities (id, ticket_id, organization_id, type, message, user_name, is_internal, created_at)
       VALUES (?, ?, ?, 'note', ?, ?, 0, ?)`
    ).run(generateId('ACT'), ticketId, orgId, `Email reply from ${cleanEmail}:\n${body}`, senderName, now);
  } else {
    ticketId = generateId('TICK');
    const deadline = computeCustomSlaDeadline(db, orgId, 'Medium');
    db.prepare(
      `INSERT INTO tickets (
        id, organization_id, reporter_name, title, description, category,
        status, priority, sentiment, sla_deadline, logs_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'Email Support', 'New', 'Medium', 'Neutral', ?, ?, ?, ?)`
    ).run(
      ticketId,
      orgId,
      senderName,
      subject.slice(0, 140),
      body || subject,
      deadline,
      JSON.stringify([`[EMAIL:${cleanEmail}]`, `Language: ${lang.name}`]),
      now,
      now
    );
  }

  const outcome = await attemptAutonomousResolution(db, orgId, aiConfig, {
    ticketId,
    title: subject,
    description: body || subject,
    reporterName: senderName,
  });

  const firstName = senderName.split(/\s+/)[0] || 'there';
  let replyBody: string;
  let assignedTech: string | null = null;
  if (outcome.escalatedToHuman) {
    const tech = pickLeastLoadedTechnician(db, orgId);
    assignedTech = tech?.name || 'Human IT Support';
    db.prepare(
      `UPDATE tickets SET status = 'Needs Attention', priority = 'High', assigned_to_id = ?, assigned_to_name = ?, updated_at = ? WHERE id = ?`
    ).run(tech?.id || null, assignedTech, now, ticketId);
    replyBody = `${localizedGreeting(lang.code, firstName)},\n\n${localizedEscalationFooter(
      lang.code,
      ticketId,
      assignedTech
    )}`;
  } else {
    db.prepare(
      `UPDATE tickets SET status = 'AI Resolved', resolution = ?, ai_verification_status = 'pending', updated_at = ? WHERE id = ?`
    ).run(outcome.responseMessage || 'Resolved via FixDesk AI', now, ticketId);
    replyBody = `${localizedGreeting(lang.code, firstName)},\n\n${outcome.responseMessage}\n\nTicket Reference: [${ticketId}]\nReply to this email if you still need a human IT engineer.`;
  }

  const mailRes = await sendEmail({
    to: cleanEmail,
    subject: `Re: [${ticketId}] ${subject.replace(/^re:\s*/i, '')}`,
    text: replyBody,
  });

  return {
    ticketId,
    language: lang,
    escalatedToHuman: outcome.escalatedToHuman,
    assignedTechnician: assignedTech,
    emailReplyDelivered: mailRes.delivered,
  };
}

// --- Item #22: IT Asset Management ---

export function listOrgAssets(db: DatabaseSync, orgId: string) {
  const rows = db
    .prepare('SELECT * FROM it_assets WHERE organization_id = ? ORDER BY created_at DESC')
    .all(orgId) as any[];
  const assets = rows.map((r) => ({
    id: r.id,
    assetType: r.asset_type as 'hardware' | 'software',
    name: r.name,
    serialOrKey: r.serial_or_key || '',
    assignedTo: r.assigned_to || 'Unassigned',
    warrantyExpiry: r.warranty_expiry || null,
    seatsTotal: Number(r.seats_total || 1),
    seatsUsed: Number(r.seats_used || 0),
    unusedSeats: Math.max(0, Number(r.seats_total || 1) - Number(r.seats_used || 0)),
    monthlyCostUsd: Number(r.monthly_cost_usd || 0),
    status: r.status,
    createdAt: r.created_at,
  }));

  const unusedSoftwareSeats = assets
    .filter((a) => a.assetType === 'software')
    .reduce((sum, a) => sum + a.unusedSeats, 0);
  const estimatedMonthlyWasteUsd = Math.round(
    assets
      .filter((a) => a.assetType === 'software' && a.seatsTotal > 0)
      .reduce((sum, a) => sum + (a.unusedSeats / a.seatsTotal) * a.monthlyCostUsd, 0)
  );

  return {
    assets,
    summary: {
      totalAssets: assets.length,
      hardwareCount: assets.filter((a) => a.assetType === 'hardware').length,
      softwareCount: assets.filter((a) => a.assetType === 'software').length,
      unusedSoftwareSeats,
      estimatedMonthlyWasteUsd,
    },
  };
}

// --- Item #23: Employee Onboarding & Offboarding 1-Click Checklists ---

export async function runLifecycleWorkflow(
  db: DatabaseSync,
  orgId: string,
  actorName: string,
  params: {
    type: 'onboarding' | 'offboarding';
    employeeName: string;
    employeeEmail: string;
    department?: string;
    deviceId?: string;
  }
) {
  const now = new Date().toISOString();
  const ticketId = generateId('TICK');
  const isOffboard = params.type === 'offboarding';
  const checklist = isOffboard
    ? [
        '- [x] Revoke active SSO / M365 / Okta sessions via Identity Connector',
        '- [x] Reset MFA tokens and block sign-in',
        '- [ ] Retrieve company laptop & disable unattended agent access',
        '- [ ] Reassign software licenses (Slack, M365, ClickUp) to unused pool',
        '- [ ] Archive mailbox & forward to department manager',
      ]
    : [
        '- [ ] Provision SSO / Email account and assign department groups',
        '- [ ] Enroll company laptop with FixDesk AI silent agent installer',
        '- [ ] Grant VPN & Wi-Fi certificates',
        '- [ ] Install standard software bundle (Browser, Teams/Slack, Office)',
        '- [ ] Verify employee can message FixDesk AI in Teams/Slack',
      ];

  const identityResults: Array<{ action: string; summary: string }> = [];
  if (isOffboard && params.employeeEmail) {
    const rev = await executeIdentityAction(db, orgId, 'revoke_sessions', params.employeeEmail);
    const mfa = await executeIdentityAction(db, orgId, 'reset_mfa', params.employeeEmail);
    identityResults.push(
      { action: 'revoke_sessions', summary: rev.summary },
      { action: 'reset_mfa', summary: mfa.summary }
    );
    if (params.deviceId) {
      db.prepare('UPDATE devices SET unattended_enabled = 0 WHERE id = ? AND organization_id = ?').run(
        params.deviceId,
        orgId
      );
    }
  }

  const title = isOffboard
    ? `Offboarding Checklist: ${params.employeeName} (${params.employeeEmail})`
    : `Onboarding Checklist: ${params.employeeName} (${params.department || 'General'})`;
  const description = `${checklist.join('\n')}${
    identityResults.length > 0
      ? `\n\nAutomated Identity Actions Executed:\n${identityResults.map((r) => `- ${r.summary}`).join('\n')}`
      : ''
  }`;

  db.prepare(
    `INSERT INTO tickets (
      id, organization_id, device_id, reporter_name, title, description, category,
      status, priority, sentiment, sla_deadline, logs_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'Lifecycle', 'In Progress', ?, 'Neutral', ?, '[]', ?, ?)`
  ).run(
    ticketId,
    orgId,
    params.deviceId || null,
    actorName,
    title,
    description,
    isOffboard ? 'High' : 'Medium',
    computeCustomSlaDeadline(db, orgId, isOffboard ? 'High' : 'Medium'),
    now,
    now
  );

  return { ticketId, type: params.type, checklist, identityResults };
}

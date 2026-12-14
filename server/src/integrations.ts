import * as crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { decryptSecret, encryptSecret, generateId } from './auth';

export type IntegrationType = 'slack' | 'teams' | 'clickup' | 'jira' | 'servicenow' | 'webhook';

export interface OrgIntegration {
  id: string;
  organizationId: string;
  type: IntegrationType;
  name: string;
  endpointUrl: string;
  config: Record<string, any>;
  enabled: boolean;
  createdAt: string;
}

export function ensureIntegrationsTable(db: DatabaseSync) {
  // Support migrating legacy CHECK constraints cleanly if clickup wasn't previously allowed
  db.exec(`
    CREATE TABLE IF NOT EXISTS org_integrations (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      type TEXT NOT NULL,
      name TEXT NOT NULL,
      endpoint_url TEXT NOT NULL,
      secret_enc TEXT,
      config_json TEXT NOT NULL DEFAULT '{}',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_integrations_org ON org_integrations(organization_id);
  `);

  // If an older DB had a restrictive CHECK constraint without 'clickup', rebuild table transparently
  try {
    const schemaRow = db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'org_integrations'")
      .get() as { sql?: string } | undefined;
    if (schemaRow?.sql && schemaRow.sql.includes('CHECK') && !schemaRow.sql.includes('clickup')) {
      db.exec(`
        ALTER TABLE org_integrations RENAME TO org_integrations_old;
        CREATE TABLE org_integrations (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL,
          type TEXT NOT NULL,
          name TEXT NOT NULL,
          endpoint_url TEXT NOT NULL,
          secret_enc TEXT,
          config_json TEXT NOT NULL DEFAULT '{}',
          enabled INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
        );
        INSERT INTO org_integrations SELECT * FROM org_integrations_old;
        DROP TABLE org_integrations_old;
        CREATE INDEX IF NOT EXISTS idx_integrations_org ON org_integrations(organization_id);
      `);
    }
  } catch {
    // Ignore if already migrated
  }
}

export function listOrgIntegrations(db: DatabaseSync, orgId: string): OrgIntegration[] {
  const rows = db
    .prepare('SELECT * FROM org_integrations WHERE organization_id = ? ORDER BY created_at DESC')
    .all(orgId) as any[];
  return rows.map((r) => ({
    id: r.id,
    organizationId: r.organization_id,
    type: r.type,
    name: r.name,
    endpointUrl: r.endpoint_url,
    config: JSON.parse(r.config_json || '{}'),
    enabled: Boolean(r.enabled),
    createdAt: r.created_at,
  }));
}

export function createOrgIntegration(
  db: DatabaseSync,
  orgId: string,
  input: {
    type: IntegrationType;
    name: string;
    endpointUrl: string;
    secret?: string;
    config?: Record<string, any>;
  }
): OrgIntegration {
  const id = generateId('INT');
  const now = new Date().toISOString();
  const secretEnc = input.secret?.trim() ? encryptSecret(input.secret.trim()) : null;

  db.prepare(
    `INSERT INTO org_integrations (id, organization_id, type, name, endpoint_url, secret_enc, config_json, enabled, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`
  ).run(
    id,
    orgId,
    input.type,
    input.name.trim(),
    input.endpointUrl.trim(),
    secretEnc,
    JSON.stringify(input.config || {}),
    now
  );

  return {
    id,
    organizationId: orgId,
    type: input.type,
    name: input.name.trim(),
    endpointUrl: input.endpointUrl.trim(),
    config: input.config || {},
    enabled: true,
    createdAt: now,
  };
}

export function deleteOrgIntegration(db: DatabaseSync, orgId: string, id: string) {
  db.prepare('DELETE FROM org_integrations WHERE id = ? AND organization_id = ?').run(id, orgId);
}

export async function dispatchTicketEvent(
  db: DatabaseSync,
  orgId: string,
  eventType: 'ticket.created' | 'ticket.updated',
  ticket: any,
  onAudit?: (name: string, ok: boolean, reason?: string) => void
): Promise<Array<{ name: string; type: string; ok: boolean; error?: string }>> {
  const rows = db
    .prepare('SELECT * FROM org_integrations WHERE organization_id = ? AND enabled = 1')
    .all(orgId) as any[];

  const deliveries: Array<{ name: string; type: string; ok: boolean; error?: string }> = [];

  for (const row of rows) {
    const secret = row.secret_enc ? decryptSecret(row.secret_enc) : null;
    const config = JSON.parse(row.config_json || '{}');

    try {
      let body: Record<string, any>;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };

      if (row.type === 'slack') {
        body = {
          text: `[FixDesk AI] ${eventType}: ${ticket.title} (${ticket.priority} priority, Status: ${ticket.status})`,
          blocks: [
            {
              type: 'section',
              text: {
                type: 'mrkdwn',
                text: `*${ticket.title}*\n*ID:* ${ticket.id} | *Priority:* ${ticket.priority} | *Status:* ${ticket.status}\n*Reported by:* ${ticket.reportedBy}\n${ticket.description}`,
              },
            },
          ],
        };
      } else if (row.type === 'teams') {
        body = {
          '@type': 'MessageCard',
          '@context': 'http://schema.org/extensions',
          summary: `FixDesk AI: ${ticket.title}`,
          themeColor: ticket.priority === 'High' ? 'DC2626' : '111113',
          title: `[${ticket.priority}] ${ticket.title}`,
          text: `${ticket.description}\n\nTicket: ${ticket.id} | Status: ${ticket.status} | Reporter: ${ticket.reportedBy}`,
        };
      } else if (row.type === 'clickup') {
        // ClickUp API v2: POST https://api.clickup.com/api/v2/list/{list_id}/task
        if (secret) headers.Authorization = secret;
        const cuPriority = ticket.priority === 'High' ? 2 : ticket.priority === 'Low' ? 4 : 3;
        body = {
          name: `[FixDesk ${ticket.id}] ${ticket.title}`,
          description: `Status: ${ticket.status}\nReported by: ${ticket.reportedBy}\nCategory: ${ticket.category || 'General'}\n\n${ticket.description}${
            ticket.resolution ? `\n\nResolution:\n${ticket.resolution}` : ''
          }`,
          priority: cuPriority,
          tags: ['fixdesk', (ticket.category || 'it').toLowerCase()],
        };
      } else if (row.type === 'jira') {
        if (eventType !== 'ticket.created') continue;
        if (config.email && secret) {
          headers.Authorization = `Basic ${Buffer.from(`${config.email}:${secret}`).toString('base64')}`;
        }
        body = {
          fields: {
            project: { key: config.projectKey || 'IT' },
            summary: `[FixDesk ${ticket.id}] ${ticket.title}`,
            description: ticket.description,
            issuetype: { name: config.issueType || 'Task' },
          },
        };
      } else if (row.type === 'servicenow') {
        if (eventType !== 'ticket.created') continue;
        if (config.username && secret) {
          headers.Authorization = `Basic ${Buffer.from(`${config.username}:${secret}`).toString('base64')}`;
        }
        body = {
          short_description: `[FixDesk ${ticket.id}] ${ticket.title}`,
          description: ticket.description,
          urgency: ticket.priority === 'High' ? '1' : ticket.priority === 'Low' ? '3' : '2',
        };
      } else {
        body = { event: eventType, timestamp: new Date().toISOString(), ticket };
        if (secret) {
          const payloadStr = JSON.stringify(body);
          const sig = crypto.createHmac('sha256', secret).update(payloadStr).digest('hex');
          headers['X-FixDesk-Signature'] = `sha256=${sig}`;
        }
      }

      const res = await fetch(row.endpoint_url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
      });
      onAudit?.(row.name, res.ok, res.ok ? undefined : `HTTP ${res.status}`);
      deliveries.push({
        name: row.name,
        type: row.type,
        ok: res.ok,
        error: res.ok ? undefined : `HTTP ${res.status}`,
      });
    } catch (err: any) {
      onAudit?.(row.name, false, err?.message || 'Delivery failed');
      deliveries.push({
        name: row.name,
        type: row.type,
        ok: false,
        error: err?.message || 'Delivery failed',
      });
    }
  }

  return deliveries;
}

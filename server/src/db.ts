import { DatabaseSync } from 'node:sqlite';
import * as fs from 'node:fs';
import * as path from 'node:path';

export function createDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS organizations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      enrollment_token TEXT NOT NULL UNIQUE,
      webhook_secret TEXT NOT NULL,
      ai_ops_policy TEXT NOT NULL DEFAULT 'manual',
      ai_provider TEXT NOT NULL DEFAULT 'builtin',
      ai_model TEXT,
      ai_base_url TEXT,
      ai_api_key_enc TEXT,
      gemini_api_key_enc TEXT,
      chat_channels_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      avatar TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('end_user', 'technician', 'org_admin')),
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      device_token_hash TEXT NOT NULL UNIQUE,
      hostname TEXT NOT NULL,
      os_platform TEXT NOT NULL,
      os_distro TEXT,
      os_release TEXT,
      arch TEXT,
      cpu_model TEXT,
      total_memory TEXT,
      logged_in_user TEXT,
      ip_address TEXT,
      agent_version TEXT,
      device_group TEXT NOT NULL DEFAULT 'General',
      tags_json TEXT NOT NULL DEFAULT '[]',
      cpu_usage INTEGER NOT NULL DEFAULT 0,
      mem_usage INTEGER NOT NULL DEFAULT 0,
      disk_usage INTEGER NOT NULL DEFAULT 0,
      last_seen_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS device_commands (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      issued_by_user_id TEXT NOT NULL,
      issued_by_name TEXT NOT NULL,
      command TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending', 'completed', 'failed', 'blocked')),
      stdout TEXT NOT NULL DEFAULT '',
      stderr TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      completed_at TEXT,
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
      FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS tickets (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      device_id TEXT,
      reporter_id TEXT,
      reporter_name TEXT NOT NULL,
      assigned_to_id TEXT,
      assigned_to_name TEXT,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'General',
      status TEXT NOT NULL DEFAULT 'New',
      priority TEXT NOT NULL DEFAULT 'Medium',
      sentiment TEXT DEFAULT 'Neutral',
      resolution TEXT,
      mitigation_command TEXT,
      ai_verification_status TEXT,
      ai_verification_note TEXT,
      resolved_by TEXT,
      fix_mode TEXT,
      verification_proof_json TEXT,
      resolved_at TEXT,
      sla_deadline TEXT,
      logs_json TEXT NOT NULL DEFAULT '[]',
      attachments_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ticket_activities (
      id TEXT PRIMARY KEY,
      ticket_id TEXT NOT NULL,
      organization_id TEXT NOT NULL,
      type TEXT NOT NULL,
      message TEXT NOT NULL,
      user_id TEXT,
      user_name TEXT NOT NULL,
      is_internal INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS solutions (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      source_ticket_id TEXT,
      problem_description TEXT NOT NULL,
      solution_description TEXT NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      actions_json TEXT NOT NULL DEFAULT '[]',
      executable_actions_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS automation_rules (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      is_enabled INTEGER NOT NULL DEFAULT 1,
      trigger_type TEXT NOT NULL,
      conditions_json TEXT NOT NULL DEFAULT '[]',
      actions_json TEXT NOT NULL DEFAULT '[]',
      execution_count INTEGER NOT NULL DEFAULT 0,
      last_executed_at TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      action TEXT NOT NULL,
      target TEXT NOT NULL,
      outcome TEXT NOT NULL,
      reason TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS computer_use_steps (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      ticket_id TEXT,
      actor_name TEXT NOT NULL,
      goal TEXT NOT NULL,
      step_index INTEGER NOT NULL DEFAULT 1,
      action TEXT NOT NULL,
      target_label TEXT,
      coords_json TEXT,
      risk_level TEXT NOT NULL DEFAULT 'low',
      confidence REAL NOT NULL DEFAULT 0.0,
      decision TEXT NOT NULL DEFAULT 'proposed',
      screen_diff_pct REAL,
      reasoning TEXT,
      provider_used TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_users_org ON users(organization_id);
    CREATE INDEX IF NOT EXISTS idx_devices_org ON devices(organization_id);
    CREATE INDEX IF NOT EXISTS idx_tickets_org ON tickets(organization_id);
    CREATE INDEX IF NOT EXISTS idx_activities_ticket ON ticket_activities(ticket_id);
    CREATE INDEX IF NOT EXISTS idx_solutions_org ON solutions(organization_id);
    CREATE INDEX IF NOT EXISTS idx_rules_org ON automation_rules(organization_id);
    CREATE INDEX IF NOT EXISTS idx_audit_org ON audit_logs(organization_id);
    CREATE INDEX IF NOT EXISTS idx_commands_device ON device_commands(device_id, status);
    CREATE INDEX IF NOT EXISTS idx_cu_steps_org ON computer_use_steps(organization_id, created_at);
  `);

  // Safe idempotent column migrations for existing FixDesk SQLite databases
  const ticketColRows = db.prepare('PRAGMA table_info(tickets)').all() as Array<{ name: string }>;
  const existingTicketCols = new Set(ticketColRows.map((c) => c.name));
  const ticketMigrations: Array<[string, string]> = [
    ['resolved_by', 'ALTER TABLE tickets ADD COLUMN resolved_by TEXT'],
    ['fix_mode', 'ALTER TABLE tickets ADD COLUMN fix_mode TEXT'],
    ['verification_proof_json', 'ALTER TABLE tickets ADD COLUMN verification_proof_json TEXT'],
    ['resolved_at', 'ALTER TABLE tickets ADD COLUMN resolved_at TEXT'],
  ];
  for (const [col, sql] of ticketMigrations) {
    if (!existingTicketCols.has(col)) {
      db.exec(sql);
    }
  }

  return db;
}

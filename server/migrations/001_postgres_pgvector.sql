-- FixDesk AI Enterprise PostgreSQL + pgvector Schema (Migration 001)
-- Use this migration when scaling beyond single-node SQLite to managed Postgres (Neon / RDS / Cloud SQL).

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  enrollment_token TEXT NOT NULL UNIQUE,
  webhook_secret TEXT NOT NULL,
  ai_ops_policy TEXT NOT NULL DEFAULT 'manual',
  gemini_api_key_enc TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  avatar TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('end_user', 'technician', 'org_admin')),
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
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
  cpu_usage INTEGER NOT NULL DEFAULT 0,
  mem_usage INTEGER NOT NULL DEFAULT 0,
  disk_usage INTEGER NOT NULL DEFAULT 0,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  device_id TEXT REFERENCES devices(id) ON DELETE SET NULL,
  reporter_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  reporter_name TEXT NOT NULL,
  assigned_to_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  assigned_to_name TEXT,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'General',
  status TEXT NOT NULL DEFAULT 'New',
  priority TEXT NOT NULL DEFAULT 'Medium',
  sentiment TEXT DEFAULT 'Neutral',
  resolution TEXT,
  mitigation_command TEXT,
  sla_deadline TIMESTAMPTZ,
  logs_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  attachments_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS solutions (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  source_ticket_id TEXT REFERENCES tickets(id) ON DELETE SET NULL,
  problem_description TEXT NOT NULL,
  solution_description TEXT NOT NULL,
  tags_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  embedding vector(768),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_solutions_org_vec
  ON solutions USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100);
CREATE INDEX IF NOT EXISTS idx_tickets_org_created ON tickets(organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_devices_org_seen ON devices(organization_id, last_seen_at DESC);

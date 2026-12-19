import express, { type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import * as http from 'node:http';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { createDatabase } from './db';
import {
  decryptSecret,
  encryptSecret,
  generateId,
  generateOpaqueToken,
  hashOpaqueToken,
  hashPassword,
  signJwt,
  verifyJwt,
  verifyPassword,
  type AuthTokenPayload,
  type UserRole,
} from './auth';
import {
  aiChat,
  aiDiagnoseIssue,
  aiSystemHealth,
  aiTicketAssist,
  aiTriageTicket,
  DEFAULT_MODELS,
  resolveApiKey,
  resolveProviderConfig,
  testAiProviderConnection,
  type AiProviderConfig,
  type AiProviderType,
} from './ai';
import { RealtimeHub } from './realtime';
import { parseAndValidateCommand, scrubPII } from '../../electron/commandSecurity';
import {
  BUILTIN_PLAYBOOKS,
  getPlaybookCommandsForPlatform,
} from './playbooks';
import {
  applyRecipeTemplate,
  assessComputerUseRisk,
  decomposeComputerUseGoal,
  extractGoalParameters,
  getComputerUseCapabilitiesManifest,
  proposeComputerUseStep,
  refineComputerUseTarget,
  verifyComputerUseOutcome,
} from './computerUse';
import { runAutonomousComputerUseEpisode, runComputerUseBenchmark } from './computerUseRunner';
import {
  classifySupportDecision,
  exportDecisionClassifierDataset,
  runDecisionClassifierBenchmark,
} from './decisionEngine';
import {
  completeGuidedTicketFix,
  computeAiVsHumanMetrics,
  runClosedLoopTicketToFix,
} from './ticketToFixEngine';
import {
  buildOidcAuthorizeUrl,
  discoverOidcMetadata,
  ensureSsoAndScimTables,
  getOidcConfig,
  handleOidcCallback,
  rotateScimToken,
  upsertOidcConfig,
  verifyScimToken,
} from './sso';
import {
  createOrgIntegration,
  deleteOrgIntegration,
  dispatchTicketEvent,
  ensureIntegrationsTable,
  listOrgIntegrations,
  type IntegrationType,
} from './integrations';
import {
  ensureRagTable,
  indexSolutionEmbedding,
  semanticSearchSolutions,
} from './rag';
import {
  attemptAutonomousResolution,
  pickLeastLoadedTechnician,
  queueDiagnosticPlaybookForEscalation,
  runAiCapabilityBenchmark,
} from './autonomousResolver';
import { handleChatBotMessage } from './chatBots';
import {
  ensureLicenseColumns,
  getOrganizationLicenseStatus,
  PLAN_CATALOG,
  verifySignedLicenseKey,
} from './licensing';
import {
  ensureIdentityConnectorTable,
  executeIdentityAction,
  getIdentityConnectorConfig,
  saveIdentityConnectorConfig,
  type IdentityActionType,
  type IdentityProviderType,
} from './identityActions';
import {
  ensureBillingTables,
  fulfillPaidOrder,
  verifyLemonSqueezySignature,
  verifyPaystackSignature,
  verifyStripeSignature,
} from './billing';
import { createEncryptedSqliteBackup, listEncryptedBackups } from './backups';
import { sendPasswordResetEmail } from './mailer';
import {
  createPatchSchedule,
  ensurePatchTables,
  getFleetPatchSummary,
  listDevicePatches,
  listPatchSchedules,
  replaceDevicePatches,
} from './patches';
import {
  computeOrgRoiMetrics,
  createComputerUseRecipe,
  ensureAiWorkflowTables,
  ingestSopDocument,
  listComputerUseRecipes,
} from './aiWorkflows';
import {
  computeCustomSlaDeadline,
  ensureServiceDeskTables,
  getSlaPolicy,
  ingestInboundEmail,
  listOrgAssets,
  listSlaBreachAlerts,
  runLifecycleWorkflow,
  saveSlaPolicy,
} from './serviceDesk';
import {
  buildOtpAuthUri,
  computeAuditEntryHash,
  ensureSecurityControlColumns,
  generateTotpSecret,
  getLatestAuditHash,
  isIpAllowed,
  verifyAuditHashChain,
  verifyTotpCode,
} from './securityControls';
import {
  createMspClientOrg,
  createSelfServeCheckout,
  ensureEnterpriseScaleTables,
  getDatabaseAdapterStatus,
  listMspClientsWithRollup,
  provisionDemoSandbox,
} from './enterpriseScale';

declare global {
  namespace Express {
    interface Request {
      rawBody?: string;
      auth?: AuthTokenPayload;
      device?: {
        id: string;
        organization_id: string;
        hostname: string;
        os_platform: string;
      };
    }
  }
}

export interface ServerOptions {
  dbPath?: string;
  staticDir?: string;
}

export interface FixDeskServerInstance {
  app: express.Express;
  httpServer: http.Server;
  db: DatabaseSync;
  realtime: RealtimeHub;
  listen: (port: number) => Promise<number>;
  close: () => Promise<void>;
}

function computeSlaDeadline(priority: string): string {
  const hours = priority === 'High' ? 4 : priority === 'Low' ? 72 : 24;
  return new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
}

function computeSlaStatus(
  slaDeadline?: string | null,
  status?: string
): 'Met' | 'Breached' | 'Warning' {
  if (!slaDeadline) return 'Met';
  if (status === 'Resolved' || status === 'AI Resolved' || status === 'Self-Healed') return 'Met';
  const remaining = new Date(slaDeadline).getTime() - Date.now();
  if (remaining <= 0) return 'Breached';
  if (remaining <= 2 * 60 * 60 * 1000) return 'Warning';
  return 'Met';
}

function makeAvatar(name: string): string {
  const initials = name
    .trim()
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .toUpperCase()
    .slice(0, 2);
  return initials || 'U';
}

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 32);
  return `${base || 'org'}-${Math.random().toString(36).slice(2, 6)}`;
}

export function createFixDeskServer(options: ServerOptions = {}): FixDeskServerInstance {
  const dbPath =
    options.dbPath ||
    process.env.FIXDESK_DB_PATH ||
    path.join(process.cwd(), 'data', 'fixdesk.sqlite');
  const db = createDatabase(dbPath);
  // Safe additive migrations for existing SQLite files
  try {
    db.exec("ALTER TABLE devices ADD COLUMN device_group TEXT NOT NULL DEFAULT 'General';");
  } catch {
    // Column already exists
  }
  try {
    db.exec("ALTER TABLE devices ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]';");
  } catch {
    // Column already exists
  }
  for (const colDef of [
    "ALTER TABLE organizations ADD COLUMN ai_provider TEXT NOT NULL DEFAULT 'builtin';",
    'ALTER TABLE organizations ADD COLUMN ai_model TEXT;',
    'ALTER TABLE organizations ADD COLUMN ai_base_url TEXT;',
    'ALTER TABLE organizations ADD COLUMN ai_api_key_enc TEXT;',
    'ALTER TABLE organizations ADD COLUMN chat_channels_json TEXT;',
    'ALTER TABLE tickets ADD COLUMN ai_verification_status TEXT;',
    'ALTER TABLE tickets ADD COLUMN ai_verification_note TEXT;',
  ]) {
    try {
      db.exec(colDef);
    } catch {
      // Column already exists
    }
  }
  ensureSsoAndScimTables(db);
  ensureIntegrationsTable(db);
  ensureRagTable(db);
  ensureLicenseColumns(db);
  ensureIdentityConnectorTable(db);
  const app = express();
  const httpServer = http.createServer(app);
  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;
  const realtime = new RealtimeHub(httpServer, db);

  ensureBillingTables(db);
  ensurePatchTables(db);
  ensureAiWorkflowTables(db);
  ensureServiceDeskTables(db);
  ensureSecurityControlColumns(db);
  ensureEnterpriseScaleTables(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      organization_id TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  app.use(cors());
  app.use(
    express.json({
      limit: '25mb',
      verify: (req, _res, buf) => {
        (req as any).rawBody = buf.toString('utf8');
      },
    })
  );

  // --- Helpers ---

  const writeAudit = (
    orgId: string,
    actorName: string,
    action: string,
    target: string,
    outcome: 'Success' | 'Failure' | 'Blocked',
    reason?: string
  ) => {
    const id = generateId('AUD');
    const cleanTarget = scrubPII(target);
    const createdAt = new Date().toISOString();
    const prevHash = getLatestAuditHash(db, orgId);
    const entryHash = computeAuditEntryHash(prevHash, {
      id,
      orgId,
      actorName,
      action,
      target: cleanTarget,
      outcome,
      reason: reason || null,
      createdAt,
    });
    db.prepare(
      `INSERT INTO audit_logs (id, organization_id, actor_name, action, target, outcome, reason, prev_hash, entry_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      orgId,
      actorName,
      action,
      cleanTarget,
      outcome,
      reason || null,
      prevHash,
      entryHash,
      createdAt
    );
  };

  const getOrgChannels = (orgId: string) => {
    const row = db
      .prepare('SELECT name, chat_channels_json FROM organizations WHERE id = ?')
      .get(orgId) as { name?: string; chat_channels_json?: string | null } | undefined;
    const defaults = {
      botDisplayName: 'FixDesk AI',
      botHandle: '@fixdesk',
      slack: true,
      teams: true,
      skype: true,
      clickup: false,
      organizationName: row?.name || 'Organization',
    };
    if (!row?.chat_channels_json) return defaults;
    try {
      return { ...defaults, ...JSON.parse(row.chat_channels_json), organizationName: row.name || 'Organization' };
    } catch {
      return defaults;
    }
  };

  const getOrgAiConfig = (orgId: string): AiProviderConfig => {
    const row = db
      .prepare(
        'SELECT ai_provider, ai_model, ai_base_url, ai_api_key_enc, gemini_api_key_enc FROM organizations WHERE id = ?'
      )
      .get(orgId) as any;
    const aiKeyDec = row?.ai_api_key_enc ? decryptSecret(row.ai_api_key_enc) : null;
    const gemKeyDec = row?.gemini_api_key_enc ? decryptSecret(row.gemini_api_key_enc) : null;
    return resolveProviderConfig({
      ai_provider: row?.ai_provider,
      ai_model: row?.ai_model,
      ai_base_url: row?.ai_base_url,
      ai_api_key_decrypted: aiKeyDec,
      gemini_api_key_decrypted: gemKeyDec,
    });
  };

  const getOrgApiKey = (orgId: string): string | null => {
    const cfg = getOrgAiConfig(orgId);
    return cfg.provider === 'gemini' ? cfg.apiKey : resolveApiKey(null);
  };

  const serializeOrg = (org: any, isAdmin: boolean) => {
    const aiCfg = getOrgAiConfig(org.id);
    return {
      id: org.id,
      name: org.name,
      aiOpsPolicy: org.ai_ops_policy,
      aiProvider: aiCfg.provider,
      aiModel: aiCfg.model,
      aiBaseUrl: aiCfg.baseUrl || '',
      hasAiApiKey: Boolean(aiCfg.apiKey),
      hasGeminiApiKey: Boolean(aiCfg.apiKey),
      ...(isAdmin
        ? { enrollmentToken: org.enrollment_token, webhookSecret: org.webhook_secret }
        : {}),
    };
  };

  const mapTicketRow = (row: any, includeInternal: boolean) => {
    const activities = db
      .prepare(
        `SELECT id, type, message, user_name, is_internal, created_at
         FROM ticket_activities
         WHERE ticket_id = ? ${includeInternal ? '' : 'AND is_internal = 0'}
         ORDER BY created_at ASC`
      )
      .all(row.id) as any[];

    return {
      id: row.id,
      workspaceId: row.organization_id,
      deviceId: row.device_id || undefined,
      title: row.title,
      description: row.description,
      category: row.category,
      status: row.status,
      priority: row.priority,
      sentiment: row.sentiment || 'Neutral',
      reportedBy: row.reporter_name,
      reporterId: row.reporter_id || undefined,
      assignedTo: row.assigned_to_name || undefined,
      assignedToId: row.assigned_to_id || undefined,
      resolution: row.resolution || undefined,
      mitigationCommand: row.mitigation_command || undefined,
      aiVerificationStatus: row.ai_verification_status || undefined,
      aiVerificationNote: row.ai_verification_note || undefined,
      resolvedBy: row.resolved_by || undefined,
      fixMode: row.fix_mode || undefined,
      resolvedAt: row.resolved_at || undefined,
      verificationProof: (() => {
        if (!row.verification_proof_json) return undefined;
        try {
          return JSON.parse(row.verification_proof_json);
        } catch {
          return undefined;
        }
      })(),
      slaDeadline: row.sla_deadline || undefined,
      slaStatus: computeSlaStatus(row.sla_deadline, row.status),
      logs: JSON.parse(row.logs_json || '[]'),
      attachments: JSON.parse(row.attachments_json || '[]'),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      activities: activities.map((a) => ({
        id: a.id,
        timestamp: a.created_at,
        type: a.type,
        message: a.message,
        user: a.user_name,
        isInternal: Boolean(a.is_internal),
      })),
    };
  };

  const evaluateOrgAutomationRules = (orgId: string, trigger: string, context: Record<string, any>) => {
    const rules = db
      .prepare(
        'SELECT * FROM automation_rules WHERE organization_id = ? AND is_enabled = 1 AND trigger_type = ?'
      )
      .all(orgId, trigger) as any[];

    for (const rule of rules) {
      const conditions = JSON.parse(rule.conditions_json || '[]') as Array<{
        field: string;
        operator: string;
        value: any;
      }>;
      const matches = conditions.every((cond) => {
        const val = context[cond.field];
        if (val === undefined || val === null) return false;
        switch (cond.operator) {
          case 'equals':
            return String(val).toLowerCase() === String(cond.value).toLowerCase();
          case 'contains':
            return String(val).toLowerCase().includes(String(cond.value).toLowerCase());
          case 'greater_than':
            return Number(val) > Number(cond.value);
          case 'less_than':
            return Number(val) < Number(cond.value);
          default:
            return false;
        }
      });

      if (!matches) continue;

      const actions = JSON.parse(rule.actions_json || '[]') as Array<{
        type: string;
        params: Record<string, any>;
      }>;

      for (const action of actions) {
        if (action.type === 'SET_PRIORITY' && context.id && action.params.priority) {
          db.prepare('UPDATE tickets SET priority = ?, updated_at = ? WHERE id = ? AND organization_id = ?').run(
            action.params.priority,
            new Date().toISOString(),
            context.id,
            orgId
          );
        } else if (action.type === 'ASSIGN_TICKET' && context.id && action.params.assignee) {
          db.prepare(
            'UPDATE tickets SET assigned_to_name = ?, updated_at = ? WHERE id = ? AND organization_id = ?'
          ).run(action.params.assignee, new Date().toISOString(), context.id, orgId);
        } else if (action.type === 'POST_NOTE' && context.id && action.params.message) {
          db.prepare(
            `INSERT INTO ticket_activities (id, ticket_id, organization_id, type, message, user_name, is_internal, created_at)
             VALUES (?, ?, ?, 'note', ?, 'FixDesk AI (Automation)', 1, ?)`
          ).run(generateId('ACT'), context.id, orgId, action.params.message, new Date().toISOString());
        } else if (action.type === 'RESOLVE_TICKET' && context.id) {
          const resText = action.params.resolution || `Resolved automatically by rule "${rule.name}".`;
          db.prepare(
            "UPDATE tickets SET status = 'AI Resolved', resolution = ?, updated_at = ? WHERE id = ? AND organization_id = ?"
          ).run(resText, new Date().toISOString(), context.id, orgId);
        }
      }

      db.prepare(
        'UPDATE automation_rules SET execution_count = execution_count + 1, last_executed_at = ? WHERE id = ?'
      ).run(new Date().toISOString(), rule.id);
    }
  };

  // --- Auth Middleware ---

  const requireAuth = (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    const payload = verifyJwt(token);
    if (!payload) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    // Check token_version for instant session revocation ("Sign out all devices")
    const uRow = db
      .prepare('SELECT token_version FROM users WHERE id = ?')
      .get(payload.sub) as { token_version?: number } | undefined;
    if (uRow && payload.ver !== undefined && uRow.token_version && payload.ver < uRow.token_version) {
      res.status(401).json({ error: 'Session revoked. Please sign in again.' });
      return;
    }
    // Check org IP allowlist when configured
    const oRow = db
      .prepare('SELECT ip_allowlist_json FROM organizations WHERE id = ?')
      .get(payload.orgId) as { ip_allowlist_json?: string } | undefined;
    if (oRow?.ip_allowlist_json) {
      const allowlist = JSON.parse(oRow.ip_allowlist_json || '[]') as string[];
      if (allowlist.length > 0 && !isIpAllowed(String(req.ip || ''), allowlist)) {
        res.status(403).json({ error: 'Access denied by organization IP allowlist policy.' });
        return;
      }
    }
    req.auth = payload;
    next();
  };

  const requireRoles = (...roles: UserRole[]) => {
    return (req: Request, res: Response, next: NextFunction) => {
      if (!req.auth || !roles.includes(req.auth.role)) {
        res.status(403).json({ error: 'Insufficient permissions for this action' });
        return;
      }
      next();
    };
  };

  const requireDevice = (req: Request, res: Response, next: NextFunction) => {
    const rawToken = String(req.headers['x-device-token'] || '');
    if (!rawToken) {
      res.status(401).json({ error: 'Missing X-Device-Token header' });
      return;
    }
    const row = db
      .prepare('SELECT id, organization_id, hostname, os_platform FROM devices WHERE device_token_hash = ?')
      .get(hashOpaqueToken(rawToken)) as any;
    if (!row) {
      res.status(401).json({ error: 'Invalid device token' });
      return;
    }
    req.device = row;
    next();
  };

  // --- Health ---

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      version: '0.2.0',
      database: getDatabaseAdapterStatus(dbPath),
      timestamp: new Date().toISOString(),
    });
  });

  // Item #30: Interactive Guided Demo Sandbox (1-click instant session, no signup required)
  app.post('/api/auth/demo-sandbox', (_req, res) => {
    const demo = provisionDemoSandbox(db);
    const org = db.prepare('SELECT * FROM organizations WHERE id = ?').get(demo.orgId) as any;
    res.status(201).json({
      token: demo.token,
      user: demo.user,
      organization: serializeOrg(org, true),
    });
  });

  // --- Auth & Organization Routes ---

  app.post('/api/auth/register', (req, res) => {
    const { organizationName, name, email, password } = req.body || {};
    if (!organizationName?.trim() || !name?.trim() || !email?.trim() || !password || password.length < 6) {
      res.status(400).json({
        error: 'organizationName, name, email, and password (min 6 chars) are required.',
      });
      return;
    }

    const normalizedEmail = email.trim().toLowerCase();
    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(normalizedEmail);
    if (existing) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }

    const now = new Date().toISOString();
    const orgId = generateId('ORG');
    const userId = generateId('USR');
    const enrollmentToken = generateOpaqueToken('fxenroll');
    const webhookSecret = generateOpaqueToken('fxhook');
    const avatar = makeAvatar(name);

    db.prepare(
      `INSERT INTO organizations (id, name, slug, enrollment_token, webhook_secret, ai_ops_policy, created_at)
       VALUES (?, ?, ?, ?, ?, 'manual', ?)`
    ).run(orgId, organizationName.trim(), slugify(organizationName), enrollmentToken, webhookSecret, now);

    db.prepare(
      `INSERT INTO users (id, organization_id, email, name, avatar, role, password_hash, created_at)
       VALUES (?, ?, ?, ?, ?, 'org_admin', ?, ?)`
    ).run(userId, orgId, normalizedEmail, name.trim(), avatar, hashPassword(password), now);

    // Seed default automation rule for the new org
    db.prepare(
      `INSERT INTO automation_rules (id, organization_id, name, description, is_enabled, trigger_type, conditions_json, actions_json, execution_count, created_at)
       VALUES (?, ?, ?, ?, 1, 'TICKET_CREATED', ?, ?, 0, ?)`
    ).run(
      generateId('RULE'),
      orgId,
      'VPN Frustration Escalation',
      'Escalate priority to High when a VPN ticket reports frustrated sentiment.',
      JSON.stringify([
        { field: 'title', operator: 'contains', value: 'VPN' },
        { field: 'sentiment', operator: 'equals', value: 'Frustrated' },
      ]),
      JSON.stringify([
        { type: 'SET_PRIORITY', params: { priority: 'High' } },
        {
          type: 'POST_NOTE',
          params: { message: 'Auto-escalated due to frustrated VPN report.' },
        },
      ]),
      now
    );

    writeAudit(orgId, name.trim(), 'ORG_CREATED', organizationName.trim(), 'Success');

    const token = signJwt({
      sub: userId,
      orgId,
      role: 'org_admin',
      email: normalizedEmail,
      name: name.trim(),
    });

    const createdOrg = db.prepare('SELECT * FROM organizations WHERE id = ?').get(orgId) as any;
    res.status(201).json({
      token,
      user: { id: userId, email: normalizedEmail, name: name.trim(), avatar, role: 'org_admin' },
      organization: serializeOrg(createdOrg, true),
    });
  });

  app.post('/api/auth/login', (req, res) => {
    const { email, password, totpCode } = req.body || {};
    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    const user = db
      .prepare('SELECT * FROM users WHERE email = ?')
      .get(String(email).trim().toLowerCase()) as any;
    if (!user || !verifyPassword(String(password), user.password_hash)) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    if (user.totp_enabled && user.totp_secret_enc) {
      const secret = decryptSecret(user.totp_secret_enc);
      if (!totpCode) {
        res.status(206).json({ requires2fa: true, error: '2FA authenticator code required.' });
        return;
      }
      if (!secret || !verifyTotpCode(secret, String(totpCode))) {
        res.status(401).json({ error: 'Invalid 2FA authenticator code.' });
        return;
      }
    }

    const org = db
      .prepare('SELECT * FROM organizations WHERE id = ?')
      .get(user.organization_id) as any;

    const token = signJwt({
      sub: user.id,
      orgId: user.organization_id,
      role: user.role,
      email: user.email,
      name: user.name,
      ver: Number(user.token_version || 1),
    });

    writeAudit(user.organization_id, user.name, 'USER_LOGIN', user.email, 'Success');

    res.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        avatar: user.avatar,
        role: user.role,
      },
      organization: serializeOrg(org, user.role === 'org_admin'),
    });
  });

  app.post('/api/auth/forgot-password', async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email) {
      res.status(400).json({ error: 'Email is required.' });
      return;
    }

    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email) as any;
    if (user) {
      const rawToken = generateOpaqueToken('fxrst');
      const tokenHash = hashOpaqueToken(rawToken);
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
      const now = new Date().toISOString();

      db.prepare(
        `INSERT INTO password_reset_tokens (id, user_id, organization_id, token_hash, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(generateId('RST'), user.id, user.organization_id, tokenHash, expiresAt, now);

      const publicBase = (process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
      const resetUrl = `${publicBase}/?resetToken=${encodeURIComponent(rawToken)}`;
      await sendPasswordResetEmail({
        to: user.email,
        userName: user.name,
        resetUrl,
        resetToken: rawToken,
        expiresMinutes: 30,
      });

      writeAudit(user.organization_id, user.name, 'PASSWORD_RESET_REQUESTED', user.email, 'Success');
    }

    // Always return generic message to prevent email enumeration
    res.json({
      ok: true,
      message: 'If an account exists for that email, a password reset code has been sent.',
    });
  });

  app.post('/api/auth/reset-password', (req, res) => {
    const rawToken = String(req.body?.token || '').trim();
    const newPassword = String(req.body?.newPassword || '');
    if (!rawToken || newPassword.length < 6) {
      res.status(400).json({ error: 'Valid reset code and a new password (min 6 chars) are required.' });
      return;
    }

    const tokenHash = hashOpaqueToken(rawToken);
    const row = db
      .prepare('SELECT * FROM password_reset_tokens WHERE token_hash = ?')
      .get(tokenHash) as any;

    if (!row || row.used_at || Date.now() > new Date(row.expires_at).getTime()) {
      res.status(400).json({ error: 'Reset code is invalid or expired.' });
      return;
    }

    const now = new Date().toISOString();
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(
      hashPassword(newPassword),
      row.user_id
    );
    db.prepare('UPDATE password_reset_tokens SET used_at = ? WHERE id = ?').run(now, row.id);

    const user = db.prepare('SELECT name, email FROM users WHERE id = ?').get(row.user_id) as any;
    writeAudit(
      row.organization_id,
      user?.name || 'User',
      'PASSWORD_RESET_COMPLETED',
      user?.email || row.user_id,
      'Success'
    );

    res.json({ ok: true, message: 'Password updated. You can now sign in with your new password.' });
  });

  app.get('/api/auth/me', requireAuth, (req, res) => {
    const user = db.prepare('SELECT id, email, name, avatar, role, organization_id FROM users WHERE id = ?').get(req.auth!.sub) as any;
    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    const org = db.prepare('SELECT * FROM organizations WHERE id = ?').get(user.organization_id) as any;
    res.json({
      user: { id: user.id, email: user.email, name: user.name, avatar: user.avatar, role: user.role },
      organization: serializeOrg(org, user.role === 'org_admin'),
    });
  });

  app.patch('/api/org', requireAuth, requireRoles('org_admin'), (req, res) => {
    const {
      name,
      aiOpsPolicy,
      geminiApiKey,
      aiProvider,
      aiModel,
      aiBaseUrl,
      aiApiKey,
      clearAiApiKey,
    } = req.body || {};
    const orgId = req.auth!.orgId;
    const validProviders: AiProviderType[] = [
      'builtin',
      'openai',
      'anthropic',
      'gemini',
      'ollama',
      'colab_gpu',
      'openai_compatible',
    ];

    if (name && typeof name === 'string' && name.trim()) {
      db.prepare('UPDATE organizations SET name = ? WHERE id = ?').run(name.trim(), orgId);
    }
    if (aiOpsPolicy === 'manual' || aiOpsPolicy === 'autonomous') {
      db.prepare('UPDATE organizations SET ai_ops_policy = ? WHERE id = ?').run(aiOpsPolicy, orgId);
    }
    if (typeof aiProvider === 'string' && validProviders.includes(aiProvider as AiProviderType)) {
      db.prepare('UPDATE organizations SET ai_provider = ? WHERE id = ?').run(aiProvider, orgId);
      if (!aiModel) {
        db.prepare('UPDATE organizations SET ai_model = ? WHERE id = ?').run(
          DEFAULT_MODELS[aiProvider as AiProviderType],
          orgId
        );
      }
      writeAudit(orgId, req.auth!.name, 'ORG_AI_PROVIDER_UPDATED', aiProvider, 'Success');
    }
    if (typeof aiModel === 'string') {
      db.prepare('UPDATE organizations SET ai_model = ? WHERE id = ?').run(
        aiModel.trim() || null,
        orgId
      );
    }
    if (typeof aiBaseUrl === 'string') {
      db.prepare('UPDATE organizations SET ai_base_url = ? WHERE id = ?').run(
        aiBaseUrl.trim() || null,
        orgId
      );
    }
    if (clearAiApiKey === true) {
      db.prepare('UPDATE organizations SET ai_api_key_enc = NULL, gemini_api_key_enc = NULL WHERE id = ?').run(orgId);
      writeAudit(orgId, req.auth!.name, 'ORG_API_KEY_CLEARED', 'AI API Key', 'Success');
    } else if (typeof aiApiKey === 'string' && aiApiKey.trim()) {
      const enc = encryptSecret(aiApiKey.trim());
      db.prepare('UPDATE organizations SET ai_api_key_enc = ? WHERE id = ?').run(enc, orgId);
      writeAudit(orgId, req.auth!.name, 'ORG_API_KEY_UPDATED', `AI Key (${aiProvider || 'active'})`, 'Success');
    } else if (typeof geminiApiKey === 'string' && geminiApiKey.trim()) {
      const enc = encryptSecret(geminiApiKey.trim());
      db.prepare(
        "UPDATE organizations SET gemini_api_key_enc = ?, ai_api_key_enc = ?, ai_provider = 'gemini' WHERE id = ?"
      ).run(enc, enc, orgId);
      writeAudit(orgId, req.auth!.name, 'ORG_API_KEY_UPDATED', 'Gemini API Key', 'Success');
    }

    const org = db.prepare('SELECT * FROM organizations WHERE id = ?').get(orgId) as any;
    res.json(serializeOrg(org, true));
  });

  app.post('/api/org/enrollment-token/rotate', requireAuth, requireRoles('org_admin'), (req, res) => {
    const nextToken = generateOpaqueToken('fxenroll');
    db.prepare('UPDATE organizations SET enrollment_token = ? WHERE id = ?').run(
      nextToken,
      req.auth!.orgId
    );
    writeAudit(req.auth!.orgId, req.auth!.name, 'ENROLLMENT_TOKEN_ROTATED', 'Organization', 'Success');
    res.json({ enrollmentToken: nextToken });
  });

  app.get('/api/org/users', requireAuth, requireRoles('org_admin', 'technician'), (req, res) => {
    const users = db
      .prepare('SELECT id, email, name, avatar, role, created_at FROM users WHERE organization_id = ? ORDER BY created_at ASC')
      .all(req.auth!.orgId) as any[];
    res.json(
      users.map((u) => ({
        id: u.id,
        email: u.email,
        name: u.name,
        avatar: u.avatar,
        role: u.role,
        createdAt: u.created_at,
      }))
    );
  });

  app.post('/api/org/users', requireAuth, requireRoles('org_admin'), (req, res) => {
    const { name, email, password, role } = req.body || {};
    const validRoles: UserRole[] = ['end_user', 'technician', 'org_admin'];
    if (!name?.trim() || !email?.trim() || !password || password.length < 6 || !validRoles.includes(role)) {
      res.status(400).json({ error: 'Valid name, email, password (min 6 chars), and role are required.' });
      return;
    }

    const normalizedEmail = email.trim().toLowerCase();
    if (db.prepare('SELECT id FROM users WHERE email = ?').get(normalizedEmail)) {
      res.status(409).json({ error: 'Email already registered.' });
      return;
    }

    // Enforce technician seat limit from active plan/license
    if (role === 'technician' || role === 'org_admin') {
      const lic = getOrganizationLicenseStatus(db, req.auth!.orgId);
      if (lic.maxTechnicians !== null && lic.currentTechnicians >= lic.maxTechnicians) {
        res.status(402).json({
          error: `Technician seat limit reached (${lic.currentTechnicians}/${lic.maxTechnicians}) on ${lic.displayName}. Upgrade or activate a commercial license in Settings -> Billing & License.`,
        });
        return;
      }
    }

    const id = generateId('USR');
    const avatar = makeAvatar(name);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO users (id, organization_id, email, name, avatar, role, password_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, req.auth!.orgId, normalizedEmail, name.trim(), avatar, role, hashPassword(password), now);

    writeAudit(req.auth!.orgId, req.auth!.name, 'USER_CREATED', `${normalizedEmail} (${role})`, 'Success');

    res.status(201).json({
      id,
      email: normalizedEmail,
      name: name.trim(),
      avatar,
      role,
      createdAt: now,
    });
  });

  app.patch('/api/org/users/:id', requireAuth, requireRoles('org_admin'), (req, res) => {
    const { role } = req.body || {};
    const validRoles: UserRole[] = ['end_user', 'technician', 'org_admin'];
    if (!validRoles.includes(role)) {
      res.status(400).json({ error: 'Invalid role.' });
      return;
    }
    const target = db
      .prepare('SELECT id, email, name, avatar, role, created_at FROM users WHERE id = ? AND organization_id = ?')
      .get(req.params.id, req.auth!.orgId) as any;
    if (!target) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    if (target.id === req.auth!.sub && role !== 'org_admin') {
      res.status(400).json({ error: 'You cannot demote your own org_admin account.' });
      return;
    }
    if (
      (role === 'technician' || role === 'org_admin') &&
      target.role === 'end_user'
    ) {
      const lic = getOrganizationLicenseStatus(db, req.auth!.orgId);
      if (lic.maxTechnicians !== null && lic.currentTechnicians >= lic.maxTechnicians) {
        res.status(402).json({
          error: `Technician seat limit reached (${lic.currentTechnicians}/${lic.maxTechnicians}) on ${lic.displayName}.`,
        });
        return;
      }
    }
    db.prepare('UPDATE users SET role = ? WHERE id = ? AND organization_id = ?').run(
      role,
      target.id,
      req.auth!.orgId
    );
    writeAudit(req.auth!.orgId, req.auth!.name, 'USER_ROLE_UPDATED', `${target.email} -> ${role}`, 'Success');
    res.json({
      id: target.id,
      email: target.email,
      name: target.name,
      avatar: target.avatar,
      role,
      createdAt: target.created_at,
    });
  });

  app.delete('/api/org/users/:id', requireAuth, requireRoles('org_admin'), (req, res) => {
    if (req.params.id === req.auth!.sub) {
      res.status(400).json({ error: 'You cannot remove your own account.' });
      return;
    }
    const target = db
      .prepare('SELECT id, email FROM users WHERE id = ? AND organization_id = ?')
      .get(req.params.id, req.auth!.orgId) as { id: string; email: string } | undefined;
    if (!target) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    db.prepare('DELETE FROM users WHERE id = ? AND organization_id = ?').run(
      target.id,
      req.auth!.orgId
    );
    writeAudit(req.auth!.orgId, req.auth!.name, 'USER_REMOVED', target.email, 'Success');
    res.json({ ok: true });
  });

  // --- Commercial Licensing & Plan Entitlements ---

  app.get('/api/org/license', requireAuth, (req, res) => {
    const status = getOrganizationLicenseStatus(db, req.auth!.orgId);
    res.json({ status, catalog: Object.values(PLAN_CATALOG) });
  });

  app.post('/api/org/license/activate', requireAuth, requireRoles('org_admin'), (req, res) => {
    const { licenseKey } = req.body || {};
    if (!licenseKey || typeof licenseKey !== 'string') {
      res.status(400).json({ error: 'licenseKey is required.' });
      return;
    }
    const verified = verifySignedLicenseKey(licenseKey);
    if (!verified.valid || !verified.payload) {
      res.status(400).json({ error: verified.error || 'Invalid license key.' });
      return;
    }
    db.prepare('UPDATE organizations SET plan_id = ?, license_key = ? WHERE id = ?').run(
      verified.payload.planId,
      licenseKey.trim(),
      req.auth!.orgId
    );
    writeAudit(
      req.auth!.orgId,
      req.auth!.name,
      'LICENSE_ACTIVATED',
      `${verified.payload.planId} (${verified.payload.licenseId})`,
      'Success'
    );
    res.json({ status: getOrganizationLicenseStatus(db, req.auth!.orgId) });
  });

  app.delete('/api/org/license', requireAuth, requireRoles('org_admin'), (req, res) => {
    db.prepare("UPDATE organizations SET plan_id = 'starter_free', license_key = NULL WHERE id = ?").run(
      req.auth!.orgId
    );
    writeAudit(req.auth!.orgId, req.auth!.name, 'LICENSE_REMOVED', 'Reverted to starter_free', 'Success');
    res.json({ status: getOrganizationLicenseStatus(db, req.auth!.orgId) });
  });

  // --- Tickets & Inbound Webhook ---

  app.get('/api/tickets', requireAuth, (req, res) => {
    const isStaffOnly = req.auth!.role === 'end_user';
    const rows = isStaffOnly
      ? (db
          .prepare('SELECT * FROM tickets WHERE organization_id = ? AND reporter_id = ? ORDER BY created_at DESC')
          .all(req.auth!.orgId, req.auth!.sub) as any[])
      : (db
          .prepare('SELECT * FROM tickets WHERE organization_id = ? ORDER BY created_at DESC')
          .all(req.auth!.orgId) as any[]);

    res.json(rows.map((r) => mapTicketRow(r, !isStaffOnly)));
  });

  app.post('/api/tickets', requireAuth, async (req, res) => {
    const { title, description, priority, category, sentiment, status, resolution, deviceId, logs, attachments } =
      req.body || {};

    if (!title?.trim() || !description?.trim()) {
      res.status(400).json({ error: 'Title and description are required.' });
      return;
    }

    const orgId = req.auth!.orgId;
    const triage =
      priority && category
        ? { priority, category, sentiment: sentiment || 'Neutral' }
        : await aiTriageTicket(getOrgAiConfig(orgId), title, description);

    const id = generateId('TICK');
    const now = new Date().toISOString();
    const finalPriority = priority || triage.priority;
    const finalCategory = category || triage.category;
    const finalSentiment = sentiment || triage.sentiment || 'Neutral';
    const finalStatus = status || 'New';

    db.prepare(
      `INSERT INTO tickets (
        id, organization_id, device_id, reporter_id, reporter_name,
        title, description, category, status, priority, sentiment,
        resolution, sla_deadline, logs_json, attachments_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      orgId,
      deviceId || null,
      req.auth!.sub,
      req.auth!.name,
      title.trim(),
      description.trim(),
      finalCategory,
      finalStatus,
      finalPriority,
      finalSentiment,
      resolution || null,
      computeCustomSlaDeadline(db, orgId, finalPriority),
      JSON.stringify(Array.isArray(logs) ? logs : []),
      JSON.stringify(Array.isArray(attachments) ? attachments : []),
      now,
      now
    );

    db.prepare(
      `INSERT INTO ticket_activities (id, ticket_id, organization_id, type, message, user_id, user_name, is_internal, created_at)
       VALUES (?, ?, ?, 'note', ?, ?, 'FixDesk AI', 0, ?)`
    ).run(
      generateId('ACT'),
      id,
      orgId,
      `Ticket created and categorized as ${finalCategory} (${finalPriority} priority).`,
      req.auth!.sub,
      now
    );

    evaluateOrgAutomationRules(orgId, 'TICKET_CREATED', {
      id,
      title: title.trim(),
      description: description.trim(),
      priority: finalPriority,
      sentiment: finalSentiment,
      category: finalCategory,
    });

    if (finalSentiment === 'Frustrated') {
      evaluateOrgAutomationRules(orgId, 'USER_SENTIMENT_NEGATIVE', {
        id,
        title: title.trim(),
        description: description.trim(),
        priority: finalPriority,
        sentiment: finalSentiment,
      });
    }

    const row = db.prepare('SELECT * FROM tickets WHERE id = ?').get(id);
    const created = mapTicketRow(row, req.auth!.role !== 'end_user');
    realtime.broadcastToOrg(orgId, 'ticket:created', created, ['technician', 'org_admin']);
    void dispatchTicketEvent(db, orgId, 'ticket.created', created, (name, ok, reason) =>
      writeAudit(orgId, 'Integration', 'WEBHOOK_DISPATCH', name, ok ? 'Success' : 'Failure', reason)
    );
    res.status(201).json(created);
  });

  // Closed-Loop Ticket-to-Fix Engine: Create Ticket -> Auto-Fix / Guide User / Escalate -> Resolve with Verified Proof
  app.post('/api/tickets/report-and-fix', requireAuth, async (req, res) => {
    const { title, description, category, priority, deviceId, preferredMode, channel, stages } = req.body || {};
    if (!title?.trim() || !description?.trim()) {
      res.status(400).json({ error: 'Title and description are required.' });
      return;
    }
    const orgId = req.auth!.orgId;
    try {
      const result = await runClosedLoopTicketToFix(db, orgId, getOrgAiConfig(orgId), {
        title: String(title),
        description: String(description),
        category: typeof category === 'string' ? category : undefined,
        priority,
        deviceId: typeof deviceId === 'string' ? deviceId : undefined,
        channel: typeof channel === 'string' ? (channel as any) : 'portal',
        preferredMode:
          preferredMode === 'auto_fix' ||
          preferredMode === 'guide_user' ||
          preferredMode === 'escalate_human' ||
          preferredMode === 'auto'
            ? preferredMode
            : 'auto',
        reporterId: req.auth!.sub,
        reporterName: req.auth!.name,
        stages: Array.isArray(stages) ? stages : undefined,
      });
      const row = db.prepare('SELECT * FROM tickets WHERE id = ?').get(result.ticketId);
      const ticket = mapTicketRow(row, req.auth!.role !== 'end_user');
      realtime.broadcastToOrg(orgId, 'ticket:created', ticket, ['technician', 'org_admin']);
      writeAudit(
        orgId,
        req.auth!.name,
        'TICKET_TO_FIX_RUN',
        result.ticketId,
        'Success',
        `mode=${result.modeChosen}, resolvedBy=${result.resolvedBy || 'pending'}`
      );
      res.status(201).json({ ...result, ticket });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Closed-loop ticket-to-fix failed' });
    }
  });

  app.post('/api/tickets/:id/run-ticket-to-fix', requireAuth, async (req, res) => {
    const orgId = req.auth!.orgId;
    const existing = db
      .prepare('SELECT * FROM tickets WHERE id = ? AND organization_id = ?')
      .get(req.params.id, orgId) as any;
    if (!existing) {
      res.status(404).json({ error: 'Ticket not found' });
      return;
    }
    if (req.auth!.role === 'end_user' && existing.reporter_id && existing.reporter_id !== req.auth!.sub) {
      res.status(403).json({ error: 'Access denied' });
      return;
    }
    const { preferredMode, deviceId, stages } = req.body || {};
    try {
      const result = await runClosedLoopTicketToFix(db, orgId, getOrgAiConfig(orgId), {
        existingTicketId: existing.id,
        title: existing.title,
        description: existing.description,
        category: existing.category,
        priority: existing.priority,
        deviceId: typeof deviceId === 'string' ? deviceId : existing.device_id || undefined,
        preferredMode:
          preferredMode === 'auto_fix' ||
          preferredMode === 'guide_user' ||
          preferredMode === 'escalate_human' ||
          preferredMode === 'auto'
            ? preferredMode
            : 'auto',
        reporterId: existing.reporter_id || req.auth!.sub,
        reporterName: existing.reporter_name || req.auth!.name,
        stages: Array.isArray(stages) ? stages : undefined,
      });
      const row = db.prepare('SELECT * FROM tickets WHERE id = ?').get(existing.id);
      const ticket = mapTicketRow(row, req.auth!.role !== 'end_user');
      realtime.broadcastToOrg(orgId, 'ticket:updated', ticket);
      res.json({ ...result, ticket });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Ticket-to-fix execution failed' });
    }
  });

  app.post('/api/tickets/:id/complete-guided-fix', requireAuth, (req, res) => {
    const orgId = req.auth!.orgId;
    const existing = db
      .prepare('SELECT * FROM tickets WHERE id = ? AND organization_id = ?')
      .get(req.params.id, orgId) as any;
    if (!existing) {
      res.status(404).json({ error: 'Ticket not found' });
      return;
    }
    if (req.auth!.role === 'end_user' && existing.reporter_id && existing.reporter_id !== req.auth!.sub) {
      res.status(403).json({ error: 'Access denied' });
      return;
    }
    const { completedStepIds, note } = req.body || {};
    const outcome = completeGuidedTicketFix(
      db,
      orgId,
      existing.id,
      req.auth!.sub,
      req.auth!.name,
      Array.isArray(completedStepIds) ? completedStepIds : undefined,
      typeof note === 'string' ? note : undefined
    );
    if (!outcome.ok) {
      res.status(400).json({ error: outcome.error || 'Could not complete guided fix' });
      return;
    }
    writeAudit(orgId, req.auth!.name, 'AI_GUIDED_FIX_RESOLVED', existing.id, 'Success');
    const updated = mapTicketRow(
      db.prepare('SELECT * FROM tickets WHERE id = ?').get(existing.id),
      req.auth!.role !== 'end_user'
    );
    realtime.broadcastToOrg(orgId, 'ticket:updated', updated);
    res.json({ ok: true, resolvedBy: 'ai_guided', proof: outcome.proof, ticket: updated });
  });

  app.get('/api/tickets/:id', requireAuth, (req, res) => {
    const row = db
      .prepare('SELECT * FROM tickets WHERE id = ? AND organization_id = ?')
      .get(req.params.id, req.auth!.orgId) as any;
    if (!row) {
      res.status(404).json({ error: 'Ticket not found' });
      return;
    }
    if (req.auth!.role === 'end_user' && row.reporter_id !== req.auth!.sub) {
      res.status(403).json({ error: 'Access denied' });
      return;
    }
    res.json(mapTicketRow(row, req.auth!.role !== 'end_user'));
  });

  app.patch('/api/tickets/:id', requireAuth, requireRoles('technician', 'org_admin'), async (req, res) => {
    const orgId = req.auth!.orgId;
    const existing = db
      .prepare('SELECT * FROM tickets WHERE id = ? AND organization_id = ?')
      .get(req.params.id, orgId) as any;
    if (!existing) {
      res.status(404).json({ error: 'Ticket not found' });
      return;
    }

    const { status, priority, assignedTo, assignedToId, resolution, logs } = req.body || {};
    const now = new Date().toISOString();
    const nextStatus = status ?? existing.status;
    const nextPriority = priority ?? existing.priority;
    const nextAssignedName = assignedTo !== undefined ? assignedTo : existing.assigned_to_name;
    const nextAssignedId = assignedToId !== undefined ? assignedToId : existing.assigned_to_id;
    const nextResolution = resolution !== undefined ? resolution : existing.resolution;
    const nextLogs = logs !== undefined ? JSON.stringify(logs) : existing.logs_json;

    const isHumanResolving = nextStatus === 'Resolved' && existing.status !== 'Resolved';
    const nextResolvedBy = isHumanResolving ? 'human_engineer' : existing.resolved_by;
    const nextResolvedAt = isHumanResolving ? now : existing.resolved_at;
    const nextProofJson =
      isHumanResolving && !existing.verification_proof_json
        ? JSON.stringify({
            beforeState: `Reported issue "${existing.title}"`,
            afterState: nextResolution || `Resolved by human IT engineer ${req.auth!.name}`,
            verifiedBy: 'human-engineer',
            verifiedAt: now,
          })
        : existing.verification_proof_json;

    db.prepare(
      `UPDATE tickets
       SET status = ?, priority = ?, assigned_to_name = ?, assigned_to_id = ?, resolution = ?, logs_json = ?,
           resolved_by = ?, resolved_at = ?, verification_proof_json = ?, updated_at = ?
       WHERE id = ? AND organization_id = ?`
    ).run(
      nextStatus,
      nextPriority,
      nextAssignedName,
      nextAssignedId,
      nextResolution,
      nextLogs,
      nextResolvedBy,
      nextResolvedAt,
      nextProofJson,
      now,
      existing.id,
      orgId
    );

    if (status && status !== existing.status) {
      db.prepare(
        `INSERT INTO ticket_activities (id, ticket_id, organization_id, type, message, user_id, user_name, is_internal, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`
      ).run(
        generateId('ACT'),
        existing.id,
        orgId,
        nextStatus === 'Resolved' ? 'resolution' : 'status_change',
        nextStatus === 'Resolved' && nextResolution
          ? `Resolved issue: ${nextResolution}`
          : `Changed status from ${existing.status} to ${nextStatus}`,
        req.auth!.sub,
        req.auth!.name,
        now
      );
    }

    if (assignedTo && assignedTo !== existing.assigned_to_name) {
      db.prepare(
        `INSERT INTO ticket_activities (id, ticket_id, organization_id, type, message, user_id, user_name, is_internal, created_at)
         VALUES (?, ?, ?, 'assignment', ?, ?, ?, 0, ?)`
      ).run(
        generateId('ACT'),
        existing.id,
        orgId,
        `Assigned ticket to ${assignedTo}`,
        req.auth!.sub,
        req.auth!.name,
        now
      );
    }

    const updated = mapTicketRow(
      db.prepare('SELECT * FROM tickets WHERE id = ?').get(existing.id),
      true
    );
    realtime.broadcastToOrg(orgId, 'ticket:updated', updated);
    void dispatchTicketEvent(db, orgId, 'ticket.updated', updated, (name, ok, reason) =>
      writeAudit(orgId, 'Integration', 'WEBHOOK_DISPATCH', name, ok ? 'Success' : 'Failure', reason)
    );
    res.json(updated);
  });

  app.post('/api/tickets/:id/comments', requireAuth, (req, res) => {
    const { message, isInternal } = req.body || {};
    if (!message?.trim()) {
      res.status(400).json({ error: 'Comment message is required.' });
      return;
    }

    const orgId = req.auth!.orgId;
    const ticket = db
      .prepare('SELECT * FROM tickets WHERE id = ? AND organization_id = ?')
      .get(req.params.id, orgId) as any;
    if (!ticket) {
      res.status(404).json({ error: 'Ticket not found' });
      return;
    }
    if (req.auth!.role === 'end_user' && ticket.reporter_id !== req.auth!.sub) {
      res.status(403).json({ error: 'Access denied' });
      return;
    }

    const internalFlag = req.auth!.role !== 'end_user' && Boolean(isInternal) ? 1 : 0;
    const now = new Date().toISOString();
    const actId = generateId('ACT');

    db.prepare(
      `INSERT INTO ticket_activities (id, ticket_id, organization_id, type, message, user_id, user_name, is_internal, created_at)
       VALUES (?, ?, ?, 'note', ?, ?, ?, ?, ?)`
    ).run(actId, ticket.id, orgId, message.trim(), req.auth!.sub, req.auth!.name, internalFlag, now);

    db.prepare('UPDATE tickets SET updated_at = ? WHERE id = ?').run(now, ticket.id);

    const updated = mapTicketRow(
      db.prepare('SELECT * FROM tickets WHERE id = ?').get(ticket.id),
      req.auth!.role !== 'end_user'
    );
    realtime.broadcastToOrg(
      orgId,
      'ticket:updated',
      updated,
      internalFlag ? ['technician', 'org_admin'] : undefined
    );
    res.status(201).json(updated);
  });

  app.post('/api/tickets/bulk-status', requireAuth, requireRoles('technician', 'org_admin'), (req, res) => {
    const { ticketIds, status } = req.body || {};
    if (!Array.isArray(ticketIds) || !status) {
      res.status(400).json({ error: 'ticketIds array and status are required.' });
      return;
    }
    const now = new Date().toISOString();
    const stmt = db.prepare(
      'UPDATE tickets SET status = ?, updated_at = ? WHERE id = ? AND organization_id = ?'
    );
    for (const id of ticketIds) {
      stmt.run(status, now, String(id), req.auth!.orgId);
    }
    res.json({ updated: ticketIds.length });
  });

  // Autonomous Tier-1 AI Resolution (Fix-First, Escalate-Only-When-Needed)
  app.post('/api/tickets/:id/auto-resolve', requireAuth, async (req, res) => {
    const orgId = req.auth!.orgId;
    const ticketRow = db
      .prepare('SELECT * FROM tickets WHERE id = ? AND organization_id = ?')
      .get(req.params.id, orgId) as any;
    if (!ticketRow) {
      res.status(404).json({ error: 'Ticket not found' });
      return;
    }

    const deviceRow = ticketRow.device_id
      ? (db
          .prepare('SELECT id, os_platform FROM devices WHERE id = ? AND organization_id = ?')
          .get(ticketRow.device_id, orgId) as { id: string; os_platform: string } | undefined)
      : undefined;

    const outcome = await attemptAutonomousResolution(db, orgId, getOrgAiConfig(orgId), {
      ticketId: ticketRow.id,
      title: ticketRow.title,
      description: ticketRow.description,
      reporterName: ticketRow.reporter_name,
      deviceId: deviceRow?.id,
      devicePlatform: deviceRow?.os_platform,
    });

    const now = new Date().toISOString();
    let assignedTech: { id: string; name: string; email: string } | null = null;
    let queuedCommandIds: string[] = [];

    if (outcome.resolved) {
      db.prepare(
        "UPDATE tickets SET status = 'AI Resolved', resolution = ?, resolved_by = 'ai_autonomous', fix_mode = 'auto_fix', ai_verification_status = 'pending', resolved_at = ?, updated_at = ? WHERE id = ?"
      ).run(outcome.responseMessage, now, now, ticketRow.id);
      db.prepare(
        `INSERT INTO ticket_activities (id, ticket_id, organization_id, type, message, user_name, is_internal, created_at)
         VALUES (?, ?, ?, 'resolution', ?, 'FixDesk AI', 0, ?)`
      ).run(generateId('ACT'), ticketRow.id, orgId, outcome.responseMessage, now);
    } else {
      assignedTech = pickLeastLoadedTechnician(db, orgId);
      if (deviceRow && outcome.recommendedPlaybookId) {
        queuedCommandIds = queueDiagnosticPlaybookForEscalation(
          db,
          orgId,
          deviceRow.id,
          outcome.recommendedPlaybookId
        );
      }
      db.prepare(
        `UPDATE tickets
         SET status = 'Needs Attention', assigned_to_id = COALESCE(?, assigned_to_id),
             assigned_to_name = COALESCE(?, assigned_to_name), updated_at = ?
         WHERE id = ?`
      ).run(assignedTech?.id || null, assignedTech?.name || null, now, ticketRow.id);
      db.prepare(
        `INSERT INTO ticket_activities (id, ticket_id, organization_id, type, message, user_name, is_internal, created_at)
         VALUES (?, ?, ?, 'note', ?, 'FixDesk AI', 1, ?)`
      ).run(
        generateId('ACT'),
        ticketRow.id,
        orgId,
        `Escalated to ${assignedTech?.name || 'Human IT'}: ${outcome.escalationReason || 'Requires technician review.'}`,
        now
      );
    }

    const updated = mapTicketRow(
      db.prepare('SELECT * FROM tickets WHERE id = ?').get(ticketRow.id),
      req.auth!.role !== 'end_user'
    );
    realtime.broadcastToOrg(orgId, 'ticket:updated', updated);
    if (outcome.escalatedToHuman) {
      void dispatchTicketEvent(db, orgId, 'ticket.updated', updated);
    }

    res.json({
      ticket: updated,
      outcome,
      assignedTechnician: assignedTech?.name || null,
      queuedCommandIds,
    });
  });

  // Closed-Loop AI Resolution Verification (Confirm Solved vs Reopen & Escalate to Human IT)
  app.post('/api/tickets/:id/verify-resolution', requireAuth, (req, res) => {
    const orgId = req.auth!.orgId;
    const { verified, note } = req.body || {};
    if (typeof verified !== 'boolean') {
      res.status(400).json({ error: 'verified (boolean) is required.' });
      return;
    }

    const row = db
      .prepare('SELECT * FROM tickets WHERE id = ? AND organization_id = ?')
      .get(req.params.id, orgId) as any;
    if (!row) {
      res.status(404).json({ error: 'Ticket not found' });
      return;
    }
    if (req.auth!.role === 'end_user' && row.reporter_id && row.reporter_id !== req.auth!.sub) {
      res.status(403).json({ error: 'Access denied' });
      return;
    }

    const now = new Date().toISOString();
    const cleanNote = typeof note === 'string' && note.trim() ? note.trim() : null;
    let assignedTech: { id: string; name: string; email: string } | null = null;

    if (verified) {
      db.prepare(
        "UPDATE tickets SET ai_verification_status = 'verified', ai_verification_note = ?, updated_at = ? WHERE id = ?"
      ).run(cleanNote, now, row.id);
      db.prepare(
        `INSERT INTO ticket_activities (id, ticket_id, organization_id, type, message, user_id, user_name, is_internal, created_at)
         VALUES (?, ?, ?, 'resolution', ?, ?, ?, 0, ?)`
      ).run(
        generateId('ACT'),
        row.id,
        orgId,
        cleanNote
          ? `Confirmed AI resolution worked: ${cleanNote}`
          : 'Confirmed FixDesk AI resolution solved the issue.',
        req.auth!.sub,
        req.auth!.name,
        now
      );
      writeAudit(orgId, req.auth!.name, 'AI_RESOLUTION_VERIFIED', row.id, 'Success');
    } else {
      assignedTech = pickLeastLoadedTechnician(db, orgId);
      db.prepare(
        `UPDATE tickets
         SET status = 'Needs Attention',
             ai_verification_status = 'reopened',
             ai_verification_note = ?,
             assigned_to_id = COALESCE(?, assigned_to_id),
             assigned_to_name = COALESCE(?, assigned_to_name),
             updated_at = ?
         WHERE id = ?`
      ).run(cleanNote, assignedTech?.id || null, assignedTech?.name || null, now, row.id);
      db.prepare(
        `INSERT INTO ticket_activities (id, ticket_id, organization_id, type, message, user_id, user_name, is_internal, created_at)
         VALUES (?, ?, ?, 'status_change', ?, ?, ?, 0, ?)`
      ).run(
        generateId('ACT'),
        row.id,
        orgId,
        `Marked AI fix as unsuccessful${cleanNote ? ` ("${cleanNote}")` : ''} and escalated to ${assignedTech?.name || 'Human IT'}.`,
        req.auth!.sub,
        req.auth!.name,
        now
      );
      writeAudit(
        orgId,
        req.auth!.name,
        'AI_RESOLUTION_REOPENED',
        row.id,
        'Failure',
        cleanNote || 'Escalated to human IT'
      );
    }

    const updated = mapTicketRow(
      db.prepare('SELECT * FROM tickets WHERE id = ?').get(row.id),
      req.auth!.role !== 'end_user'
    );
    realtime.broadcastToOrg(orgId, 'ticket:updated', updated);
    if (!verified) {
      void dispatchTicketEvent(db, orgId, 'ticket.updated', updated);
    }
    res.json({ ticket: updated, assignedTechnician: assignedTech?.name || null });
  });

  app.get('/api/org/ai-metrics', requireAuth, (req, res) => {
    res.json(computeAiVsHumanMetrics(db, req.auth!.orgId));
  });

  // Two-Way Microsoft Teams & Skype Bot Framework Endpoint
  app.post('/api/bots/microsoft/messages', async (req, res) => {
    const secret = String(req.headers['x-fixdesk-webhook-secret'] || req.query.secret || '');
    if (!secret) {
      res.status(401).json({ error: 'Missing X-FixDesk-Webhook-Secret header or secret query param' });
      return;
    }
    const org = db
      .prepare('SELECT * FROM organizations WHERE webhook_secret = ?')
      .get(secret) as any;
    if (!org) {
      res.status(401).json({ error: 'Invalid bot secret' });
      return;
    }

    const activity = req.body || {};
    if (activity.type && activity.type !== 'message') {
      res.json({ type: 'message', text: 'FixDesk AI IT Support Bot connected.' });
      return;
    }

    const channelId = String(activity.channelId || 'teams').toLowerCase();
    const channel: 'skype' | 'teams' = channelId.includes('skype') ? 'skype' : 'teams';
    const text = String(activity.text || '').trim();
    if (!text) {
      res.status(400).json({ error: 'Activity text is required.' });
      return;
    }

    const result = await handleChatBotMessage(
      db,
      org.id,
      getOrgAiConfig(org.id),
      {
        channel,
        externalConversationId: String(activity.conversation?.id || generateId('CONV')),
        senderName: String(activity.from?.name || 'Employee'),
        senderEmail: activity.from?.email,
        text,
        teamsServiceUrl: activity.serviceUrl ? String(activity.serviceUrl) : undefined,
        teamsActivityId: activity.id ? String(activity.id) : undefined,
      },
      (event, ticketId, escalated) => {
        const row = db.prepare('SELECT * FROM tickets WHERE id = ?').get(ticketId);
        if (!row) return;
        const mapped = mapTicketRow(row, true);
        realtime.broadcastToOrg(org.id, event, mapped, ['technician', 'org_admin']);
        if (escalated) {
          void dispatchTicketEvent(db, org.id, 'ticket.updated', mapped);
        }
      }
    );

    res.json({
      type: 'message',
      channelId: channel,
      replyToId: activity.id || null,
      conversation: activity.conversation || null,
      text: result.replyText,
      ticketId: result.ticketId,
      escalatedToHuman: result.escalatedToHuman,
      assignedTechnician: result.assignedTechnician || null,
    });
  });

  // Two-Way Slack Events API Endpoint (with HMAC-SHA256 signing-secret + replay protection)
  app.post('/api/bots/slack/events', async (req, res) => {
    const body = req.body || {};
    if (body.type === 'url_verification' && body.challenge) {
      res.json({ challenge: body.challenge });
      return;
    }

    const slackSigningSecret = (process.env.SLACK_SIGNING_SECRET || '').trim();
    if (slackSigningSecret) {
      const tsHeader = String(req.headers['x-slack-request-timestamp'] || '');
      const sigHeader = String(req.headers['x-slack-signature'] || '');
      const tsNum = Number(tsHeader);
      const rawBody = req.rawBody ?? JSON.stringify(body);
      if (
        !Number.isFinite(tsNum) ||
        Math.abs(Math.floor(Date.now() / 1000) - tsNum) > 300 ||
        !sigHeader.startsWith('v0=')
      ) {
        res.status(401).json({ error: 'Invalid or stale Slack request signature.' });
        return;
      }
      const expectedSig = `v0=${crypto
        .createHmac('sha256', slackSigningSecret)
        .update(`v0:${tsHeader}:${rawBody}`, 'utf8')
        .digest('hex')}`;
      const a = Buffer.from(sigHeader, 'utf8');
      const b = Buffer.from(expectedSig, 'utf8');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        res.status(401).json({ error: 'Slack HMAC-SHA256 signature mismatch.' });
        return;
      }
    }

    const secret = String(req.headers['x-fixdesk-webhook-secret'] || req.query.secret || '');
    const org = secret
      ? (db.prepare('SELECT * FROM organizations WHERE webhook_secret = ?').get(secret) as any)
      : undefined;
    if (!org) {
      res.status(401).json({ error: 'Invalid Slack bot secret' });
      return;
    }

    const evt = body.event || body;
    // Ignore bot's own messages to prevent feedback loops
    if (evt.bot_id || evt.subtype === 'bot_message') {
      res.json({ ok: true, ignored: true });
      return;
    }
    const text = String(evt.text || '').trim();
    if (!text) {
      res.json({ ok: true });
      return;
    }

    const threadTs = String(evt.thread_ts || evt.ts || '');
    const result = await handleChatBotMessage(db, org.id, getOrgAiConfig(org.id), {
      channel: 'slack',
      externalConversationId: String(threadTs || evt.channel || generateId('SLK')),
      senderName: String(evt.user_name || evt.user || 'Slack User'),
      text,
      slackChannelId: evt.channel ? String(evt.channel) : undefined,
      slackThreadTs: threadTs || undefined,
    });

    res.json({
      ok: true,
      channel: evt.channel || null,
      threadTs: threadTs || null,
      replyText: result.replyText,
      ticketId: result.ticketId,
      escalatedToHuman: result.escalatedToHuman,
      assignedTechnician: result.assignedTechnician || null,
    });
  });

  // Inbound ClickUp Webhook -> Autonomous AI Triage & Resolution
  app.post('/api/bots/clickup/webhook', async (req, res) => {
    const secret = String(req.headers['x-fixdesk-webhook-secret'] || req.query.secret || '');
    const org = secret
      ? (db.prepare('SELECT * FROM organizations WHERE webhook_secret = ?').get(secret) as any)
      : undefined;
    if (!org) {
      res.status(401).json({ error: 'Invalid ClickUp webhook secret' });
      return;
    }

    const body = req.body || {};
    const taskId = String(body.task_id || body.task?.id || generateId('CU'));
    const historyItem = Array.isArray(body.history_items) ? body.history_items[0] : null;
    const text = String(
      historyItem?.comment?.text_content ||
        body.task?.description ||
        body.task?.name ||
        body.text ||
        ''
    ).trim();
    if (!text) {
      res.json({ ok: true, ignored: true });
      return;
    }

    const senderName = String(
      historyItem?.user?.username || body.task?.creator?.username || body.senderName || 'ClickUp User'
    );
    const result = await handleChatBotMessage(
      db,
      org.id,
      getOrgAiConfig(org.id),
      {
        channel: 'clickup',
        externalConversationId: `CLICKUP-${taskId}`,
        senderName,
        text,
      },
      (event, ticketId, escalated) => {
        const row = db.prepare('SELECT * FROM tickets WHERE id = ?').get(ticketId);
        if (!row) return;
        const mapped = mapTicketRow(row, true);
        realtime.broadcastToOrg(org.id, event, mapped, ['technician', 'org_admin']);
        if (escalated) {
          void dispatchTicketEvent(db, org.id, 'ticket.updated', mapped);
        }
      }
    );

    res.json({
      ok: true,
      source: 'clickup',
      taskId,
      ticketId: result.ticketId,
      replyText: result.replyText,
      escalatedToHuman: result.escalatedToHuman,
      assignedTechnician: result.assignedTechnician || null,
    });
  });

  // Push / Sync a Ticket Directly to Connected Slack / Teams / ClickUp / Jira / ServiceNow Channels
  app.post('/api/tickets/:id/notify-channels', requireAuth, requireRoles('technician', 'org_admin'), async (req, res) => {
    const orgId = req.auth!.orgId;
    const row = db
      .prepare('SELECT * FROM tickets WHERE id = ? AND organization_id = ?')
      .get(req.params.id, orgId);
    if (!row) {
      res.status(404).json({ error: 'Ticket not found' });
      return;
    }
    const ticket = mapTicketRow(row, true);
    const deliveries = await dispatchTicketEvent(db, orgId, 'ticket.created', ticket);
    writeAudit(
      orgId,
      req.auth!.name,
      'TICKET_SYNCED_TO_CHANNELS',
      `${ticket.id} (${deliveries.length} channel(s))`,
      'Success'
    );
    res.json({ ok: true, deliveries });
  });

  // Workspace Chat Channels Presence (Employee-readable, Admin-editable) & Live Bot Simulator
  app.get('/api/org/channels', requireAuth, (req, res) => {
    res.json(getOrgChannels(req.auth!.orgId));
  });

  app.patch('/api/org/channels', requireAuth, requireRoles('org_admin'), (req, res) => {
    const orgId = req.auth!.orgId;
    const current = getOrgChannels(orgId);
    const body = req.body || {};
    const next = {
      botDisplayName:
        typeof body.botDisplayName === 'string' && body.botDisplayName.trim()
          ? body.botDisplayName.trim().slice(0, 40)
          : current.botDisplayName,
      botHandle:
        typeof body.botHandle === 'string' && body.botHandle.trim()
          ? body.botHandle.trim().slice(0, 32)
          : current.botHandle,
      slack: typeof body.slack === 'boolean' ? body.slack : current.slack,
      teams: typeof body.teams === 'boolean' ? body.teams : current.teams,
      skype: typeof body.skype === 'boolean' ? body.skype : current.skype,
      clickup: typeof body.clickup === 'boolean' ? body.clickup : current.clickup,
    };
    db.prepare('UPDATE organizations SET chat_channels_json = ? WHERE id = ?').run(
      JSON.stringify(next),
      orgId
    );
    writeAudit(orgId, req.auth!.name, 'ORG_CHAT_CHANNELS_UPDATED', next.botDisplayName, 'Success');
    res.json(getOrgChannels(orgId));
  });

  app.post('/api/bots/simulate', requireAuth, requireRoles('technician', 'org_admin'), async (req, res) => {
    const orgId = req.auth!.orgId;
    const { channel = 'slack', conversationId, senderName, text } = req.body || {};
    const validChannels = ['slack', 'teams', 'skype', 'clickup'];
    if (!validChannels.includes(channel) || !text?.trim()) {
      res.status(400).json({ error: 'Valid channel and message text are required.' });
      return;
    }

    const result = await handleChatBotMessage(
      db,
      orgId,
      getOrgAiConfig(orgId),
      {
        channel,
        externalConversationId: String(conversationId || `SIM-${Date.now()}`),
        senderName: String(senderName || 'Alex Employee'),
        text: String(text).trim(),
      },
      (event, ticketId, escalated) => {
        const row = db.prepare('SELECT * FROM tickets WHERE id = ?').get(ticketId);
        if (!row) return;
        const mapped = mapTicketRow(row, true);
        realtime.broadcastToOrg(orgId, event, mapped, ['technician', 'org_admin']);
        if (escalated) {
          void dispatchTicketEvent(db, orgId, 'ticket.updated', mapped);
        }
      }
    );

    res.json(result);
  });

  // --- Identity Action Connectors (Entra ID / Okta / Google Workspace / Simulation) ---

  app.get('/api/org/identity-connector', requireAuth, requireRoles('technician', 'org_admin'), (req, res) => {
    res.json(getIdentityConnectorConfig(db, req.auth!.orgId));
  });

  app.put('/api/org/identity-connector', requireAuth, requireRoles('org_admin'), (req, res) => {
    const { provider, tenantOrDomain, clientId, secret, enabled } = req.body || {};
    const valid: IdentityProviderType[] = ['simulation', 'entra_id', 'okta', 'google_workspace'];
    if (!valid.includes(provider)) {
      res.status(400).json({ error: 'Valid identity provider is required.' });
      return;
    }
    const saved = saveIdentityConnectorConfig(db, req.auth!.orgId, {
      provider,
      tenantOrDomain,
      clientId,
      secret,
      enabled,
    });
    writeAudit(req.auth!.orgId, req.auth!.name, 'IDENTITY_CONNECTOR_UPDATED', provider, 'Success');
    res.json(saved);
  });

  app.post('/api/identity/actions', requireAuth, requireRoles('technician', 'org_admin'), async (req, res) => {
    const { action, targetEmail, ticketId } = req.body || {};
    const validActions: IdentityActionType[] = [
      'unlock_account',
      'revoke_sessions',
      'trigger_password_reset',
      'reset_mfa',
      'lookup_user_licenses',
    ];
    if (!validActions.includes(action) || !targetEmail) {
      res.status(400).json({ error: 'Valid action and targetEmail are required.' });
      return;
    }

    try {
      const result = await executeIdentityAction(db, req.auth!.orgId, action, String(targetEmail));
      writeAudit(
        req.auth!.orgId,
        req.auth!.name,
        `IDENTITY_${action.toUpperCase()}`,
        `${targetEmail} (${result.provider}/${result.mode})`,
        'Success'
      );

      if (ticketId) {
        const exists = db
          .prepare('SELECT id FROM tickets WHERE id = ? AND organization_id = ?')
          .get(ticketId, req.auth!.orgId);
        if (exists) {
          const now = new Date().toISOString();
          db.prepare(
            `INSERT INTO ticket_activities (id, ticket_id, organization_id, type, message, user_id, user_name, is_internal, created_at)
             VALUES (?, ?, ?, 'note', ?, ?, ?, 0, ?)`
          ).run(generateId('ACT'), ticketId, req.auth!.orgId, result.summary, req.auth!.sub, req.auth!.name, now);
          const updated = mapTicketRow(db.prepare('SELECT * FROM tickets WHERE id = ?').get(ticketId), true);
          realtime.broadcastToOrg(req.auth!.orgId, 'ticket:updated', updated);
        }
      }

      res.json(result);
    } catch (err: any) {
      writeAudit(
        req.auth!.orgId,
        req.auth!.name,
        `IDENTITY_${String(action).toUpperCase()}`,
        String(targetEmail),
        'Failure',
        err?.message
      );
      res.status(400).json({ error: err?.message || 'Identity action failed.' });
    }
  });

  // Inbound Email / Slack / Teams / Webhook-to-Ticket
  app.post('/api/webhooks/inbound-ticket', async (req, res) => {
    const secret = String(req.headers['x-fixdesk-webhook-secret'] || '');
    if (!secret) {
      res.status(401).json({ error: 'Missing X-FixDesk-Webhook-Secret header' });
      return;
    }
    const org = db
      .prepare('SELECT * FROM organizations WHERE webhook_secret = ?')
      .get(secret) as any;
    if (!org) {
      res.status(401).json({ error: 'Invalid webhook secret' });
      return;
    }

    const { title, description, reporterName, source } = req.body || {};
    if (!title?.trim() || !description?.trim()) {
      res.status(400).json({ error: 'title and description are required' });
      return;
    }

    const triage = await aiTriageTicket(getOrgAiConfig(org.id), title, description);
    const id = generateId('TICK');
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO tickets (
        id, organization_id, reporter_name, title, description,
        category, status, priority, sentiment, sla_deadline, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'New', ?, ?, ?, ?, ?)`
    ).run(
      id,
      org.id,
      reporterName?.trim() || `Inbound (${source || 'Webhook'})`,
      title.trim(),
      description.trim(),
      triage.category,
      triage.priority,
      triage.sentiment,
      computeSlaDeadline(triage.priority),
      now,
      now
    );

    const created = mapTicketRow(db.prepare('SELECT * FROM tickets WHERE id = ?').get(id), true);
    realtime.broadcastToOrg(org.id, 'ticket:created', created, ['technician', 'org_admin']);
    res.status(201).json(created);
  });

  // --- Endpoint Devices & Remote Diagnostic Queue ---

  app.post('/api/devices/enroll', (req, res) => {
    const {
      enrollmentToken,
      hostname,
      osPlatform,
      osDistro,
      osRelease,
      arch,
      cpuModel,
      totalMemory,
      loggedInUser,
      agentVersion,
    } = req.body || {};

    if (!enrollmentToken || !hostname || !osPlatform) {
      res.status(400).json({ error: 'enrollmentToken, hostname, and osPlatform are required.' });
      return;
    }

    const org = db
      .prepare('SELECT id, name FROM organizations WHERE enrollment_token = ?')
      .get(String(enrollmentToken).trim()) as { id: string; name: string } | undefined;

    if (!org) {
      res.status(401).json({ error: 'Invalid enrollment token.' });
      return;
    }

    const lic = getOrganizationLicenseStatus(db, org.id);
    if (lic.maxEndpoints !== null && lic.currentEndpoints >= lic.maxEndpoints) {
      res.status(402).json({
        error: `Endpoint limit reached (${lic.currentEndpoints}/${lic.maxEndpoints}) on ${lic.displayName}. Upgrade or activate a commercial license in Settings -> Billing & License.`,
      });
      return;
    }

    const deviceId = generateId('DEV');
    const deviceToken = generateOpaqueToken('fxd');
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO devices (
        id, organization_id, device_token_hash, hostname, os_platform, os_distro, os_release,
        arch, cpu_model, total_memory, logged_in_user, ip_address, agent_version, last_seen_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      deviceId,
      org.id,
      hashOpaqueToken(deviceToken),
      hostname,
      osPlatform,
      osDistro || null,
      osRelease || null,
      arch || null,
      cpuModel || null,
      totalMemory || null,
      loggedInUser || null,
      req.ip || null,
      agentVersion || '0.2.0',
      now,
      now
    );

    writeAudit(org.id, loggedInUser || hostname, 'DEVICE_ENROLLED', hostname, 'Success');

    res.status(201).json({
      deviceId,
      deviceToken,
      organizationId: org.id,
      organizationName: org.name,
    });
  });

  app.post('/api/devices/heartbeat', requireDevice, (req, res) => {
    const {
      cpuUsage = 0,
      memUsage = 0,
      diskUsage = 0,
      loggedInUser,
      ipAddress,
      servicePrivilege,
      autoHealEvents,
    } = req.body || {};
    const now = new Date().toISOString();
    const device = req.device!;

    if (Array.isArray(autoHealEvents) && autoHealEvents.length > 0) {
      for (const ev of autoHealEvents.slice(0, 5)) {
        const msg = String(ev?.action || ev?.type || 'Proactive AIOps anomaly detected');
        writeAudit(
          device.organization_id,
          'FixDesk Agent (AIOps)',
          'PROACTIVE_AIOPS_ANOMALY',
          device.hostname,
          'Success',
          msg
        );
      }
      realtime.broadcastToOrg(
        device.organization_id,
        'device:auto_heal',
        { deviceId: device.id, hostname: device.hostname, events: autoHealEvents, timestamp: now },
        ['technician', 'org_admin']
      );
    }

    db.prepare(
      `UPDATE devices
       SET cpu_usage = ?, mem_usage = ?, disk_usage = ?, logged_in_user = COALESCE(?, logged_in_user),
           ip_address = COALESCE(?, ip_address),
           service_privilege = COALESCE(?, service_privilege),
           last_seen_at = ?
       WHERE id = ?`
    ).run(
      Math.round(Number(cpuUsage) || 0),
      Math.round(Number(memUsage) || 0),
      Math.round(Number(diskUsage) || 0),
      loggedInUser || null,
      ipAddress || req.ip || null,
      typeof servicePrivilege === 'string' && servicePrivilege.trim() ? servicePrivilege.trim() : null,
      now,
      device.id
    );

    const pendingCommands = db
      .prepare(
        "SELECT id, command, issued_by_name, created_at FROM device_commands WHERE device_id = ? AND status = 'pending' ORDER BY created_at ASC"
      )
      .all(device.id);

    realtime.broadcastToOrg(
      device.organization_id,
      'device:heartbeat',
      {
        deviceId: device.id,
        hostname: device.hostname,
        cpuUsage: Math.round(Number(cpuUsage) || 0),
        memUsage: Math.round(Number(memUsage) || 0),
        diskUsage: Math.round(Number(diskUsage) || 0),
        lastSeenAt: now,
      },
      ['technician', 'org_admin']
    );

    res.json({ ok: true, pendingCommands });
  });

  app.get('/api/devices', requireAuth, requireRoles('technician', 'org_admin'), (req, res) => {
    const rows = db
      .prepare('SELECT * FROM devices WHERE organization_id = ? ORDER BY last_seen_at DESC')
      .all(req.auth!.orgId) as any[];

    const now = Date.now();
    res.json(
      rows.map((d) => ({
        id: d.id,
        organizationId: d.organization_id,
        hostname: d.hostname,
        osPlatform: d.os_platform,
        osDistro: d.os_distro,
        osRelease: d.os_release,
        arch: d.arch,
        cpuModel: d.cpu_model,
        totalMemory: d.total_memory,
        loggedInUser: d.logged_in_user,
        ipAddress: d.ip_address,
        agentVersion: d.agent_version,
        deviceGroup: d.device_group || 'General',
        tags: JSON.parse(d.tags_json || '[]'),
        unattendedEnabled: Boolean(d.unattended_enabled),
        servicePrivilege: d.service_privilege || 'Standard',
        cpuUsage: d.cpu_usage,
        memUsage: d.mem_usage,
        diskUsage: d.disk_usage,
        lastSeenAt: d.last_seen_at,
        createdAt: d.created_at,
        online:
          realtime.isDeviceConnected(d.id) || now - new Date(d.last_seen_at).getTime() < 120_000,
      }))
    );
  });

  app.patch('/api/devices/:id', requireAuth, requireRoles('technician', 'org_admin'), (req, res) => {
    const existing = db
      .prepare('SELECT * FROM devices WHERE id = ? AND organization_id = ?')
      .get(req.params.id, req.auth!.orgId) as any;
    if (!existing) {
      res.status(404).json({ error: 'Device not found' });
      return;
    }
    const { deviceGroup, tags, unattendedEnabled } = req.body || {};
    const nextGroup =
      typeof deviceGroup === 'string' && deviceGroup.trim()
        ? deviceGroup.trim()
        : existing.device_group || 'General';
    const nextTags = Array.isArray(tags)
      ? JSON.stringify(tags.map((t) => String(t).trim()).filter(Boolean))
      : existing.tags_json || '[]';
    const nextUnattended =
      typeof unattendedEnabled === 'boolean'
        ? unattendedEnabled
          ? 1
          : 0
        : existing.unattended_enabled || 0;

    db.prepare(
      'UPDATE devices SET device_group = ?, tags_json = ?, unattended_enabled = ? WHERE id = ? AND organization_id = ?'
    ).run(nextGroup, nextTags, nextUnattended, existing.id, req.auth!.orgId);

    if (typeof unattendedEnabled === 'boolean') {
      writeAudit(
        req.auth!.orgId,
        req.auth!.name,
        unattendedEnabled ? 'UNATTENDED_ACCESS_ENABLED' : 'UNATTENDED_ACCESS_DISABLED',
        existing.hostname,
        'Success'
      );
    }

    res.json({
      id: existing.id,
      deviceGroup: nextGroup,
      tags: JSON.parse(nextTags),
      unattendedEnabled: Boolean(nextUnattended),
    });
  });

  // Unattended Background Remote Session Trigger (no user click required if device policy allows)
  app.post(
    '/api/devices/:id/unattended-session',
    requireAuth,
    requireRoles('technician', 'org_admin'),
    (req, res) => {
      const device = db
        .prepare('SELECT * FROM devices WHERE id = ? AND organization_id = ?')
        .get(req.params.id, req.auth!.orgId) as any;
      if (!device) {
        res.status(404).json({ error: 'Device not found' });
        return;
      }
      if (!device.unattended_enabled) {
        res.status(403).json({
          error: 'Unattended access is disabled for this endpoint. Enable Unattended Access in Device Settings first.',
        });
        return;
      }
      const sessionId = generateId('UNATT');
      const payload = {
        sessionId,
        targetDeviceId: device.id,
        hostname: device.hostname,
        fromUserId: req.auth!.sub,
        technicianName: req.auth!.name,
      };
      realtime.sendToDevice(req.auth!.orgId, device.id, 'remote:unattended_connect', payload);
      realtime.broadcastToOrg(req.auth!.orgId, 'remote:unattended_connect', payload);
      writeAudit(
        req.auth!.orgId,
        req.auth!.name,
        'UNATTENDED_REMOTE_SESSION_STARTED',
        device.hostname,
        'Success',
        `Session ${sessionId} (${device.service_privilege || 'Standard'})`
      );
      res.status(201).json({ ok: true, sessionId, deviceId: device.id, hostname: device.hostname });
    }
  );

  // Patch Management Engine (Action1-grade OS & package update tracking + maintenance windows)
  app.post('/api/devices/patches/report', requireDevice, (req, res) => {
    const patches = Array.isArray(req.body?.patches) ? req.body.patches : [];
    const count = replaceDevicePatches(db, req.device!.organization_id, req.device!.id, patches);
    res.json({ ok: true, recorded: count });
  });

  app.get(
    '/api/devices/:id/patches',
    requireAuth,
    requireRoles('technician', 'org_admin'),
    (req, res) => {
      res.json(listDevicePatches(db, req.auth!.orgId, String(req.params.id)));
    }
  );

  app.post(
    '/api/devices/:id/patches/scan',
    requireAuth,
    requireRoles('technician', 'org_admin'),
    (req, res) => {
      const device = db
        .prepare('SELECT * FROM devices WHERE id = ? AND organization_id = ?')
        .get(req.params.id, req.auth!.orgId) as any;
      if (!device) {
        res.status(404).json({ error: 'Device not found' });
        return;
      }
      const cmdId = generateId('CMD');
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO device_commands (id, device_id, organization_id, issued_by_user_id, issued_by_name, command, status, created_at)
         VALUES (?, ?, ?, ?, ?, '__FIXDESK_SCAN_PATCHES__', 'pending', ?)`
      ).run(cmdId, device.id, req.auth!.orgId, req.auth!.sub, req.auth!.name, now);
      writeAudit(req.auth!.orgId, req.auth!.name, 'PATCH_SCAN_QUEUED', device.hostname, 'Success');
      res.status(201).json({ ok: true, commandId: cmdId });
    }
  );

  app.get('/api/patches/summary', requireAuth, requireRoles('technician', 'org_admin'), (req, res) => {
    res.json(getFleetPatchSummary(db, req.auth!.orgId));
  });

  app.get('/api/patches/schedules', requireAuth, requireRoles('technician', 'org_admin'), (req, res) => {
    res.json(listPatchSchedules(db, req.auth!.orgId));
  });

  app.post('/api/patches/schedules', requireAuth, requireRoles('org_admin'), (req, res) => {
    const { name, deviceGroup, dayOfWeek, windowStartUtc, autoApproveSeverity, rebootPolicy } =
      req.body || {};
    if (!name?.trim()) {
      res.status(400).json({ error: 'Schedule name is required.' });
      return;
    }
    const created = createPatchSchedule(db, req.auth!.orgId, {
      name,
      deviceGroup,
      dayOfWeek,
      windowStartUtc,
      autoApproveSeverity,
      rebootPolicy,
    });
    writeAudit(
      req.auth!.orgId,
      req.auth!.name,
      'PATCH_SCHEDULE_CREATED',
      `${created.name} (${created.deviceGroup} ${created.dayOfWeek} ${created.windowStartUtc} UTC)`,
      'Success'
    );
    res.status(201).json(created);
  });

  app.delete('/api/patches/schedules/:id', requireAuth, requireRoles('org_admin'), (req, res) => {
    db.prepare('DELETE FROM patch_schedules WHERE id = ? AND organization_id = ?').run(
      req.params.id,
      req.auth!.orgId
    );
    res.json({ ok: true });
  });

  app.post(
    '/api/devices/batch-playbook',
    requireAuth,
    requireRoles('technician', 'org_admin'),
    (req, res) => {
      const { playbookId, deviceGroup, deviceIds } = req.body || {};
      if (!playbookId) {
        res.status(400).json({ error: 'playbookId is required.' });
        return;
      }

      const targets =
        Array.isArray(deviceIds) && deviceIds.length > 0
          ? (db
              .prepare(
                `SELECT * FROM devices WHERE organization_id = ? AND id IN (${deviceIds
                  .map(() => '?')
                  .join(',')})`
              )
              .all(req.auth!.orgId, ...deviceIds) as any[])
          : deviceGroup && deviceGroup !== 'All'
          ? (db
              .prepare('SELECT * FROM devices WHERE organization_id = ? AND device_group = ?')
              .all(req.auth!.orgId, String(deviceGroup)) as any[])
          : (db
              .prepare('SELECT * FROM devices WHERE organization_id = ?')
              .all(req.auth!.orgId) as any[]);

      const now = new Date().toISOString();
      const queued: any[] = [];

      for (const device of targets) {
        const resolved = getPlaybookCommandsForPlatform(String(playbookId), device.os_platform);
        if (!resolved) continue;
        for (const cmd of resolved.commands) {
          const validation = parseAndValidateCommand(cmd, device.os_platform);
          if (validation.ok === false) continue;
          const cmdId = generateId('CMD');
          db.prepare(
            `INSERT INTO device_commands (id, organization_id, device_id, issued_by_user_id, issued_by_name, command, status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`
          ).run(cmdId, req.auth!.orgId, device.id, req.auth!.sub, req.auth!.name, cmd, now);
          realtime.sendToDevice(req.auth!.orgId, device.id, 'device:command', {
            id: cmdId,
            command: cmd,
            issuedBy: req.auth!.name,
          });
          queued.push({ id: cmdId, deviceId: device.id, hostname: device.hostname, command: cmd });
        }
      }

      writeAudit(
        req.auth!.orgId,
        req.auth!.name,
        'BATCH_PLAYBOOK_EXECUTED',
        `${playbookId} across ${targets.length} device(s) (${deviceGroup || 'selected'})`,
        'Success'
      );

      res.status(201).json({ targetCount: targets.length, queuedCount: queued.length, queued });
    }
  );

  app.post(
    '/api/devices/:id/commands',
    requireAuth,
    requireRoles('technician', 'org_admin'),
    (req, res) => {
      const { command } = req.body || {};
      const device = db
        .prepare('SELECT * FROM devices WHERE id = ? AND organization_id = ?')
        .get(req.params.id, req.auth!.orgId) as any;

      if (!device) {
        res.status(404).json({ error: 'Device not found' });
        return;
      }

      const validation = parseAndValidateCommand(String(command || ''), device.os_platform);
      if (validation.ok === false) {
        const reason = 'reason' in validation ? validation.reason : 'Blocked by security policy.';
        writeAudit(
          req.auth!.orgId,
          req.auth!.name,
          'REMOTE_COMMAND_BLOCKED',
          `${device.hostname}: ${String(command || '')}`,
          'Blocked',
          reason
        );
        res.status(400).json({ error: reason, blocked: true });
        return;
      }

      const cmdId = generateId('CMD');
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO device_commands (id, organization_id, device_id, issued_by_user_id, issued_by_name, command, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`
      ).run(cmdId, req.auth!.orgId, device.id, req.auth!.sub, req.auth!.name, String(command).trim(), now);

      writeAudit(
        req.auth!.orgId,
        req.auth!.name,
        'REMOTE_COMMAND_QUEUED',
        `${device.hostname}: ${String(command).trim()}`,
        'Success'
      );

      realtime.sendToDevice(req.auth!.orgId, device.id, 'device:command', {
        id: cmdId,
        command: String(command).trim(),
        issuedBy: req.auth!.name,
      });

      res.status(201).json({
        id: cmdId,
        deviceId: device.id,
        command: String(command).trim(),
        status: 'pending',
        createdAt: now,
      });
    }
  );

  app.get(
    '/api/devices/:id/commands',
    requireAuth,
    requireRoles('technician', 'org_admin'),
    (req, res) => {
      const rows = db
        .prepare(
          'SELECT * FROM device_commands WHERE device_id = ? AND organization_id = ? ORDER BY created_at DESC LIMIT 50'
        )
        .all(req.params.id, req.auth!.orgId) as any[];
      res.json(
        rows.map((r) => ({
          id: r.id,
          deviceId: r.device_id,
          command: r.command,
          issuedBy: r.issued_by_name,
          status: r.status,
          stdout: r.stdout,
          stderr: r.stderr,
          createdAt: r.created_at,
          completedAt: r.completed_at,
        }))
      );
    }
  );

  app.post('/api/devices/commands/:commandId/result', requireDevice, (req, res) => {
    const { status, stdout = '', stderr = '' } = req.body || {};
    const cmd = db
      .prepare('SELECT * FROM device_commands WHERE id = ? AND device_id = ?')
      .get(req.params.commandId, req.device!.id) as any;

    if (!cmd) {
      res.status(404).json({ error: 'Command not found' });
      return;
    }

    const finalStatus =
      status === 'completed' || status === 'failed' || status === 'blocked' ? status : 'completed';
    const now = new Date().toISOString();
    const cleanOut = scrubPII(String(stdout));
    const cleanErr = scrubPII(String(stderr));

    db.prepare(
      'UPDATE device_commands SET status = ?, stdout = ?, stderr = ?, completed_at = ? WHERE id = ?'
    ).run(finalStatus, cleanOut, cleanErr, now, cmd.id);

    writeAudit(
      req.device!.organization_id,
      cmd.issued_by_name,
      'REMOTE_COMMAND_EXECUTED',
      `${req.device!.hostname}: ${cmd.command}`,
      finalStatus === 'completed' ? 'Success' : finalStatus === 'blocked' ? 'Blocked' : 'Failure',
      cleanErr || undefined
    );

    realtime.broadcastToOrg(
      req.device!.organization_id,
      'device:command_result',
      {
        id: cmd.id,
        deviceId: req.device!.id,
        command: cmd.command,
        status: finalStatus,
        stdout: cleanOut,
        stderr: cleanErr,
        completedAt: now,
      },
      ['technician', 'org_admin']
    );

    res.json({ ok: true });
  });

  // --- Knowledge Base ---

  app.get('/api/solutions', requireAuth, (req, res) => {
    const rows = db
      .prepare('SELECT * FROM solutions WHERE organization_id = ? ORDER BY created_at DESC')
      .all(req.auth!.orgId) as any[];
    res.json(
      rows.map((r) => ({
        id: r.id,
        workspaceId: r.organization_id,
        sourceTicketId: r.source_ticket_id || undefined,
        problemDescription: r.problem_description,
        solutionDescription: r.solution_description,
        tags: JSON.parse(r.tags_json || '[]'),
        actions: JSON.parse(r.actions_json || '[]'),
        executableActions: JSON.parse(r.executable_actions_json || '[]'),
      }))
    );
  });

  app.post('/api/solutions', requireAuth, requireRoles('technician', 'org_admin'), async (req, res) => {
    const { problemDescription, solutionDescription, tags, actions, executableActions, sourceTicketId } =
      req.body || {};
    if (!problemDescription?.trim() || !solutionDescription?.trim()) {
      res.status(400).json({ error: 'problemDescription and solutionDescription are required.' });
      return;
    }

    const id = generateId('SOL');
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO solutions (
        id, organization_id, source_ticket_id, problem_description, solution_description,
        tags_json, actions_json, executable_actions_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      req.auth!.orgId,
      sourceTicketId || null,
      problemDescription.trim(),
      solutionDescription.trim(),
      JSON.stringify(Array.isArray(tags) ? tags : []),
      JSON.stringify(Array.isArray(actions) ? actions : []),
      JSON.stringify(Array.isArray(executableActions) ? executableActions : []),
      now
    );

    const solObj = {
      id,
      workspaceId: req.auth!.orgId,
      sourceTicketId,
      problemDescription: problemDescription.trim(),
      solutionDescription: solutionDescription.trim(),
      tags: Array.isArray(tags) ? tags : [],
      actions: Array.isArray(actions) ? actions : [],
      executableActions: Array.isArray(executableActions) ? executableActions : [],
    };
    await indexSolutionEmbedding(
      db,
      req.auth!.orgId,
      id,
      `${solObj.problemDescription} ${solObj.solutionDescription} ${solObj.tags.join(' ')}`,
      getOrgApiKey(req.auth!.orgId)
    );
    res.status(201).json(solObj);
  });

  app.post('/api/solutions/semantic-search', requireAuth, async (req, res) => {
    const { query, topK = 5 } = req.body || {};
    if (!query || !String(query).trim()) {
      res.json([]);
      return;
    }
    const results = await semanticSearchSolutions(
      db,
      req.auth!.orgId,
      String(query),
      getOrgApiKey(req.auth!.orgId),
      Math.min(20, Math.max(1, Number(topK) || 5))
    );
    res.json(results);
  });

  // --- Remediation Playbooks & Safe Computer-Use Planner ---

  app.get('/api/playbooks', requireAuth, (_req, res) => {
    res.json(BUILTIN_PLAYBOOKS);
  });

  app.post(
    '/api/devices/:id/playbooks/:playbookId/run',
    requireAuth,
    requireRoles('technician', 'org_admin'),
    (req, res) => {
      const device = db
        .prepare('SELECT * FROM devices WHERE id = ? AND organization_id = ?')
        .get(req.params.id, req.auth!.orgId) as any;
      if (!device) {
        res.status(404).json({ error: 'Device not found' });
        return;
      }

      const resolved = getPlaybookCommandsForPlatform(
        String(req.params.playbookId),
        device.os_platform
      );
      if (!resolved || resolved.commands.length === 0) {
        res.status(404).json({ error: 'Playbook not supported for this device platform.' });
        return;
      }

      const queued: any[] = [];
      const now = new Date().toISOString();
      for (const cmd of resolved.commands) {
        const validation = parseAndValidateCommand(cmd, device.os_platform);
        if (validation.ok === false) continue;
        const cmdId = generateId('CMD');
        db.prepare(
          `INSERT INTO device_commands (id, organization_id, device_id, issued_by_user_id, issued_by_name, command, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`
        ).run(cmdId, req.auth!.orgId, device.id, req.auth!.sub, req.auth!.name, cmd, now);
        realtime.sendToDevice(req.auth!.orgId, device.id, 'device:command', {
          id: cmdId,
          command: cmd,
          issuedBy: req.auth!.name,
        });
        queued.push({ id: cmdId, deviceId: device.id, command: cmd, status: 'pending', createdAt: now });
      }

      writeAudit(
        req.auth!.orgId,
        req.auth!.name,
        'PLAYBOOK_EXECUTED',
        `${resolved.playbook.name} on ${device.hostname} (${queued.length} commands)`,
        'Success'
      );

      res.status(201).json({ playbook: resolved.playbook.name, queued });
    }
  );

  app.post(
    '/api/ai/computer-use-step',
    requireAuth,
    requireRoles('technician', 'org_admin'),
    async (req, res) => {
      const {
        goal,
        platform = 'win32',
        screenshotBase64,
        previousScreenshotBase64,
        previousSteps = [],
        stepHistory = [],
        lastScreenDiffPct,
        lastLocalDiffPct,
        screenResolution,
        displayBounds,
        preflight,
        uiTree,
        ocrBlocks,
        openWindows,
        failedTargets,
        preferNativeInvoke,
        windowTitle,
        sessionId,
        ticketId,
      } = req.body || {};
      if (!goal?.trim()) {
        res.status(400).json({ error: 'goal is required.' });
        return;
      }
      const proposal = await proposeComputerUseStep(getOrgAiConfig(req.auth!.orgId), {
        goal: String(goal),
        platform: String(platform),
        screenshotBase64,
        previousScreenshotBase64,
        previousSteps: Array.isArray(previousSteps) ? previousSteps : [],
        stepHistory: Array.isArray(stepHistory) ? stepHistory : [],
        lastScreenDiffPct: typeof lastScreenDiffPct === 'number' ? lastScreenDiffPct : undefined,
        lastLocalDiffPct: typeof lastLocalDiffPct === 'number' ? lastLocalDiffPct : undefined,
        screenResolution:
          screenResolution &&
          typeof screenResolution.width === 'number' &&
          typeof screenResolution.height === 'number'
            ? { width: screenResolution.width, height: screenResolution.height }
            : undefined,
        displayBounds:
          displayBounds && typeof displayBounds.width === 'number' && typeof displayBounds.height === 'number'
            ? displayBounds
            : undefined,
        preflight: preflight && typeof preflight === 'object' ? preflight : undefined,
        uiTree: Array.isArray(uiTree) ? uiTree : undefined,
        ocrBlocks: Array.isArray(ocrBlocks) ? ocrBlocks : undefined,
        openWindows: Array.isArray(openWindows) ? openWindows : undefined,
        failedTargets: Array.isArray(failedTargets) ? failedTargets : undefined,
        preferNativeInvoke: Boolean(preferNativeInvoke),
        windowTitle: typeof windowTitle === 'string' ? windowTitle : undefined,
        savedRecipes: listComputerUseRecipes(db, req.auth!.orgId),
      });

      const stepId = generateId('CUSTEP');
      const now = new Date().toISOString();
      const stepIndex = (Array.isArray(stepHistory) ? stepHistory.length : 0) + 1;
      const coordsJson =
        typeof proposal.x === 'number' && typeof proposal.y === 'number'
          ? JSON.stringify({
              x: proposal.x,
              y: proposal.y,
              fromX: proposal.fromX,
              fromY: proposal.fromY,
            })
          : null;

      try {
        db.prepare(
          `INSERT INTO computer_use_steps (
            id, organization_id, session_id, ticket_id, actor_name, goal, step_index,
            action, target_label, coords_json, risk_level, confidence, decision,
            reasoning, provider_used, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?, ?, ?)`
        ).run(
          stepId,
          req.auth!.orgId,
          String(sessionId || generateId('CU')),
          ticketId ? String(ticketId) : null,
          req.auth!.name,
          scrubPII(String(goal).slice(0, 300)),
          stepIndex,
          proposal.action,
          proposal.targetLabel || null,
          coordsJson,
          proposal.riskLevel,
          proposal.confidence,
          proposal.reasoning,
          proposal.providerUsed,
          now
        );
      } catch {
        // Non-blocking audit persistence
      }

      if (proposal.blockedBySafety) {
        writeAudit(
          req.auth!.orgId,
          req.auth!.name,
          'COMPUTER_USE_BLOCKED',
          scrubPII(String(goal).slice(0, 120)),
          'Blocked',
          proposal.safetyReason
        );
      }

      res.json({ stepId, ...proposal });
    }
  );

  app.post(
    '/api/ai/computer-use-refine',
    requireAuth,
    requireRoles('technician', 'org_admin'),
    async (req, res) => {
      const { goal, targetLabel, cropBox, croppedScreenshotBase64, initialX, initialY } =
        req.body || {};
      if (
        !cropBox ||
        typeof cropBox.x !== 'number' ||
        typeof cropBox.y !== 'number' ||
        typeof cropBox.width !== 'number' ||
        typeof cropBox.height !== 'number'
      ) {
        res.status(400).json({ error: 'cropBox { x, y, width, height } is required.' });
        return;
      }
      const refined = await refineComputerUseTarget(getOrgAiConfig(req.auth!.orgId), {
        goal: String(goal || 'Refine UI click target'),
        targetLabel: String(targetLabel || 'target button'),
        cropBox,
        croppedScreenshotBase64:
          typeof croppedScreenshotBase64 === 'string' ? croppedScreenshotBase64 : undefined,
        initialX: typeof initialX === 'number' ? initialX : undefined,
        initialY: typeof initialY === 'number' ? initialY : undefined,
      });
      res.json(refined);
    }
  );

  app.post(
    '/api/ai/computer-use-verify',
    requireAuth,
    requireRoles('technician', 'org_admin'),
    async (req, res) => {
      const {
        goal,
        executedAction,
        targetLabel,
        expectedOutcome,
        typedText,
        beforeWindowTitle,
        afterWindowTitle,
        beforeUiTree,
        afterUiTree,
        afterOcrBlocks,
        expectedTextPresent,
        expectedTextAbsent,
        expectedWindowTitle,
        screenDiffPct,
        localDiffPct,
        beforeScreenshotBase64,
        afterScreenshotBase64,
      } = req.body || {};
      const result = await verifyComputerUseOutcome(getOrgAiConfig(req.auth!.orgId), {
        goal: String(goal || ''),
        executedAction: String(executedAction || 'click'),
        targetLabel: typeof targetLabel === 'string' ? targetLabel : undefined,
        expectedOutcome: typeof expectedOutcome === 'string' ? expectedOutcome : undefined,
        typedText: typeof typedText === 'string' ? typedText : undefined,
        beforeWindowTitle: typeof beforeWindowTitle === 'string' ? beforeWindowTitle : undefined,
        afterWindowTitle: typeof afterWindowTitle === 'string' ? afterWindowTitle : undefined,
        beforeUiTree: Array.isArray(beforeUiTree) ? beforeUiTree : undefined,
        afterUiTree: Array.isArray(afterUiTree) ? afterUiTree : undefined,
        afterOcrBlocks: Array.isArray(afterOcrBlocks) ? afterOcrBlocks : undefined,
        expectedTextPresent: typeof expectedTextPresent === 'string' ? expectedTextPresent : undefined,
        expectedTextAbsent: typeof expectedTextAbsent === 'string' ? expectedTextAbsent : undefined,
        expectedWindowTitle: typeof expectedWindowTitle === 'string' ? expectedWindowTitle : undefined,
        screenDiffPct: typeof screenDiffPct === 'number' ? screenDiffPct : undefined,
        localDiffPct: typeof localDiffPct === 'number' ? localDiffPct : undefined,
        beforeScreenshotBase64: typeof beforeScreenshotBase64 === 'string' ? beforeScreenshotBase64 : undefined,
        afterScreenshotBase64: typeof afterScreenshotBase64 === 'string' ? afterScreenshotBase64 : undefined,
      });
      res.json(result);
    }
  );

  app.get('/api/ai/computer-use-capabilities', requireAuth, (req, res) => {
    const manifest = getComputerUseCapabilitiesManifest();
    const cfg = getOrgAiConfig(req.auth!.orgId);
    const inputBin = path.join(
      process.cwd(),
      'sidecars/fixdesk-input/target/release',
      process.platform === 'win32' ? 'fixdesk-input.exe' : 'fixdesk-input'
    );
    res.json({
      ...manifest,
      activeProvider: cfg.provider,
      activeModel: cfg.model,
      rustInputBinaryReady: fs.existsSync(inputBin),
    });
  });

  app.post(
    '/api/ai/computer-use-benchmark',
    requireAuth,
    requireRoles('technician', 'org_admin'),
    async (_req, res) => {
      try {
        const report = await runComputerUseBenchmark();
        res.json(report);
      } catch (err: any) {
        res.status(500).json({ error: err?.message || 'Computer-Use benchmark failed' });
      }
    }
  );

  // Computer-Use 10.0: Closed-loop autonomous episode simulator & verifier endpoint
  app.post(
    '/api/ai/computer-use-episode',
    requireAuth,
    requireRoles('technician', 'org_admin'),
    async (req, res) => {
      const {
        goal,
        platform = 'win32',
        maxSteps = 6,
        allowMediumAutoApprove = false,
        preferNativeInvoke = false,
        stages = [],
      } = req.body || {};
      if (!goal || typeof goal !== 'string') {
        res.status(400).json({ error: 'goal is required' });
        return;
      }
      const normalizedStages =
        Array.isArray(stages) && stages.length > 0
          ? stages
          : [{ windowTitle: 'Desktop', openWindows: [], uiTree: [], ocrBlocks: [] }];
      let stageIdx = 0;
      const savedRows = db
        .prepare('SELECT id, name, goal_pattern, platform, steps_json FROM computer_use_recipes WHERE organization_id = ?')
        .all(req.auth!.orgId) as any[];
      const savedRecipes = savedRows.map((r) => {
        let steps: any[] = [];
        try {
          const parsed = JSON.parse(String(r.steps_json || '[]'));
          if (Array.isArray(parsed)) steps = parsed;
        } catch {
          steps = [];
        }
        return {
          id: r.id,
          name: r.name,
          goalPattern: r.goal_pattern,
          platform: r.platform,
          steps,
        };
      });
      try {
        const result = await runAutonomousComputerUseEpisode(
          getOrgAiConfig(req.auth!.orgId),
          {
            goal: goal.trim(),
            platform: String(platform),
            maxSteps: Math.max(1, Math.min(10, Number(maxSteps) || 6)),
            allowMediumAutoApprove: Boolean(allowMediumAutoApprove),
            preferNativeInvoke: Boolean(preferNativeInvoke),
            savedRecipes,
          },
          {
            observe: async () => {
              const cur = normalizedStages[Math.min(stageIdx, normalizedStages.length - 1)] || {};
              return {
                windowTitle: String(cur.windowTitle || ''),
                openWindows: Array.isArray(cur.openWindows) ? cur.openWindows : [],
                uiTree: Array.isArray(cur.uiTree) ? cur.uiTree : [],
                ocrBlocks: Array.isArray(cur.ocrBlocks) ? cur.ocrBlocks : [],
              };
            },
            execute: async () => {
              const cur = normalizedStages[Math.min(stageIdx, normalizedStages.length - 1)] || {};
              stageIdx = Math.min(stageIdx + 1, normalizedStages.length - 1);
              return {
                ok: true,
                screenDiffPct: typeof cur.screenDiffPct === 'number' ? cur.screenDiffPct : 12.0,
                localDiffPct: typeof cur.localDiffPct === 'number' ? cur.localDiffPct : 24.0,
              };
            },
          }
        );
        res.json(result);
      } catch (err: any) {
        res.status(500).json({ error: err?.message || 'Autonomous episode execution failed' });
      }
    }
  );

  // 4-Way AI Decision Engine & Intent Classifier (KB vs Rust Device Playbook vs Computer-Use vs IT Admin)
  app.post('/api/ai/classify-decision', requireAuth, async (req, res) => {
    const { title = '', message = '', channel = 'skype', hasOnlineDevice, devicePlatform, previousAttempts } =
      req.body || {};
    if (!String(title).trim() && !String(message).trim()) {
      res.status(400).json({ error: 'message or title is required.' });
      return;
    }
    const cfg = getOrgAiConfig(req.auth!.orgId);
    const result = await classifySupportDecision(db, req.auth!.orgId, {
      title: String(title),
      message: String(message),
      channel,
      hasOnlineDevice: Boolean(hasOnlineDevice),
      devicePlatform: typeof devicePlatform === 'string' ? devicePlatform : undefined,
      previousAttempts: typeof previousAttempts === 'number' ? previousAttempts : 0,
      classifierUrl: cfg.provider === 'colab_gpu' ? cfg.baseUrl : null,
      classifierToken: cfg.provider === 'colab_gpu' ? cfg.apiKey : null,
    });
    res.json(result);
  });

  app.post('/api/ai/decision-benchmark', requireAuth, requireRoles('technician', 'org_admin'), async (req, res) => {
    const report = await runDecisionClassifierBenchmark(db, req.auth!.orgId);
    res.json(report);
  });

  app.get('/api/ai/decision-export-dataset', requireAuth, requireRoles('technician', 'org_admin'), (req, res) => {
    const jsonl = exportDecisionClassifierDataset(db, req.auth!.orgId);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="fixdesk-decision-dataset.jsonl"');
    res.send(jsonl);
  });

  // Computer-Use 5.0: Export verified trajectories as JSONL for Google Colab QLoRA fine-tuning
  app.get(
    '/api/ai/computer-use-export-dataset',
    requireAuth,
    requireRoles('technician', 'org_admin'),
    (req, res) => {
      const rows = db
        .prepare(
          `SELECT goal, action, target_label, coords_json, risk_level, confidence, decision, screen_diff_pct, reasoning, created_at
           FROM computer_use_steps
           WHERE organization_id = ? AND decision IN ('approved', 'auto_approved')
           ORDER BY created_at DESC LIMIT 500`
        )
        .all(req.auth!.orgId) as any[];
      const lines = rows.map((r) =>
        JSON.stringify({
          messages: [
            { role: 'system', content: 'You are FixDesk AI Computer-Use 5.0 enterprise IT operator.' },
            { role: 'user', content: `GOAL: ${r.goal}` },
            {
              role: 'assistant',
              content: JSON.stringify({
                action: r.action,
                targetLabel: r.target_label,
                coords: r.coords_json ? JSON.parse(r.coords_json) : null,
                reasoning: r.reasoning,
              }),
            },
          ],
          meta: { decision: r.decision, screenDiffPct: r.screen_diff_pct, createdAt: r.created_at },
        })
      );
      res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="fixdesk-cu-dataset.jsonl"');
      res.send(lines.join('\n') + (lines.length ? '\n' : ''));
    }
  );

  // --- Direct Rust Desktop App, Endpoint Agent & Colab Notebook Download Center ---

  const resolveDownloadArtifacts = () => {
    const cwd = process.cwd();
    const tauriNsisDir = path.join(cwd, 'src-tauri/target/release/bundle/nsis');
    const tauriMsiDir = path.join(cwd, 'src-tauri/target/release/bundle/msi');
    const findFirstFile = (dir: string, ext: string): string | null => {
      if (!fs.existsSync(dir)) return null;
      const hit = fs.readdirSync(dir).find((f) => f.toLowerCase().endsWith(ext));
      return hit ? path.join(dir, hit) : null;
    };
    const tauriInstaller =
      findFirstFile(tauriNsisDir, '.exe') ||
      findFirstFile(tauriMsiDir, '.msi') ||
      (fs.existsSync(path.join(cwd, 'src-tauri/target/release/fixdesk-desktop.exe'))
        ? path.join(cwd, 'src-tauri/target/release/fixdesk-desktop.exe')
        : fs.existsSync(path.join(cwd, 'sidecars/fixdesk-desktop/target/release/fixdesk-desktop.exe'))
        ? path.join(cwd, 'sidecars/fixdesk-desktop/target/release/fixdesk-desktop.exe')
        : null);

    const catalog = [
      {
        id: 'fixdesk-desktop-tauri',
        name: 'FixDesk Desktop App (Native Rust / Tauri v2)',
        platform: 'Windows x64 (~10 MB)',
        category: 'desktop',
        filename: tauriInstaller ? path.basename(tauriInstaller) : 'FixDesk-Desktop-Setup.exe',
        filePath: tauriInstaller,
        description: 'Native Rust + WebView2 desktop app (no Electron/Chromium bloat) with built-in UIA & OCR.',
      },
      {
        id: 'fixdesk-agent-win64',
        name: 'FixDesk Rust Endpoint Agent',
        platform: 'Windows x64 (.exe)',
        category: 'agent',
        filename: 'fixdesk-agent.exe',
        filePath: path.join(cwd, 'sidecars/fixdesk-agent/target/release/fixdesk-agent.exe'),
        description: 'Lightweight Rust background service (heartbeat, patch management, live PTY, allowlisted playbooks).',
      },
      {
        id: 'fixdesk-input-win64',
        name: 'FixDesk Rust Computer-Use Sidecar',
        platform: 'Windows x64 (.exe)',
        category: 'agent',
        filename: 'fixdesk-input.exe',
        filePath: path.join(cwd, 'sidecars/fixdesk-input/target/release/fixdesk-input.exe'),
        description: 'Native Rust OS input driver with Windows UIA tree, WinRT OCR, window switcher, and atomic batches.',
      },
      {
        id: 'install-windows-ps1',
        name: 'Windows Zero-Touch Fleet Installer',
        platform: 'Windows (PowerShell)',
        category: 'installer',
        filename: 'install-windows.ps1',
        filePath: path.join(cwd, 'deploy/install-windows.ps1'),
        description: 'Silent Intune / GPO enrollment script registering FixDesk Agent as a Windows Service.',
      },
      {
        id: 'install-macos-sh',
        name: 'macOS Fleet Installer Script',
        platform: 'macOS (.sh / Jamf)',
        category: 'installer',
        filename: 'install-macos.sh',
        filePath: path.join(cwd, 'deploy/install-macos.sh'),
        description: 'LaunchDaemon installer for macOS endpoints via Jamf, Kandji, or terminal.',
      },
      {
        id: 'colab-gpu-notebook',
        name: 'Google Colab GPU Vision Server (UI-TARS / Qwen2.5-VL)',
        platform: 'Google Colab (.ipynb)',
        category: 'ai',
        filename: 'FixDesk_Colab_GPU_ComputerUse_Server.ipynb',
        filePath: path.join(cwd, 'notebooks/FixDesk_Colab_GPU_ComputerUse_Server.ipynb'),
        description: '1-click Colab GPU notebook hosting 4-bit UI-TARS-1.5-7B / Qwen2.5-VL over a free Cloudflare Tunnel.',
      },
    ];

    return catalog.map((item) => {
      const exists = Boolean(item.filePath && fs.existsSync(item.filePath));
      const sizeBytes = exists && item.filePath ? fs.statSync(item.filePath).size : 0;
      return {
        ...item,
        available: exists,
        sizeBytes,
        downloadUrl: `/api/downloads/${encodeURIComponent(item.id)}`,
      };
    });
  };

  app.get('/api/downloads/manifest', (_req, res) => {
    const items = resolveDownloadArtifacts().map(({ filePath: _fp, ...pub }) => pub);
    res.json({ version: '0.3.0', runtime: 'rust-tauri-v2', items });
  });

  app.get('/api/downloads/:id', (req, res) => {
    const item = resolveDownloadArtifacts().find((a) => a.id === req.params.id);
    if (!item || !item.available || !item.filePath) {
      res.status(404).json({
        error: item
          ? `${item.name} has not been compiled on this server yet. Run "npm run tauri:build" to produce the native Rust desktop installer.`
          : 'Download artifact not found.',
      });
      return;
    }
    res.download(item.filePath, item.filename);
  });

  app.post(
    '/api/ai/computer-use-record',
    requireAuth,
    requireRoles('technician', 'org_admin'),
    (req, res) => {
      const { stepId, decision, screenDiffPct, x, y } = req.body || {};
      const validDecisions = ['approved', 'auto_approved', 'rejected', 'aborted'];
      const cleanDecision = validDecisions.includes(decision) ? decision : 'approved';
      const diffVal =
        typeof screenDiffPct === 'number' && Number.isFinite(screenDiffPct)
          ? Number(Math.max(0, Math.min(100, screenDiffPct)).toFixed(2))
          : null;

      if (stepId) {
        const existing = db
          .prepare('SELECT * FROM computer_use_steps WHERE id = ? AND organization_id = ?')
          .get(String(stepId), req.auth!.orgId) as any;
        if (existing) {
          const nextCoords =
            typeof x === 'number' && typeof y === 'number'
              ? JSON.stringify({ x, y })
              : existing.coords_json;
          db.prepare(
            `UPDATE computer_use_steps
             SET decision = ?, screen_diff_pct = COALESCE(?, screen_diff_pct), coords_json = ?
             WHERE id = ? AND organization_id = ?`
          ).run(cleanDecision, diffVal, nextCoords, existing.id, req.auth!.orgId);

          writeAudit(
            req.auth!.orgId,
            req.auth!.name,
            `COMPUTER_USE_${cleanDecision.toUpperCase()}`,
            `${existing.action}${existing.target_label ? ` (${existing.target_label})` : ''}`,
            cleanDecision === 'rejected' || cleanDecision === 'aborted' ? 'Blocked' : 'Success',
            diffVal !== null ? `Screen visual change: ${diffVal}%` : existing.reasoning || undefined
          );
        }
      }
      res.json({ ok: true });
    }
  );

  app.get(
    '/api/computer-use/history',
    requireAuth,
    requireRoles('technician', 'org_admin'),
    (req, res) => {
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 40));
      const rows = db
        .prepare(
          'SELECT * FROM computer_use_steps WHERE organization_id = ? ORDER BY created_at DESC LIMIT ?'
        )
        .all(req.auth!.orgId, limit) as any[];
      res.json(
        rows.map((r) => ({
          id: r.id,
          sessionId: r.session_id,
          ticketId: r.ticket_id || undefined,
          actorName: r.actor_name,
          goal: r.goal,
          stepIndex: r.step_index,
          action: r.action,
          targetLabel: r.target_label || undefined,
          coords: r.coords_json ? JSON.parse(r.coords_json) : undefined,
          riskLevel: r.risk_level,
          confidence: r.confidence,
          decision: r.decision,
          screenDiffPct: r.screen_diff_pct,
          reasoning: r.reasoning || undefined,
          providerUsed: r.provider_used || undefined,
          createdAt: r.created_at,
        }))
      );
    }
  );

  // --- Enterprise OIDC SSO & SCIM 2.0 Provisioning ---

  app.get('/api/org/sso', requireAuth, requireRoles('org_admin'), (req, res) => {
    res.json(getOidcConfig(db, req.auth!.orgId));
  });

  app.put('/api/org/sso', requireAuth, requireRoles('org_admin'), (req, res) => {
    const {
      issuerUrl,
      clientId,
      clientSecret,
      authorizationEndpoint,
      tokenEndpoint,
      userinfoEndpoint,
      allowedDomains,
      defaultRole,
      enabled,
    } = req.body || {};
    if (!issuerUrl?.trim() || !clientId?.trim()) {
      res.status(400).json({ error: 'issuerUrl and clientId are required.' });
      return;
    }
    const saved = upsertOidcConfig(db, req.auth!.orgId, {
      issuerUrl,
      clientId,
      clientSecret,
      authorizationEndpoint,
      tokenEndpoint,
      userinfoEndpoint,
      allowedDomains,
      defaultRole,
      enabled,
    });
    writeAudit(req.auth!.orgId, req.auth!.name, 'SSO_CONFIG_UPDATED', issuerUrl, 'Success');
    res.json(saved);
  });

  app.post('/api/org/sso/discover', requireAuth, requireRoles('org_admin'), async (req, res) => {
    try {
      const meta = await discoverOidcMetadata(String(req.body?.issuerUrl || ''));
      res.json({ ok: true, metadata: meta });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'Discovery failed' });
    }
  });

  app.get('/api/auth/sso/:orgSlug/login', async (req, res) => {
    try {
      const org = db
        .prepare('SELECT id FROM organizations WHERE slug = ? OR id = ?')
        .get(req.params.orgSlug, req.params.orgSlug) as { id: string } | undefined;
      if (!org) {
        res.status(404).json({ error: 'Organization not found' });
        return;
      }
      const redirectUri = `${req.protocol}://${req.get('host')}/api/auth/sso/callback`;
      const { authorizeUrl } = await buildOidcAuthorizeUrl(db, org.id, redirectUri);
      if (req.query.mode === 'json') {
        res.json({ authorizeUrl });
        return;
      }
      res.redirect(authorizeUrl);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'SSO login failed' });
    }
  });

  app.get('/api/auth/sso/callback', async (req, res) => {
    try {
      const code = String(req.query.code || '');
      const state = String(req.query.state || '');
      const session = await handleOidcCallback(db, code, state);
      res.json(session);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'SSO callback failed' });
    }
  });

  app.post('/api/org/scim-token/rotate', requireAuth, requireRoles('org_admin'), (req, res) => {
    const scimToken = rotateScimToken(db, req.auth!.orgId);
    writeAudit(req.auth!.orgId, req.auth!.name, 'SCIM_TOKEN_ROTATED', 'SCIM 2.0', 'Success');
    res.json({ scimToken });
  });

  const requireScim = (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    const orgId = verifyScimToken(db, token);
    if (!orgId) {
      res.status(401).json({
        schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'],
        detail: 'Invalid SCIM bearer token',
        status: '401',
      });
      return;
    }
    (req as any).scimOrgId = orgId;
    next();
  };

  app.get('/scim/v2/Users', requireScim, (req, res) => {
    const orgId = (req as any).scimOrgId as string;
    const users = db
      .prepare('SELECT id, email, name, role, created_at FROM users WHERE organization_id = ?')
      .all(orgId) as any[];
    res.json({
      schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'],
      totalResults: users.length,
      Resources: users.map((u) => ({
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
        id: u.id,
        userName: u.email,
        displayName: u.name,
        active: true,
        emails: [{ value: u.email, primary: true }],
      })),
    });
  });

  app.post('/scim/v2/Users', requireScim, (req, res) => {
    const orgId = (req as any).scimOrgId as string;
    const email = String(
      req.body?.userName || req.body?.emails?.[0]?.value || ''
    )
      .trim()
      .toLowerCase();
    const displayName = String(
      req.body?.displayName ||
        `${req.body?.name?.givenName || ''} ${req.body?.name?.familyName || ''}`.trim() ||
        email.split('@')[0]
    );
    if (!email || !email.includes('@')) {
      res.status(400).json({ detail: 'Valid userName email is required.' });
      return;
    }

    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email) as any;
    if (existing) {
      res.status(409).json({ detail: 'User already exists.' });
      return;
    }

    const id = generateId('USR');
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO users (id, organization_id, email, name, avatar, role, password_hash, created_at)
       VALUES (?, ?, ?, ?, ?, 'end_user', 'scim-provisioned', ?)`
    ).run(id, orgId, email, displayName, makeAvatar(displayName), now);

    writeAudit(orgId, 'SCIM 2.0', 'SCIM_USER_PROVISIONED', email, 'Success');

    res.status(201).json({
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
      id,
      userName: email,
      displayName,
      active: true,
      emails: [{ value: email, primary: true }],
    });
  });

  app.delete('/scim/v2/Users/:id', requireScim, (req, res) => {
    const orgId = (req as any).scimOrgId as string;
    const user = db
      .prepare('SELECT email FROM users WHERE id = ? AND organization_id = ?')
      .get(req.params.id, orgId) as { email: string } | undefined;
    if (!user) {
      res.status(404).json({ detail: 'User not found' });
      return;
    }
    db.prepare('DELETE FROM users WHERE id = ? AND organization_id = ?').run(req.params.id, orgId);
    writeAudit(orgId, 'SCIM 2.0', 'SCIM_USER_DEPROVISIONED', user.email, 'Success');
    res.status(204).send();
  });

  // --- Enterprise Outbound Integrations (Slack, Teams, Jira, ServiceNow, Webhook) ---

  app.get('/api/org/integrations', requireAuth, requireRoles('org_admin', 'technician'), (req, res) => {
    res.json(listOrgIntegrations(db, req.auth!.orgId));
  });

  app.post('/api/org/integrations', requireAuth, requireRoles('org_admin'), (req, res) => {
    const { type, name, endpointUrl, secret, config } = req.body || {};
    const validTypes: IntegrationType[] = ['slack', 'teams', 'clickup', 'jira', 'servicenow', 'webhook'];
    if (!validTypes.includes(type) || !name?.trim() || !endpointUrl?.trim()) {
      res.status(400).json({ error: 'Valid type, name, and endpointUrl are required.' });
      return;
    }
    const created = createOrgIntegration(db, req.auth!.orgId, {
      type,
      name,
      endpointUrl,
      secret,
      config,
    });
    writeAudit(req.auth!.orgId, req.auth!.name, 'INTEGRATION_ADDED', `${type}: ${name}`, 'Success');
    res.status(201).json(created);
  });

  app.delete('/api/org/integrations/:id', requireAuth, requireRoles('org_admin'), (req, res) => {
    deleteOrgIntegration(db, req.auth!.orgId, String(req.params.id));
    res.json({ ok: true });
  });

  // --- Automation Rules ---

  app.get('/api/automation-rules', requireAuth, requireRoles('technician', 'org_admin'), (req, res) => {
    const rows = db
      .prepare('SELECT * FROM automation_rules WHERE organization_id = ? ORDER BY created_at DESC')
      .all(req.auth!.orgId) as any[];
    res.json(
      rows.map((r) => ({
        id: r.id,
        workspaceId: r.organization_id,
        name: r.name,
        description: r.description,
        isEnabled: Boolean(r.is_enabled),
        trigger: r.trigger_type,
        conditions: JSON.parse(r.conditions_json || '[]'),
        actions: JSON.parse(r.actions_json || '[]'),
        executionCount: r.execution_count,
        lastExecutedAt: r.last_executed_at || undefined,
      }))
    );
  });

  app.post('/api/automation-rules', requireAuth, requireRoles('org_admin'), (req, res) => {
    const { name, description, trigger, conditions, actions, isEnabled = true } = req.body || {};
    if (!name?.trim() || !trigger) {
      res.status(400).json({ error: 'name and trigger are required.' });
      return;
    }
    const id = generateId('RULE');
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO automation_rules (
        id, organization_id, name, description, is_enabled, trigger_type,
        conditions_json, actions_json, execution_count, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
    ).run(
      id,
      req.auth!.orgId,
      name.trim(),
      description || '',
      isEnabled ? 1 : 0,
      trigger,
      JSON.stringify(Array.isArray(conditions) ? conditions : []),
      JSON.stringify(Array.isArray(actions) ? actions : []),
      now
    );

    res.status(201).json({
      id,
      workspaceId: req.auth!.orgId,
      name: name.trim(),
      description: description || '',
      isEnabled: Boolean(isEnabled),
      trigger,
      conditions: Array.isArray(conditions) ? conditions : [],
      actions: Array.isArray(actions) ? actions : [],
      executionCount: 0,
    });
  });

  app.patch('/api/automation-rules/:id', requireAuth, requireRoles('org_admin'), (req, res) => {
    const existing = db
      .prepare('SELECT * FROM automation_rules WHERE id = ? AND organization_id = ?')
      .get(req.params.id, req.auth!.orgId) as any;
    if (!existing) {
      res.status(404).json({ error: 'Rule not found' });
      return;
    }
    const { name, description, isEnabled, trigger, conditions, actions } = req.body || {};
    db.prepare(
      `UPDATE automation_rules
       SET name = ?, description = ?, is_enabled = ?, trigger_type = ?, conditions_json = ?, actions_json = ?
       WHERE id = ? AND organization_id = ?`
    ).run(
      name ?? existing.name,
      description ?? existing.description,
      isEnabled !== undefined ? (isEnabled ? 1 : 0) : existing.is_enabled,
      trigger ?? existing.trigger_type,
      conditions !== undefined ? JSON.stringify(conditions) : existing.conditions_json,
      actions !== undefined ? JSON.stringify(actions) : existing.actions_json,
      existing.id,
      req.auth!.orgId
    );
    res.json({ ok: true });
  });

  app.delete('/api/automation-rules/:id', requireAuth, requireRoles('org_admin'), (req, res) => {
    db.prepare('DELETE FROM automation_rules WHERE id = ? AND organization_id = ?').run(
      req.params.id,
      req.auth!.orgId
    );
    res.json({ ok: true });
  });

  // --- Audit Logs ---

  app.get('/api/audit-logs', requireAuth, requireRoles('technician', 'org_admin'), (req, res) => {
    const rows = db
      .prepare('SELECT * FROM audit_logs WHERE organization_id = ? ORDER BY created_at DESC LIMIT 200')
      .all(req.auth!.orgId) as any[];
    res.json(
      rows.map((r) => ({
        id: r.id,
        timestamp: r.created_at,
        user: r.actor_name,
        command: `${r.action}: ${r.target}`,
        outcome: r.outcome,
        reason: r.reason || undefined,
      }))
    );
  });

  app.get('/api/audit-logs/export', requireAuth, requireRoles('technician', 'org_admin'), (req, res) => {
    const format = req.query.format === 'csv' ? 'csv' : 'json';
    const rows = db
      .prepare('SELECT * FROM audit_logs WHERE organization_id = ? ORDER BY created_at DESC LIMIT 1000')
      .all(req.auth!.orgId) as any[];

    if (format === 'csv') {
      const header = 'Timestamp,Operator,Action,Target,Outcome,Reason\n';
      const body = rows
        .map(
          (r) =>
            `"${r.created_at}","${String(r.actor_name).replace(/"/g, '""')}","${r.action}","${String(
              r.target
            ).replace(/"/g, '""')}","${r.outcome}","${String(r.reason || '').replace(/"/g, '""')}"`
        )
        .join('\n');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="fixdesk-audit-logs.csv"');
      res.send(header + body);
      return;
    }

    res.json({ exportedAt: new Date().toISOString(), organizationId: req.auth!.orgId, auditLogs: rows });
  });

  // --- Remote ICE/TURN Config (Cloudflare Calls free 1TB TURN + Coturn fallback) ---

  app.get('/api/remote/ice-servers', requireAuth, async (_req, res) => {
    const iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }> = [
      { urls: process.env.STUN_URL || 'stun:stun.l.google.com:19302' },
    ];

    const cfTokenId = (process.env.CLOUDFLARE_TURN_TOKEN_ID || '').trim();
    const cfApiToken = (process.env.CLOUDFLARE_TURN_API_TOKEN || '').trim();
    if (cfTokenId && cfApiToken) {
      try {
        const cfRes = await fetch(
          `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(cfTokenId)}/credentials/generate`,
          {
            method: 'POST',
            signal: AbortSignal.timeout(5000),
            headers: {
              Authorization: `Bearer ${cfApiToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ ttl: 86400 }),
          }
        );
        if (cfRes.ok) {
          const cfData = (await cfRes.json()) as any;
          if (cfData?.iceServers) {
            if (Array.isArray(cfData.iceServers)) {
              iceServers.push(...cfData.iceServers);
            } else {
              iceServers.push(cfData.iceServers);
            }
          }
        }
      } catch {
        // Fall through to static TURN_URL if Cloudflare Calls API unreachable
      }
    }

    if (process.env.TURN_URL) {
      iceServers.push({
        urls: process.env.TURN_URL,
        username: process.env.TURN_USERNAME || undefined,
        credential: process.env.TURN_CREDENTIAL || undefined,
      });
    }
    res.json({ iceServers });
  });

  // --- Automated Commercial Billing Webhooks (Paystack / Stripe / LemonSqueezy) ---

  app.post('/api/billing/webhooks/paystack', async (req, res) => {
    const secret = (process.env.PAYSTACK_SECRET_KEY || '').trim();
    if (!secret) {
      res.status(503).json({ error: 'PAYSTACK_SECRET_KEY is not configured.' });
      return;
    }
    const rawBody = req.rawBody ?? JSON.stringify(req.body || {});
    const sig = String(req.headers['x-paystack-signature'] || '');
    if (!verifyPaystackSignature(rawBody, sig, secret)) {
      res.status(401).json({ error: 'Invalid Paystack webhook signature.' });
      return;
    }

    const evt = req.body || {};
    if (evt.event !== 'charge.success') {
      res.json({ ok: true, ignored: true });
      return;
    }
    const d = evt.data || {};
    const email = String(d.customer?.email || '').trim();
    if (!email) {
      res.status(400).json({ error: 'Missing customer email in Paystack payload.' });
      return;
    }

    const result = await fulfillPaidOrder(db, {
      provider: 'paystack',
      externalRef: String(d.reference || d.id || generateId('PS')),
      customerEmail: email,
      customerName:
        [d.customer?.first_name, d.customer?.last_name].filter(Boolean).join(' ') ||
        d.metadata?.organizationName ||
        email.split('@')[0],
      organizationId: d.metadata?.organizationId || null,
      planHint: d.metadata?.planId || d.plan?.name || null,
      amountMinor: Number(d.amount || 0),
      currency: String(d.currency || 'NGN'),
    });

    res.status(result.duplicate ? 200 : 201).json({
      ok: true,
      duplicate: result.duplicate,
      orderId: result.order.id,
      planId: result.order.planId,
      licenseKey: result.order.licenseKey,
      autoActivated: result.order.autoActivated,
      emailDelivered: result.order.emailDelivered,
    });
  });

  app.post('/api/billing/webhooks/stripe', async (req, res) => {
    const secret = (process.env.STRIPE_WEBHOOK_SECRET || '').trim();
    if (!secret) {
      res.status(503).json({ error: 'STRIPE_WEBHOOK_SECRET is not configured.' });
      return;
    }
    const rawBody = req.rawBody ?? JSON.stringify(req.body || {});
    const sig = String(req.headers['stripe-signature'] || '');
    if (!verifyStripeSignature(rawBody, sig, secret)) {
      res.status(401).json({ error: 'Invalid Stripe webhook signature.' });
      return;
    }

    const evt = req.body || {};
    if (evt.type !== 'checkout.session.completed' && evt.type !== 'invoice.paid') {
      res.json({ ok: true, ignored: true });
      return;
    }
    const obj = evt.data?.object || {};
    const email = String(obj.customer_details?.email || obj.customer_email || '').trim();
    if (!email) {
      res.status(400).json({ error: 'Missing customer email in Stripe event.' });
      return;
    }

    const result = await fulfillPaidOrder(db, {
      provider: 'stripe',
      externalRef: String(obj.id || evt.id || generateId('STR')),
      customerEmail: email,
      customerName: obj.customer_details?.name || obj.metadata?.organizationName || email.split('@')[0],
      organizationId: obj.metadata?.organizationId || null,
      planHint: obj.metadata?.planId || null,
      amountMinor: Number(obj.amount_total || obj.amount_paid || 0),
      currency: String(obj.currency || 'USD').toUpperCase(),
    });

    res.status(result.duplicate ? 200 : 201).json({
      ok: true,
      duplicate: result.duplicate,
      orderId: result.order.id,
      planId: result.order.planId,
      licenseKey: result.order.licenseKey,
      autoActivated: result.order.autoActivated,
      emailDelivered: result.order.emailDelivered,
    });
  });

  app.post('/api/billing/webhooks/lemonsqueezy', async (req, res) => {
    const secret = (process.env.LEMONSQUEEZY_WEBHOOK_SECRET || '').trim();
    if (!secret) {
      res.status(503).json({ error: 'LEMONSQUEEZY_WEBHOOK_SECRET is not configured.' });
      return;
    }
    const rawBody = req.rawBody ?? JSON.stringify(req.body || {});
    const sig = String(req.headers['x-signature'] || '');
    if (!verifyLemonSqueezySignature(rawBody, sig, secret)) {
      res.status(401).json({ error: 'Invalid LemonSqueezy webhook signature.' });
      return;
    }

    const evt = req.body || {};
    const eventName = String(evt.meta?.event_name || '');
    if (eventName !== 'order_created' && eventName !== 'subscription_payment_success') {
      res.json({ ok: true, ignored: true });
      return;
    }
    const attrs = evt.data?.attributes || {};
    const custom = evt.meta?.custom_data || {};
    const email = String(attrs.user_email || custom.email || '').trim();
    if (!email) {
      res.status(400).json({ error: 'Missing user_email in LemonSqueezy payload.' });
      return;
    }

    const result = await fulfillPaidOrder(db, {
      provider: 'lemonsqueezy',
      externalRef: String(evt.data?.id || attrs.order_number || generateId('LS')),
      customerEmail: email,
      customerName: attrs.user_name || custom.organizationName || email.split('@')[0],
      organizationId: custom.organizationId || null,
      planHint: custom.planId || attrs.first_order_item?.variant_name || attrs.first_order_item?.product_name || null,
      amountMinor: Number(attrs.total || 0),
      currency: String(attrs.currency || 'USD').toUpperCase(),
    });

    res.status(result.duplicate ? 200 : 201).json({
      ok: true,
      duplicate: result.duplicate,
      orderId: result.order.id,
      planId: result.order.planId,
      licenseKey: result.order.licenseKey,
      autoActivated: result.order.autoActivated,
      emailDelivered: result.order.emailDelivered,
    });
  });

  app.get('/api/billing/orders', requireAuth, requireRoles('org_admin'), (req, res) => {
    const rows = db
      .prepare('SELECT * FROM billing_orders WHERE organization_id = ? ORDER BY created_at DESC LIMIT 50')
      .all(req.auth!.orgId) as any[];
    res.json(
      rows.map((r) => ({
        id: r.id,
        provider: r.provider,
        externalRef: r.external_ref,
        customerEmail: r.customer_email,
        customerName: r.customer_name,
        planId: r.plan_id,
        amountMinor: r.amount_minor,
        currency: r.currency,
        emailDelivered: Boolean(r.email_delivered),
        autoActivated: Boolean(r.auto_activated),
        createdAt: r.created_at,
      }))
    );
  });

  // --- Encrypted SQLite Backups ---

  const backupDir =
    process.env.FIXDESK_BACKUP_DIR || path.join(path.dirname(dbPath === ':memory:' ? process.cwd() : dbPath), 'backups');

  app.post('/api/admin/backups/create', requireAuth, requireRoles('org_admin'), (req, res) => {
    try {
      const meta = createEncryptedSqliteBackup(db, backupDir);
      writeAudit(
        req.auth!.orgId,
        req.auth!.name,
        'ENCRYPTED_BACKUP_CREATED',
        meta.filename,
        'Success',
        `${meta.sizeBytes} bytes (AES-256-GCM)`
      );
      res.status(201).json(meta);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Backup failed' });
    }
  });

  app.get('/api/admin/backups', requireAuth, requireRoles('org_admin'), (_req, res) => {
    res.json(listEncryptedBackups(backupDir));
  });

  // --- Items 12, 13, 16, 18: AI Workflows, Goal Decomposition, ROI & SOP Ingestion ---

  app.post(
    '/api/ai/computer-use-decompose',
    requireAuth,
    requireRoles('technician', 'org_admin'),
    async (req, res) => {
      const { goal, platform = 'win32' } = req.body || {};
      if (!goal?.trim()) {
        res.status(400).json({ error: 'goal is required.' });
        return;
      }
      const result = await decomposeComputerUseGoal(getOrgAiConfig(req.auth!.orgId), {
        goal: String(goal),
        platform: String(platform),
      });
      res.json(result);
    }
  );

  app.get('/api/computer-use/recipes', requireAuth, requireRoles('technician', 'org_admin'), (req, res) => {
    res.json(listComputerUseRecipes(db, req.auth!.orgId));
  });

  app.post('/api/computer-use/recipes', requireAuth, requireRoles('technician', 'org_admin'), (req, res) => {
    const { name, goalPattern, platform, steps } = req.body || {};
    if (!name?.trim() || !goalPattern?.trim()) {
      res.status(400).json({ error: 'name and goalPattern are required.' });
      return;
    }
    const created = createComputerUseRecipe(db, req.auth!.orgId, {
      name,
      goalPattern,
      platform,
      steps: Array.isArray(steps) ? steps : [],
      createdBy: req.auth!.name,
    });
    writeAudit(req.auth!.orgId, req.auth!.name, 'COMPUTER_USE_RECIPE_CREATED', created.name, 'Success');
    res.status(201).json(created);
  });

  app.delete('/api/computer-use/recipes/:id', requireAuth, requireRoles('technician', 'org_admin'), (req, res) => {
    db.prepare('DELETE FROM computer_use_recipes WHERE id = ? AND organization_id = ?').run(
      req.params.id,
      req.auth!.orgId
    );
    res.json({ ok: true });
  });

  // Computer-Use 6.5: Parameterized Recipe Dry-Run Preview ({{host}}, {{email}}, {{value}} + per-step risk audit)
  app.post(
    '/api/computer-use/recipes/:id/preview',
    requireAuth,
    requireRoles('technician', 'org_admin'),
    (req, res) => {
      const recipes = listComputerUseRecipes(db, req.auth!.orgId);
      const recipe = recipes.find((r) => r.id === req.params.id);
      if (!recipe) {
        res.status(404).json({ error: 'Recipe not found.' });
        return;
      }
      const sampleGoal = String(req.body?.goal || recipe.goalPattern);
      const params = extractGoalParameters(sampleGoal);
      const previewSteps = recipe.steps.map((step, idx) => {
        const resolvedText = applyRecipeTemplate(step.text, params);
        const resolvedLabel = applyRecipeTemplate(step.label, params);
        const assessed = assessComputerUseRisk({
          action: (step.type as any) || 'click',
          x: step.x,
          y: step.y,
          text: resolvedText,
          key: step.key,
          targetLabel: resolvedLabel || `Step ${idx + 1}`,
          confidence: 0.96,
          reasoning: `Dry-run preview step ${idx + 1} of recipe "${recipe.name}".`,
          providerUsed: `org-recipe:${recipe.id}`,
        });
        return {
          stepIndex: idx + 1,
          action: assessed.action,
          label: assessed.targetLabel,
          text: assessed.text,
          x: assessed.x,
          y: assessed.y,
          riskLevel: assessed.riskLevel,
          blockedBySafety: Boolean(assessed.blockedBySafety),
          safetyReason: assessed.safetyReason,
        };
      });
      res.json({
        recipeId: recipe.id,
        name: recipe.name,
        extractedParameters: params,
        hasHighRiskOrBlocked: previewSteps.some((s) => s.riskLevel === 'high' || s.blockedBySafety),
        steps: previewSteps,
      });
    }
  );

  // Computer-Use 6.5: Headless Multi-Step Device Computer-Use Planner & Playbook Dispatcher
  app.post(
    '/api/devices/:id/computer-use-run',
    requireAuth,
    requireRoles('technician', 'org_admin'),
    async (req, res) => {
      const dev = db
        .prepare('SELECT * FROM devices WHERE id = ? AND organization_id = ?')
        .get(req.params.id, req.auth!.orgId) as any;
      if (!dev) {
        res.status(404).json({ error: 'Device not found.' });
        return;
      }
      const { goal, maxSteps = 4 } = req.body || {};
      if (!goal?.trim()) {
        res.status(400).json({ error: 'goal is required.' });
        return;
      }
      const platform = dev.os_platform || 'win32';
      const aiCfg = getOrgAiConfig(req.auth!.orgId);
      const decomp = await decomposeComputerUseGoal(aiCfg, { goal: String(goal), platform });
      const savedRecipes = listComputerUseRecipes(db, req.auth!.orgId);
      const plannedSteps: any[] = [];
      const queuedPlaybooks: Array<{ playbookId: string; commandCount: number }> = [];
      const history: any[] = [];
      const cap = Math.max(1, Math.min(6, Number(maxSteps) || 4));

      for (let i = 0; i < cap; i++) {
        const proposal = await proposeComputerUseStep(aiCfg, {
          goal: String(goal),
          platform,
          stepHistory: history,
          savedRecipes,
        });
        plannedSteps.push({ step: i + 1, ...proposal });
        if (proposal.action === 'run_playbook' && proposal.playbookId && !proposal.blockedBySafety) {
          const resolvedPb = getPlaybookCommandsForPlatform(proposal.playbookId, platform);
          const cmds = resolvedPb?.commands || [];
          const now = new Date().toISOString();
          for (const command of cmds) {
            const cmdId = generateId('CMD');
            db.prepare(
              `INSERT INTO device_commands (id, organization_id, device_id, issued_by_user_id, issued_by_name, command, status, created_at)
               VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`
            ).run(
              cmdId,
              req.auth!.orgId,
              dev.id,
              req.auth!.sub,
              req.auth!.name,
              command,
              now
            );
            realtime.sendToDevice(req.auth!.orgId, dev.id, 'device:command', {
              id: cmdId,
              command,
              issuedBy: req.auth!.name,
              createdAt: now,
            });
          }
          queuedPlaybooks.push({ playbookId: proposal.playbookId, commandCount: cmds.length });
        }
        history.push({
          action: proposal.action,
          playbookId: proposal.playbookId,
          targetLabel: proposal.targetLabel,
          x: proposal.x,
          y: proposal.y,
          text: proposal.text,
          key: proposal.key,
          reasoning: proposal.reasoning,
          decision: 'approved',
        });
        if (proposal.action === 'done' || proposal.action === 'escalate' || proposal.blockedBySafety) {
          break;
        }
      }

      writeAudit(
        req.auth!.orgId,
        req.auth!.name,
        'DEVICE_COMPUTER_USE_RUN',
        `${dev.hostname}: ${scrubPII(String(goal).slice(0, 100))}`,
        'Success',
        `${plannedSteps.length} step(s) planned, ${queuedPlaybooks.length} OS playbook(s) queued`
      );
      res.status(201).json({
        deviceId: dev.id,
        hostname: dev.hostname,
        platform,
        goal: String(goal),
        subTasks: decomp.subTasks,
        plannedSteps,
        queuedPlaybooks,
      });
    }
  );

  app.get('/api/org/roi-metrics', requireAuth, requireRoles('technician', 'org_admin'), (req, res) => {
    const minutesPerTicket = req.query.minutes ? Number(req.query.minutes) : undefined;
    const hourlyItCostUsd = req.query.hourlyRate ? Number(req.query.hourlyRate) : undefined;
    res.json(computeOrgRoiMetrics(db, req.auth!.orgId, { minutesPerTicket, hourlyItCostUsd }));
  });

  app.post(
    '/api/solutions/ingest-document',
    requireAuth,
    requireRoles('technician', 'org_admin'),
    async (req, res) => {
      try {
        const { title, content, tags } = req.body || {};
        if (!content?.trim()) {
          res.status(400).json({ error: 'Document content is required.' });
          return;
        }
        const result = await ingestSopDocument(
          db,
          req.auth!.orgId,
          getOrgApiKey(req.auth!.orgId),
          { title: String(title || 'Uploaded IT SOP'), content: String(content), tags }
        );
        writeAudit(
          req.auth!.orgId,
          req.auth!.name,
          'SOP_DOCUMENT_INGESTED',
          `${result.documentTitle} (${result.chunksCreated} chunks)`,
          'Success'
        );
        res.status(201).json(result);
      } catch (err: any) {
        res.status(400).json({ error: err?.message || 'Document ingestion failed.' });
      }
    }
  );

  // --- Items 20-24: Email-to-Ticket, Custom SLAs, IT Assets, Lifecycle & Approvals ---

  app.post('/api/inbound/email', async (req, res) => {
    const secret = String(req.headers['x-fixdesk-webhook-secret'] || req.query.secret || '');
    const org = secret
      ? (db.prepare('SELECT * FROM organizations WHERE webhook_secret = ?').get(secret) as any)
      : undefined;
    if (!org) {
      res.status(401).json({ error: 'Invalid inbound email webhook secret.' });
      return;
    }
    const { fromEmail, from, fromName, subject, body, text } = req.body || {};
    const sender = String(fromEmail || from || '').trim();
    if (!sender) {
      res.status(400).json({ error: 'fromEmail is required.' });
      return;
    }
    const result = await ingestInboundEmail(db, org.id, getOrgAiConfig(org.id), {
      fromEmail: sender,
      fromName: fromName ? String(fromName) : undefined,
      subject: String(subject || 'IT Support Request'),
      body: String(body || text || ''),
    });
    res.status(201).json(result);
  });

  app.get('/api/org/sla-policies', requireAuth, (req, res) => {
    res.json(getSlaPolicy(db, req.auth!.orgId));
  });

  app.put('/api/org/sla-policies', requireAuth, requireRoles('org_admin'), (req, res) => {
    const saved = saveSlaPolicy(db, req.auth!.orgId, req.body || {});
    writeAudit(req.auth!.orgId, req.auth!.name, 'SLA_POLICY_UPDATED', `High=${saved.highMinutes}m`, 'Success');
    res.json(saved);
  });

  app.get('/api/org/sla-alerts', requireAuth, requireRoles('technician', 'org_admin'), (req, res) => {
    res.json(listSlaBreachAlerts(db, req.auth!.orgId));
  });

  app.get('/api/assets', requireAuth, requireRoles('technician', 'org_admin'), (req, res) => {
    res.json(listOrgAssets(db, req.auth!.orgId));
  });

  app.post('/api/assets', requireAuth, requireRoles('technician', 'org_admin'), (req, res) => {
    const {
      assetType = 'hardware',
      name,
      serialOrKey,
      assignedTo,
      warrantyExpiry,
      seatsTotal = 1,
      seatsUsed = 1,
      monthlyCostUsd = 0,
    } = req.body || {};
    if (!name?.trim()) {
      res.status(400).json({ error: 'Asset name is required.' });
      return;
    }
    const id = generateId('AST');
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO it_assets (
        id, organization_id, asset_type, name, serial_or_key, assigned_to,
        warranty_expiry, seats_total, seats_used, monthly_cost_usd, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`
    ).run(
      id,
      req.auth!.orgId,
      assetType === 'software' ? 'software' : 'hardware',
      name.trim(),
      serialOrKey || null,
      assignedTo || null,
      warrantyExpiry || null,
      Math.max(1, Number(seatsTotal) || 1),
      Math.max(0, Number(seatsUsed) || 0),
      Math.max(0, Number(monthlyCostUsd) || 0),
      now
    );
    writeAudit(req.auth!.orgId, req.auth!.name, 'IT_ASSET_ADDED', name.trim(), 'Success');
    res.status(201).json({ id, ok: true });
  });

  app.delete('/api/assets/:id', requireAuth, requireRoles('org_admin'), (req, res) => {
    db.prepare('DELETE FROM it_assets WHERE id = ? AND organization_id = ?').run(
      req.params.id,
      req.auth!.orgId
    );
    res.json({ ok: true });
  });

  app.post('/api/workflows/lifecycle', requireAuth, requireRoles('technician', 'org_admin'), async (req, res) => {
    const { type, employeeName, employeeEmail, department, deviceId } = req.body || {};
    if ((type !== 'onboarding' && type !== 'offboarding') || !employeeName?.trim() || !employeeEmail?.trim()) {
      res.status(400).json({ error: 'type (onboarding|offboarding), employeeName, and employeeEmail are required.' });
      return;
    }
    const result = await runLifecycleWorkflow(db, req.auth!.orgId, req.auth!.name, {
      type,
      employeeName: String(employeeName).trim(),
      employeeEmail: String(employeeEmail).trim().toLowerCase(),
      department,
      deviceId,
    });
    writeAudit(req.auth!.orgId, req.auth!.name, `LIFECYCLE_${type.toUpperCase()}`, employeeEmail, 'Success');
    res.status(201).json(result);
  });

  app.get('/api/forms', requireAuth, (req, res) => {
    const rows = db
      .prepare('SELECT * FROM ticket_forms WHERE organization_id = ? ORDER BY created_at DESC')
      .all(req.auth!.orgId) as any[];
    res.json(
      rows.map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description,
        category: r.category,
        requiresApproval: Boolean(r.requires_approval),
        approverEmail: r.approver_email || null,
        fields: JSON.parse(r.fields_json || '[]'),
      }))
    );
  });

  app.post('/api/forms', requireAuth, requireRoles('org_admin'), (req, res) => {
    const { name, description = '', category = 'Access Request', requiresApproval = true, approverEmail, fields = [] } =
      req.body || {};
    if (!name?.trim()) {
      res.status(400).json({ error: 'Form name is required.' });
      return;
    }
    const id = generateId('FRM');
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO ticket_forms (id, organization_id, name, description, category, requires_approval, approver_email, fields_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      req.auth!.orgId,
      name.trim(),
      String(description),
      String(category),
      requiresApproval ? 1 : 0,
      approverEmail || null,
      JSON.stringify(Array.isArray(fields) ? fields : []),
      now
    );
    res.status(201).json({ id, name: name.trim(), requiresApproval: Boolean(requiresApproval) });
  });

  app.post('/api/forms/:id/submit', requireAuth, (req, res) => {
    const form = db
      .prepare('SELECT * FROM ticket_forms WHERE id = ? AND organization_id = ?')
      .get(req.params.id, req.auth!.orgId) as any;
    if (!form) {
      res.status(404).json({ error: 'Form not found' });
      return;
    }
    const answers = req.body?.answers || {};
    const now = new Date().toISOString();
    const ticketId = generateId('TICK');
    const desc = Object.entries(answers)
      .map(([k, v]) => `- **${k}:** ${String(v)}`)
      .join('\n') || form.description;
    db.prepare(
      `INSERT INTO tickets (
        id, organization_id, reporter_id, reporter_name, title, description, category,
        status, priority, sla_deadline, logs_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Medium', ?, '[]', ?, ?)`
    ).run(
      ticketId,
      req.auth!.orgId,
      req.auth!.sub,
      req.auth!.name,
      `${form.name} — ${req.auth!.name}`,
      desc,
      form.category,
      form.requires_approval ? 'Needs Attention' : 'New',
      computeCustomSlaDeadline(db, req.auth!.orgId, 'Medium'),
      now,
      now
    );

    let approvalId: string | null = null;
    if (form.requires_approval) {
      approvalId = generateId('APR');
      db.prepare(
        `INSERT INTO approval_requests (id, organization_id, ticket_id, form_id, requester_name, approver_email, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`
      ).run(approvalId, req.auth!.orgId, ticketId, form.id, req.auth!.name, form.approver_email || null, now);
    }
    res.status(201).json({ ticketId, approvalId, requiresApproval: Boolean(form.requires_approval) });
  });

  app.get('/api/approvals', requireAuth, requireRoles('technician', 'org_admin'), (req, res) => {
    const rows = db
      .prepare('SELECT * FROM approval_requests WHERE organization_id = ? ORDER BY created_at DESC LIMIT 50')
      .all(req.auth!.orgId) as any[];
    res.json(rows);
  });

  app.post('/api/approvals/:id/decide', requireAuth, requireRoles('technician', 'org_admin'), (req, res) => {
    const row = db
      .prepare('SELECT * FROM approval_requests WHERE id = ? AND organization_id = ?')
      .get(req.params.id, req.auth!.orgId) as any;
    if (!row) {
      res.status(404).json({ error: 'Approval request not found' });
      return;
    }
    const decision = req.body?.approved ? 'approved' : 'rejected';
    const note = String(req.body?.note || '').trim();
    const now = new Date().toISOString();
    db.prepare(
      'UPDATE approval_requests SET status = ?, decision_by = ?, decision_note = ?, decided_at = ? WHERE id = ?'
    ).run(decision, req.auth!.name, note || null, now, row.id);
    db.prepare('UPDATE tickets SET status = ?, updated_at = ? WHERE id = ?').run(
      decision === 'approved' ? 'In Progress' : 'Resolved',
      now,
      row.ticket_id
    );
    writeAudit(req.auth!.orgId, req.auth!.name, `APPROVAL_${decision.toUpperCase()}`, row.ticket_id, 'Success', note || undefined);
    res.json({ ok: true, status: decision, ticketId: row.ticket_id });
  });

  // --- Items 26-29: MSP Multi-Client Console, Self-Serve Checkout, DB Status & SOC 2 Controls ---

  app.get('/api/msp/clients', requireAuth, requireRoles('org_admin'), (req, res) => {
    res.json(listMspClientsWithRollup(db, req.auth!.orgId));
  });

  app.post('/api/msp/clients', requireAuth, requireRoles('org_admin'), (req, res) => {
    const { clientName, brandName, monthlyRetainerUsd } = req.body || {};
    if (!clientName?.trim()) {
      res.status(400).json({ error: 'clientName is required.' });
      return;
    }
    const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(req.auth!.sub) as any;
    const created = createMspClientOrg(
      db,
      req.auth!.orgId,
      { id: userRow.id, email: userRow.email, name: userRow.name, passwordHash: userRow.password_hash },
      { clientName, brandName, monthlyRetainerUsd }
    );
    writeAudit(req.auth!.orgId, req.auth!.name, 'MSP_CLIENT_PROVISIONED', created.name, 'Success');
    res.status(201).json(created);
  });

  app.post('/api/msp/switch/:clientOrgId', requireAuth, requireRoles('org_admin'), (req, res) => {
    const link = db
      .prepare('SELECT * FROM msp_client_links WHERE parent_org_id = ? AND client_org_id = ?')
      .get(req.auth!.orgId, req.params.clientOrgId) as any;
    if (!link) {
      res.status(403).json({ error: 'Client organization is not linked to this MSP parent.' });
      return;
    }
    const targetOrg = db
      .prepare('SELECT * FROM organizations WHERE id = ?')
      .get(req.params.clientOrgId) as any;
    const token = signJwt({
      sub: req.auth!.sub,
      orgId: targetOrg.id,
      role: 'org_admin',
      email: req.auth!.email,
      name: req.auth!.name,
      ver: req.auth!.ver,
    });
    res.json({
      token,
      user: { id: req.auth!.sub, email: req.auth!.email, name: req.auth!.name, avatar: makeAvatar(req.auth!.name), role: 'org_admin' },
      organization: serializeOrg(targetOrg, true),
    });
  });

  app.post('/api/billing/checkout', async (req, res) => {
    const { provider = 'paystack', planId = 'smb_perpetual', email, organizationId, organizationName, callbackUrl } =
      req.body || {};
    if (!email?.trim()) {
      res.status(400).json({ error: 'Buyer email is required for license key delivery.' });
      return;
    }
    const checkout = await createSelfServeCheckout({
      provider: provider === 'lemonsqueezy' || provider === 'stripe' ? provider : 'paystack',
      planId,
      email: String(email).trim(),
      organizationId,
      organizationName,
      callbackUrl,
    });
    res.json(checkout);
  });

  app.get('/api/admin/db-status', requireAuth, requireRoles('org_admin'), (_req, res) => {
    res.json(getDatabaseAdapterStatus(dbPath));
  });

  // Item #29: SOC 2 Controls (RFC 6238 TOTP 2FA, Session Revocation, IP Allowlist, Hash-Chained Audit Verify)
  app.post('/api/auth/2fa/setup', requireAuth, (req, res) => {
    const secret = generateTotpSecret();
    db.prepare('UPDATE users SET totp_secret_enc = ?, totp_enabled = 0 WHERE id = ?').run(
      encryptSecret(secret),
      req.auth!.sub
    );
    res.json({
      secret,
      otpauthUri: buildOtpAuthUri(req.auth!.email, secret),
    });
  });

  app.post('/api/auth/2fa/verify', requireAuth, (req, res) => {
    const code = String(req.body?.code || '');
    const row = db
      .prepare('SELECT totp_secret_enc FROM users WHERE id = ?')
      .get(req.auth!.sub) as { totp_secret_enc?: string } | undefined;
    const secret = row?.totp_secret_enc ? decryptSecret(row.totp_secret_enc) : null;
    if (!secret || !verifyTotpCode(secret, code)) {
      res.status(400).json({ error: 'Invalid 6-digit TOTP authenticator code.' });
      return;
    }
    db.prepare('UPDATE users SET totp_enabled = 1 WHERE id = ?').run(req.auth!.sub);
    writeAudit(req.auth!.orgId, req.auth!.name, 'TOTP_2FA_ENABLED', req.auth!.email, 'Success');
    res.json({ ok: true, totpEnabled: true });
  });

  app.post('/api/auth/2fa/disable', requireAuth, (req, res) => {
    db.prepare('UPDATE users SET totp_enabled = 0, totp_secret_enc = NULL WHERE id = ?').run(req.auth!.sub);
    writeAudit(req.auth!.orgId, req.auth!.name, 'TOTP_2FA_DISABLED', req.auth!.email, 'Success');
    res.json({ ok: true, totpEnabled: false });
  });

  app.post('/api/auth/revoke-sessions', requireAuth, (req, res) => {
    db.prepare('UPDATE users SET token_version = COALESCE(token_version, 1) + 1 WHERE id = ?').run(
      req.auth!.sub
    );
    writeAudit(req.auth!.orgId, req.auth!.name, 'ALL_SESSIONS_REVOKED', req.auth!.email, 'Success');
    res.json({ ok: true, message: 'All active sessions revoked. Sign in again to obtain a fresh token.' });
  });

  app.get('/api/org/security-controls', requireAuth, requireRoles('org_admin'), (req, res) => {
    const org = db
      .prepare('SELECT ip_allowlist_json, brand_name, brand_logo_url FROM organizations WHERE id = ?')
      .get(req.auth!.orgId) as any;
    const user = db.prepare('SELECT totp_enabled FROM users WHERE id = ?').get(req.auth!.sub) as any;
    res.json({
      ipAllowlist: JSON.parse(org?.ip_allowlist_json || '[]'),
      brandName: org?.brand_name || '',
      brandLogoUrl: org?.brand_logo_url || '',
      totpEnabled: Boolean(user?.totp_enabled),
      auditChain: verifyAuditHashChain(db, req.auth!.orgId),
    });
  });

  app.put('/api/org/security-controls', requireAuth, requireRoles('org_admin'), (req, res) => {
    const { ipAllowlist, brandName, brandLogoUrl } = req.body || {};
    const cleanList = Array.isArray(ipAllowlist)
      ? ipAllowlist.map((ip) => String(ip).trim()).filter(Boolean)
      : undefined;
    const cur = db
      .prepare('SELECT ip_allowlist_json, brand_name, brand_logo_url FROM organizations WHERE id = ?')
      .get(req.auth!.orgId) as any;
    db.prepare(
      'UPDATE organizations SET ip_allowlist_json = ?, brand_name = ?, brand_logo_url = ? WHERE id = ?'
    ).run(
      cleanList !== undefined ? JSON.stringify(cleanList) : cur?.ip_allowlist_json || '[]',
      brandName !== undefined ? String(brandName).trim() || null : cur?.brand_name || null,
      brandLogoUrl !== undefined ? String(brandLogoUrl).trim() || null : cur?.brand_logo_url || null,
      req.auth!.orgId
    );
    writeAudit(req.auth!.orgId, req.auth!.name, 'SECURITY_CONTROLS_UPDATED', 'Org Policy', 'Success');
    res.json({ ok: true });
  });

  app.get('/api/audit-logs/verify-chain', requireAuth, requireRoles('technician', 'org_admin'), (req, res) => {
    res.json(verifyAuditHashChain(db, req.auth!.orgId));
  });

  // --- Centralized Multi-Provider AI Gateway ---

  app.post('/api/ai/test', requireAuth, requireRoles('technician', 'org_admin'), async (req, res) => {
    const saved = getOrgAiConfig(req.auth!.orgId);
    const body = req.body || {};
    const overrideConfig: AiProviderConfig = {
      provider: (body.aiProvider || saved.provider) as AiProviderType,
      model: body.aiModel?.trim() || saved.model,
      baseUrl: body.aiBaseUrl !== undefined ? body.aiBaseUrl?.trim() || null : saved.baseUrl,
      apiKey: body.aiApiKey?.trim() || saved.apiKey,
    };
    const result = await testAiProviderConnection(overrideConfig);
    res.json(result);
  });

  app.post('/api/ai/benchmark', requireAuth, requireRoles('technician', 'org_admin'), async (req, res) => {
    try {
      const cfg = getOrgAiConfig(req.auth!.orgId);
      const report = await runAiCapabilityBenchmark(db, req.auth!.orgId, cfg);
      res.json(report);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Benchmark failed' });
    }
  });

  app.post('/api/ai/chat', requireAuth, async (req, res) => {
    try {
      const { message, history, screenshot } = req.body || {};
      const aiConfig = getOrgAiConfig(req.auth!.orgId);
      const embedKey = aiConfig.provider === 'gemini' ? aiConfig.apiKey : null;
      const relevantKb = await semanticSearchSolutions(
        db,
        req.auth!.orgId,
        String(message || ''),
        embedKey,
        3
      );
      const topKb = relevantKb.filter((s) => (s.relevanceScore || 0) >= 0.22);
      const kbContext =
        topKb.length > 0
          ? `\n\nRELEVANT ORGANIZATION KNOWLEDGE BASE ARTICLES:\n${topKb
              .map(
                (s) =>
                  `- [${s.id}] ${s.problemDescription}\n  Fix: ${s.solutionDescription.slice(0, 400)}`
              )
              .join('\n')}`
          : '';
      let reply = await aiChat(
        aiConfig,
        `${String(message || '')}${kbContext}`,
        history,
        screenshot
      );
      if (aiConfig.provider === 'builtin' && topKb.length > 0 && (topKb[0].relevanceScore || 0) >= 0.35) {
        reply = `Based on your organization's Knowledge Base (${topKb[0].id} — "${topKb[0].problemDescription}"):\n\n${topKb[0].solutionDescription}`;
      }
      res.json({
        reply,
        provider: aiConfig.provider,
        model: aiConfig.model,
        sources: topKb.map((s) => ({ id: s.id, title: s.problemDescription })),
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'AI chat failed' });
    }
  });

  app.post('/api/ai/triage', requireAuth, async (req, res) => {
    const { title, description } = req.body || {};
    const result = await aiTriageTicket(
      getOrgAiConfig(req.auth!.orgId),
      String(title || ''),
      String(description || '')
    );
    res.json(result);
  });

  app.post('/api/ai/ticket-assist', requireAuth, async (req, res) => {
    const { action, ticket, question } = req.body || {};
    const result = await aiTicketAssist(
      getOrgAiConfig(req.auth!.orgId),
      action || 'ask',
      ticket || {},
      question
    );
    res.json({ result });
  });

  app.post('/api/ai/system-health', requireAuth, requireRoles('technician', 'org_admin'), async (req, res) => {
    const rows = db
      .prepare('SELECT id, title, priority, status, category, created_at FROM tickets WHERE organization_id = ? ORDER BY created_at DESC LIMIT 40')
      .all(req.auth!.orgId);
    const health = await aiSystemHealth(getOrgAiConfig(req.auth!.orgId), rows);
    res.json(health);
  });

  app.post('/api/ai/diagnose', requireAuth, async (req, res) => {
    const { prompt, history, videoBase64 } = req.body || {};
    const result = await aiDiagnoseIssue(
      getOrgAiConfig(req.auth!.orgId),
      String(prompt || ''),
      Array.isArray(history) ? history : [],
      videoBase64
    );
    res.json(result);
  });

  // --- Static Web Admin Portal (production / Docker self-hosting) ---

  const staticDir = options.staticDir || path.join(process.cwd(), 'dist');
  if (fs.existsSync(staticDir)) {
    app.use(express.static(staticDir));
    app.get(/^(?!\/api\/|\/ws).*/, (_req, res) => {
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  }

  return {
    app,
    httpServer,
    db,
    realtime,
    listen: (port: number) =>
      new Promise<number>((resolve) => {
        httpServer.listen(port, () => {
          const addr = httpServer.address();
          resolve(typeof addr === 'object' && addr ? addr.port : port);
        });
      }),
    close: () =>
      new Promise<void>((resolve, reject) => {
        realtime.close();
        httpServer.close((err) => {
          db.close();
          if (err) reject(err);
          else resolve();
        });
      }),
  };
}

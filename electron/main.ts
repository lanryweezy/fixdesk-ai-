import {
  app,
  BrowserWindow,
  ipcMain,
  desktopCapturer,
  Tray,
  Menu,
  nativeImage,
  dialog,
  safeStorage,
  Notification,
  globalShortcut,
  screen,
} from 'electron';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { execFile } from 'node:child_process';
import { Low } from 'lowdb';
import { TextFile } from 'lowdb/node';
import { GoogleGenerativeAI } from '@google/generative-ai';
import si from 'systeminformation';
import type {
  Ticket,
  Solution,
  RemoteSession,
  AutomationRule,
  AuditLog,
  AppSettings,
  UpdateSettingsPayload,
} from '../types';
import { TicketStatus } from '../types';
import { getAllowedCommands, parseAndValidateCommand, scrubPII } from './commandSecurity';
import { EndpointAgentSync } from './agentSync';
import { createInputDriver, resolveSidecarBinaryPath } from './inputDriver';

const DEFAULT_GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
const AIOPS_COOLDOWN_MS = 15 * 60 * 1000;
const COMMAND_TIMEOUT_MS = 15_000;

process.env.DIST = path.join(__dirname, '../dist');
process.env.VITE_PUBLIC = process.env.VITE_DEV_SERVER_URL
  ? path.join(process.env.DIST, '../public')
  : process.env.DIST;

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let curtainWindows: BrowserWindow[] = [];

function setPrivacyCurtainEnabled(enabled: boolean): { enabled: boolean; monitors: number } {
  for (const cw of curtainWindows) {
    if (!cw.isDestroyed()) cw.close();
  }
  curtainWindows = [];

  if (!enabled) {
    return { enabled: false, monitors: 0 };
  }

  const displays = screen.getAllDisplays();
  const html = encodeURIComponent(
    `<!doctype html><html><body style="margin:0;background:#09090B;color:#E4E4E7;font-family:system-ui,sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;user-select:none;">
      <div style="font-family:monospace;font-size:12px;letter-spacing:0.12em;color:#71717A;text-transform:uppercase;">FixDesk AI Privacy Curtain Active</div>
      <h1 style="font-size:22px;font-weight:600;margin:10px 0 6px;">IT Maintenance in Progress</h1>
      <p style="font-size:13px;color:#A1A1AA;margin:0;">Screen hidden from physical observers. Press <strong>Ctrl+Shift+Esc</strong> anytime to end remote control.</p>
    </body></html>`
  );

  for (const d of displays) {
    const cw = new BrowserWindow({
      x: d.bounds.x,
      y: d.bounds.y,
      width: d.bounds.width,
      height: d.bounds.height,
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      focusable: false,
      fullscreenable: false,
      backgroundColor: '#09090B',
      webPreferences: { contextIsolation: true, nodeIntegration: false },
    });
    cw.setAlwaysOnTop(true, 'screen-saver');
    cw.setIgnoreMouseEvents(true);
    void cw.loadURL(`data:text/html;charset=utf-8,${html}`);
    curtainWindows.push(cw);
  }
  return { enabled: true, monitors: curtainWindows.length };
}
let genAI: GoogleGenerativeAI | null = null;
let monitoringInterval: NodeJS.Timeout | null = null;
let schedulerInterval: NodeJS.Timeout | null = null;
let lastAutonomousTriggerAt = 0;

const VITE_DEV_SERVER_URL = process.env['VITE_DEV_SERVER_URL'];

interface StoredSettings {
  role: 'staff' | 'admin';
  isDarkMode: boolean;
  userName: string;
  userAvatar: string;
  activeWorkspaceId: string;
  aiOpsPolicy: 'autonomous' | 'manual';
  autoLaunch: boolean;
  geminiApiKeyEncrypted?: string;
  agentServerUrl?: string;
  agentDeviceId?: string;
  agentDeviceTokenEncrypted?: string;
  agentOrgName?: string;
}

interface DatabaseSchema {
  tickets: Ticket[];
  solutions: Solution[];
  remoteSessions: RemoteSession[];
  automationRules: AutomationRule[];
  auditLogs: AuditLog[];
  settings: StoredSettings;
}

let db: Low<DatabaseSchema>;
const agentSync = new EndpointAgentSync({
  runSafeCommand: (cmd) => runSafeCommand(cmd),
  recordAuditLog: (cmd, outcome, reason, op) => recordAuditLog(cmd, outcome, reason, op),
});

class EncryptedJSONAdapter {
  private adapter: TextFile;

  constructor(filename: string) {
    this.adapter = new TextFile(filename);
  }

  async read(): Promise<DatabaseSchema | null> {
    const text = await this.adapter.read();
    if (!text) return null;
    try {
      if (safeStorage.isEncryptionAvailable()) {
        const decrypted = safeStorage.decryptString(Buffer.from(text, 'base64'));
        return JSON.parse(decrypted) as DatabaseSchema;
      }
      return JSON.parse(text) as DatabaseSchema;
    } catch {
      try {
        return JSON.parse(text) as DatabaseSchema;
      } catch (parseErr) {
        console.error('[DB] Failed to parse local database file:', parseErr);
        return null;
      }
    }
  }

  async write(data: DatabaseSchema): Promise<void> {
    const text = JSON.stringify(data);
    if (safeStorage.isEncryptionAvailable()) {
      const encrypted = safeStorage.encryptString(text);
      await this.adapter.write(encrypted.toString('base64'));
    } else {
      await this.adapter.write(text);
    }
  }
}

function getClientSettings(): AppSettings {
  const stored = db.data.settings;
  return {
    role: stored.role,
    isDarkMode: stored.isDarkMode,
    userName: stored.userName,
    userAvatar: stored.userAvatar,
    activeWorkspaceId: stored.activeWorkspaceId,
    aiOpsPolicy: stored.aiOpsPolicy,
    autoLaunch: stored.autoLaunch,
    hasGeminiApiKey: Boolean(genAI),
    platform: process.platform,
    allowedCommands: getAllowedCommands(process.platform),
  };
}

function initializeGeminiClient(rawKey?: string | null) {
  const key = (rawKey || '').trim();
  if (key) {
    genAI = new GoogleGenerativeAI(key);
  } else {
    genAI = null;
  }
}

function encryptSecret(plainText: string): string {
  if (safeStorage.isEncryptionAvailable()) {
    return safeStorage.encryptString(plainText).toString('base64');
  }
  return plainText;
}

function decryptSecret(storedValue: string): string | null {
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return safeStorage.decryptString(Buffer.from(storedValue, 'base64'));
    }
    return storedValue;
  } catch {
    return null;
  }
}

function getGeminiModel(options?: { json?: boolean; systemInstruction?: string }) {
  if (!genAI) {
    throw new Error('Gemini API key is not configured. Add your API key in Settings.');
  }
  return genAI.getGenerativeModel({
    model: DEFAULT_GEMINI_MODEL,
    ...(options?.systemInstruction ? { systemInstruction: options.systemInstruction } : {}),
    ...(options?.json ? { generationConfig: { responseMimeType: 'application/json' } } : {}),
  } as any);
}

function parseJsonResponse<T>(text: string): T {
  const cleaned = text
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '');
  return JSON.parse(cleaned) as T;
}

function runSafeCommand(rawCommand: string): Promise<{
  stdout: string;
  stderr: string;
  outcome: 'Success' | 'Failure' | 'Blocked';
  reason?: string;
}> {
  const validation = parseAndValidateCommand(rawCommand, process.platform);
  if (validation.ok === false) {
    const reason = 'reason' in validation ? validation.reason : 'Blocked by security policy.';
    return Promise.resolve({
      stdout: '',
      stderr: `Blocked: ${reason}`,
      outcome: 'Blocked',
      reason,
    });
  }

  return new Promise((resolve) => {
    execFile(
      validation.executable,
      validation.args,
      { timeout: COMMAND_TIMEOUT_MS, maxBuffer: 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        const cleanOut = scrubPII(stdout || '');
        const cleanErr = scrubPII(stderr || (error ? error.message : ''));
        resolve({
          stdout: cleanOut,
          stderr: cleanErr,
          outcome: error || stderr ? 'Failure' : 'Success',
          reason: error ? error.message : undefined,
        });
      }
    );
  });
}

async function recordAuditLog(
  command: string,
  outcome: 'Success' | 'Failure' | 'Blocked',
  reason?: string,
  operator?: string
) {
  db.data.auditLogs.push({
    id: `AUD-${Math.random().toString(36).slice(2, 11).toUpperCase()}`,
    timestamp: new Date().toISOString(),
    user: operator || db.data.settings.userName,
    command: scrubPII(command),
    outcome,
    reason,
  });
  if (db.data.auditLogs.length > 1000) {
    db.data.auditLogs = db.data.auditLogs.slice(-1000);
  }
  await db.write();
}

const initDatabase = async () => {
  const defaultCommand = process.platform === 'win32' ? 'systeminfo' : 'df -h';
  const defaultData: DatabaseSchema = {
    tickets: [],
    solutions: [],
    remoteSessions: [],
    automationRules: [
      {
        id: 'rule-vpn-frustrated',
        workspaceId: 'DEFAULT',
        name: 'VPN Frustration Escalation',
        description:
          'Automatically set High priority and add an escalation note if a VPN ticket detects frustrated sentiment.',
        isEnabled: true,
        trigger: 'TICKET_CREATED',
        conditions: [
          { field: 'title', operator: 'contains', value: 'VPN' },
          { field: 'sentiment', operator: 'equals', value: 'Frustrated' },
        ],
        actions: [
          { type: 'SET_PRIORITY', params: { priority: 'High' } },
          {
            type: 'POST_NOTE',
            params: {
              message:
                'AI Automation: Escalating priority due to detected user frustration on a VPN issue.',
            },
          },
        ],
        executionCount: 0,
      },
      {
        id: 'rule-disk-low',
        workspaceId: 'DEFAULT',
        name: 'Disk Health Check on High Usage',
        description: 'Run a read-only storage diagnostic check when disk usage exceeds 85%.',
        isEnabled: true,
        trigger: 'SYSTEM_METRIC_THRESHOLD',
        conditions: [{ field: 'diskUsage', operator: 'greater_than', value: 85 }],
        actions: [{ type: 'EXECUTE_SHELL', params: { command: defaultCommand } }],
        executionCount: 0,
      },
    ],
    auditLogs: [],
    settings: {
      role: 'admin',
      isDarkMode: false,
      userName: 'Alex Smith',
      userAvatar: 'AS',
      activeWorkspaceId: 'DEFAULT',
      aiOpsPolicy: 'manual',
      autoLaunch: false,
    },
  };

  const dbPath = path.join(app.getPath('userData'), 'db.enc.json');
  const adapter = new EncryptedJSONAdapter(dbPath);
  db = new Low<DatabaseSchema>(adapter, defaultData);
  await db.read();

  // Backfill any missing collections on existing DB files
  db.data = {
    ...defaultData,
    ...db.data,
    tickets: Array.isArray(db.data?.tickets) ? db.data.tickets : [],
    solutions: Array.isArray(db.data?.solutions) ? db.data.solutions : [],
    remoteSessions: Array.isArray(db.data?.remoteSessions) ? db.data.remoteSessions : [],
    automationRules: Array.isArray(db.data?.automationRules)
      ? db.data.automationRules
      : defaultData.automationRules,
    auditLogs: Array.isArray(db.data?.auditLogs) ? db.data.auditLogs : [],
    settings: {
      ...defaultData.settings,
      ...(db.data?.settings || {}),
    },
  };

  // Initialize Gemini client from stored encrypted key or environment variables
  const legacyKey = (db.data.settings as any).geminiApiKey as string | undefined;
  const storedEncryptedKey = db.data.settings.geminiApiKeyEncrypted || legacyKey;
  if (storedEncryptedKey) {
    const decrypted = decryptSecret(storedEncryptedKey);
    if (decrypted) {
      initializeGeminiClient(decrypted);
    }
  }

  const envApiKey = process.env.FIXDESK_API_KEY || process.env.GEMINI_API_KEY;
  const envWorkspace = process.env.FIXDESK_WORKSPACE;
  const envPolicy = process.env.FIXDESK_AIOPS_POLICY;
  let dirty = false;

  if (envApiKey) {
    initializeGeminiClient(envApiKey);
    if (process.env.FIXDESK_API_KEY) {
      db.data.settings.geminiApiKeyEncrypted = encryptSecret(envApiKey);
      dirty = true;
    }
  }
  if (envWorkspace) {
    db.data.settings.activeWorkspaceId = envWorkspace;
    dirty = true;
  }
  if (envPolicy === 'autonomous' || envPolicy === 'manual') {
    db.data.settings.aiOpsPolicy = envPolicy;
    dirty = true;
  }

  if (dirty) {
    await db.write();
  }

  // Restore saved endpoint agent enrollment or perform MDM/GPO zero-touch enrollment
  if (
    db.data.settings.agentServerUrl &&
    db.data.settings.agentDeviceId &&
    db.data.settings.agentDeviceTokenEncrypted
  ) {
    const token = decryptSecret(db.data.settings.agentDeviceTokenEncrypted);
    if (token) {
      agentSync.configure({
        serverUrl: db.data.settings.agentServerUrl,
        deviceId: db.data.settings.agentDeviceId,
        deviceToken: token,
        organizationName: db.data.settings.agentOrgName,
      });
    }
  } else if (process.env.FIXDESK_SERVER_URL && process.env.FIXDESK_ENROLLMENT_TOKEN) {
    void agentSync
      .enroll(process.env.FIXDESK_SERVER_URL, process.env.FIXDESK_ENROLLMENT_TOKEN)
      .then(async (enrolled) => {
        db.data.settings.agentServerUrl = enrolled.serverUrl;
        db.data.settings.agentDeviceId = enrolled.deviceId;
        db.data.settings.agentDeviceTokenEncrypted = encryptSecret(enrolled.deviceToken);
        db.data.settings.agentOrgName = enrolled.organizationName;
        await db.write();
      })
      .catch((err) => console.error('[AgentSync] MDM auto-enrollment failed:', err));
  }

  startScheduler();
};

function resolveAssetPath(filename: string): string {
  const candidates = [
    path.join(__dirname, '../assets', filename),
    path.join(process.resourcesPath || '', 'assets', filename),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

function createTray() {
  const iconPath = resolveAssetPath('tray-icon.png');
  const icon = fs.existsSync(iconPath)
    ? nativeImage.createFromPath(iconPath)
    : nativeImage.createEmpty();
  tray = new Tray(icon);

  const contextMenu = Menu.buildFromTemplate([
    { label: 'Open FixDesk AI', click: () => win?.show() },
    {
      label: 'Report an Issue',
      click: () => {
        win?.show();
        win?.webContents.send('navigate-to', 'report-issue');
      },
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => {
        (app as any).isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setToolTip('FixDesk AI Agent');
  tray.setContextMenu(contextMenu);

  tray.on('click', () => {
    if (win?.isVisible()) win.hide();
    else win?.show();
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 840,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.on('close', (event) => {
    if (!(app as any).isQuitting) {
      event.preventDefault();
      win?.hide();
    }
  });

  if (VITE_DEV_SERVER_URL) {
    win.loadURL(VITE_DEV_SERVER_URL);
    win.webContents.openDevTools();
  } else {
    win.loadFile(path.join(process.env.DIST!, 'index.html'));
  }
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
    win = null;
  }
});

app.on('before-quit', () => {
  if (monitoringInterval) clearInterval(monitoringInterval);
  if (schedulerInterval) clearInterval(schedulerInterval);
  globalShortcut.unregisterAll();
  inputDriver.dispose();
  agentSync.stop();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

// --- Automation Rules Engine ---

const evaluateAutomationRules = async (trigger: string, context: Record<string, any>) => {
  const activeWorkspace = db.data.settings.activeWorkspaceId;
  const activeRules = db.data.automationRules.filter(
    (r) => r.isEnabled && r.trigger === trigger && r.workspaceId === activeWorkspace
  );

  for (const rule of activeRules) {
    const matches = rule.conditions.every((condition) => {
      const val = context[condition.field];
      if (val === undefined || val === null) return false;

      switch (condition.operator) {
        case 'equals':
          return String(val).toLowerCase() === String(condition.value).toLowerCase();
        case 'contains':
          return String(val).toLowerCase().includes(String(condition.value).toLowerCase());
        case 'greater_than':
          return Number(val) > Number(condition.value);
        case 'less_than':
          return Number(val) < Number(condition.value);
        default:
          return false;
      }
    });

    if (!matches) continue;

    for (const action of rule.actions) {
      try {
        const ticket = context.id ? db.data.tickets.find((t) => t.id === context.id) : undefined;
        switch (action.type) {
          case 'SET_PRIORITY':
            if (ticket && action.params.priority) {
              ticket.priority = action.params.priority;
            }
            break;
          case 'ASSIGN_TICKET':
            if (ticket && action.params.assignee) {
              ticket.assignedTo = action.params.assignee;
              ticket.activities = ticket.activities || [];
              ticket.activities.push({
                id: Math.random().toString(36).slice(2, 11),
                timestamp: new Date().toISOString(),
                type: 'assignment',
                message: `Automation rule assigned ticket to ${action.params.assignee}.`,
                user: 'FixDesk AI (Automation)',
              });
            }
            break;
          case 'RESOLVE_TICKET':
            if (ticket) {
              ticket.status = TicketStatus.AI_RESOLVED;
              ticket.resolution =
                action.params.resolution || `Automatically resolved by rule "${rule.name}".`;
              ticket.activities = ticket.activities || [];
              ticket.activities.push({
                id: Math.random().toString(36).slice(2, 11),
                timestamp: new Date().toISOString(),
                type: 'resolution',
                message: ticket.resolution,
                user: 'FixDesk AI (Automation)',
              });
            }
            break;
          case 'POST_NOTE':
            if (ticket && action.params.message) {
              ticket.activities = ticket.activities || [];
              ticket.activities.push({
                id: Math.random().toString(36).slice(2, 11),
                timestamp: new Date().toISOString(),
                type: 'note',
                message: action.params.message,
                user: 'FixDesk AI (Automation)',
              });
            }
            break;
          case 'EXECUTE_SHELL':
            if (action.params.command) {
              const res = await runSafeCommand(action.params.command);
              await recordAuditLog(
                action.params.command,
                res.outcome,
                res.reason,
                `Automation: ${rule.name}`
              );
            }
            break;
        }
      } catch (e) {
        console.error(`[AIOps] Action ${action.type} failed for rule ${rule.name}:`, e);
      }
    }

    rule.executionCount += 1;
    rule.lastExecutedAt = new Date().toISOString();
    await db.write();
  }
};

const startScheduler = () => {
  if (schedulerInterval) return;
  schedulerInterval = setInterval(async () => {
    const now = new Date();
    const today = now.toDateString();
    const dayOfWeek = now.toLocaleDateString('en-US', { weekday: 'long' });
    const time = `${String(now.getHours()).padStart(2, '0')}:00`;

    const scheduledRules = db.data.automationRules.filter(
      (r) => r.isEnabled && r.trigger === 'SCHEDULED'
    );

    for (const rule of scheduledRules) {
      const lastRun = rule.lastExecutedAt ? new Date(rule.lastExecutedAt).toDateString() : null;
      if (today !== lastRun) {
        await evaluateAutomationRules('SCHEDULED', {
          timestamp: now.toISOString(),
          dayOfWeek,
          time,
        });
      }
    }
  }, 60 * 60 * 1000);
};

// --- Passive Knowledge Base Acquisition ---

const triggerPassiveKbGeneration = async (ticket: Ticket) => {
  if (!genAI) return;
  const alreadyGenerated = db.data.solutions.some((s) => s.sourceTicketId === ticket.id);
  if (alreadyGenerated) return;

  try {
    const model = getGeminiModel({ json: true });
    const allowed = getAllowedCommands(process.platform);
    const prompt = `
      Convert this resolved IT support ticket into a concise Knowledge Base solution object.
      TICKET: ${JSON.stringify(ticket)}

      Respond with JSON:
      {
        "problemDescription": "string",
        "solutionDescription": "markdown string",
        "tags": ["string"],
        "executableActions": ["string"]
      }

      Guidelines:
      - problemDescription must be a clear, searchable summary of the issue.
      - solutionDescription must use concise markdown.
      - executableActions must ONLY use commands from: [${allowed.join(', ')}].
    `;
    const result = await model.generateContent(prompt);
    const data = parseJsonResponse<{
      problemDescription?: string;
      solutionDescription?: string;
      tags?: string[];
      executableActions?: string[];
    }>(result.response.text());

    const safeActions = (data.executableActions || []).filter(
      (cmd) => parseAndValidateCommand(cmd, process.platform).ok
    );

    const newSolution: Solution = {
      id: `SOL-AUTO-${Math.random().toString(36).slice(2, 11).toUpperCase()}`,
      workspaceId: ticket.workspaceId || db.data.settings.activeWorkspaceId,
      sourceTicketId: ticket.id,
      problemDescription: data.problemDescription || ticket.title,
      solutionDescription: data.solutionDescription || ticket.resolution || 'Resolved.',
      tags: data.tags || [],
      actions: [],
      executableActions: safeActions,
    };

    db.data.solutions.push(newSolution);
    await db.write();
  } catch (error) {
    console.error('[AIOps] Passive KB acquisition failed:', error);
  }
};

// --- Self-Healing System Monitoring ---

const triggerAutonomousResolution = async (metrics: {
  cpuUsage: number;
  memUsage: number;
  diskUsage: number;
  topProcesses: Array<{ name: string; cpu: number; mem: number; pid: number }>;
}) => {
  if (!genAI) return;
  try {
    const model = getGeminiModel({ json: true });
    const allowed = getAllowedCommands(process.platform);
    const prompt = `
      You are an IT Operations diagnostics engine on platform "${process.platform}".
      Critical performance metrics detected:
      CPU: ${metrics.cpuUsage.toFixed(1)}%
      Memory: ${metrics.memUsage.toFixed(1)}%
      Disk: ${metrics.diskUsage.toFixed(1)}%
      Top processes: ${JSON.stringify(metrics.topProcesses)}

      1. Diagnose the likely issue.
      2. Suggest ONE safe diagnostic command from ONLY: [${allowed.join(', ')}].
      3. Provide a ticket title and description.

      Respond with ONLY JSON:
      {
        "diagnosis": "string",
        "mitigationCommand": "string",
        "ticketTitle": "string",
        "ticketDescription": "string"
      }
    `;

    const result = await model.generateContent(prompt);
    const aiResponse = parseJsonResponse<{
      diagnosis: string;
      mitigationCommand: string;
      ticketTitle: string;
      ticketDescription: string;
    }>(result.response.text());

    const policy = db.data.settings.aiOpsPolicy || 'manual';
    const ticketId = `TICK-AUTO-${Math.random().toString(36).slice(2, 11).toUpperCase()}`;
    const newTicket: Ticket = {
      id: ticketId,
      workspaceId: db.data.settings.activeWorkspaceId,
      title: `[Self-Healing] ${aiResponse.ticketTitle}`,
      description: aiResponse.ticketDescription,
      category: 'Performance',
      status: policy === 'autonomous' ? TicketStatus.SELF_HEALED : TicketStatus.NEEDS_ATTENTION,
      priority: 'High',
      reportedBy: 'System Monitor (AIOps)',
      createdAt: new Date().toISOString(),
      mitigationCommand: aiResponse.mitigationCommand,
      resolution:
        policy === 'autonomous'
          ? `Autonomous diagnostic executed: ${aiResponse.diagnosis}. Command: ${aiResponse.mitigationCommand}`
          : `Suggested diagnostic: ${aiResponse.diagnosis}. Manual approval required.`,
      activities: [
        {
          id: Math.random().toString(36).slice(2, 11),
          timestamp: new Date().toISOString(),
          type: policy === 'autonomous' ? 'resolution' : 'note',
          message:
            policy === 'autonomous'
              ? `Autonomous diagnosis: ${aiResponse.diagnosis}.`
              : `AI suggests running diagnostic: ${aiResponse.diagnosis}. Manual approval required.`,
          user: 'FixDesk AI (AIOps)',
        },
      ],
    };

    const iconPath = resolveAssetPath('tray-icon.png');
    if (aiResponse.mitigationCommand && policy === 'autonomous') {
      const cmdResult = await runSafeCommand(aiResponse.mitigationCommand);
      await recordAuditLog(
        aiResponse.mitigationCommand,
        cmdResult.outcome,
        cmdResult.reason,
        'FixDesk AI (AIOps)'
      );
      if (cmdResult.outcome === 'Blocked') {
        newTicket.status = TicketStatus.NEEDS_ATTENTION;
        newTicket.resolution = `Autonomous action blocked by security policy: ${cmdResult.reason}`;
      } else {
        newTicket.logs = [`Auto-diagnostic output:\n${cmdResult.stdout || cmdResult.stderr}`];
      }
      db.data.tickets.push(newTicket);
      await db.write();

      if (Notification.isSupported()) {
        new Notification({
          title: 'FixDesk AIOps: Diagnostic Complete',
          body: aiResponse.diagnosis,
          icon: fs.existsSync(iconPath) ? iconPath : undefined,
        }).show();
      }
      win?.webContents.send('aiops-notification', {
        title: 'AIOps Diagnostic Complete',
        message: aiResponse.diagnosis,
      });
    } else {
      db.data.tickets.push(newTicket);
      await db.write();

      if (Notification.isSupported()) {
        new Notification({
          title: 'FixDesk AIOps: Attention Required',
          body: aiResponse.diagnosis,
          icon: fs.existsSync(iconPath) ? iconPath : undefined,
        }).show();
      }
      win?.webContents.send('aiops-notification', {
        title: 'AIOps Intervention Required',
        message: aiResponse.diagnosis,
      });
    }
  } catch (error) {
    console.error('[AIOps] Autonomous resolution failed:', error);
  }
};

const startMonitoring = () => {
  if (monitoringInterval) return;

  monitoringInterval = setInterval(async () => {
    try {
      const [mem, cpu, disk, processes] = await Promise.all([
        si.mem(),
        si.currentLoad(),
        si.fsSize(),
        si.processes(),
      ]);

      const memUsage = mem.total > 0 ? (mem.active / mem.total) * 100 : 0;
      const cpuUsage = cpu.currentLoad || 0;
      const diskUsage = disk[0]?.use || 0;

      const topProcesses = processes.list
        .sort((a, b) => b.cpu - a.cpu)
        .slice(0, 5)
        .map((p) => ({ name: p.name, cpu: p.cpu, mem: p.mem, pid: p.pid }));

      await evaluateAutomationRules('SYSTEM_METRIC_THRESHOLD', {
        cpuUsage,
        memUsage,
        diskUsage,
      });

      const now = Date.now();
      if (
        (memUsage > 90 || cpuUsage > 90 || diskUsage > 90) &&
        now - lastAutonomousTriggerAt > AIOPS_COOLDOWN_MS
      ) {
        lastAutonomousTriggerAt = now;
        await triggerAutonomousResolution({ cpuUsage, memUsage, diskUsage, topProcesses });
      }
    } catch (error) {
      console.error('[AIOps] Monitoring error:', error);
    }
  }, 60_000);
};

// --- IPC Handlers ---

ipcMain.handle('desktop-capturer-get-sources', (_event, opts: Electron.SourcesOptions) => {
  return desktopCapturer.getSources(opts);
});

ipcMain.handle('db-get-tickets', () => {
  const workspaceId = db.data.settings.activeWorkspaceId;
  return db.data.tickets.filter((t) => (t.workspaceId || 'DEFAULT') === workspaceId);
});

ipcMain.handle('db-create-ticket', async (_event, ticket: Ticket) => {
  const ticketWithWorkspace: Ticket = {
    ...ticket,
    workspaceId: db.data.settings.activeWorkspaceId,
  };
  db.data.tickets.push(ticketWithWorkspace);
  await db.write();

  await evaluateAutomationRules('TICKET_CREATED', ticketWithWorkspace);
  if (ticketWithWorkspace.sentiment === 'Frustrated') {
    await evaluateAutomationRules('USER_SENTIMENT_NEGATIVE', ticketWithWorkspace);
  }

  return db.data.tickets.find((t) => t.id === ticketWithWorkspace.id) || ticketWithWorkspace;
});

ipcMain.handle('db-update-ticket-status', async (_event, id: string, status: TicketStatus) => {
  const ticket = db.data.tickets.find((t) => t.id === id);
  if (!ticket) throw new Error('Ticket not found');
  ticket.status = status;
  await db.write();
  return ticket;
});

ipcMain.handle('db-update-ticket', async (_event, updatedTicket: Ticket) => {
  const index = db.data.tickets.findIndex((t) => t.id === updatedTicket.id);
  if (index === -1) throw new Error('Ticket not found');

  const previousStatus = db.data.tickets[index].status;
  db.data.tickets[index] = updatedTicket;
  await db.write();

  const resolvedStatuses = [
    TicketStatus.RESOLVED,
    TicketStatus.AI_RESOLVED,
    TicketStatus.SELF_HEALED,
  ];
  if (
    resolvedStatuses.includes(updatedTicket.status) &&
    !resolvedStatuses.includes(previousStatus)
  ) {
    void triggerPassiveKbGeneration(updatedTicket);
  }

  return updatedTicket;
});

ipcMain.handle('db-get-ticket-by-id', (_event, ticketId: string) => {
  return db.data.tickets.find((t) => t.id === ticketId);
});

ipcMain.handle('db-get-solutions', () => {
  const workspaceId = db.data.settings.activeWorkspaceId;
  return db.data.solutions.filter((s) => (s.workspaceId || 'DEFAULT') === workspaceId);
});

ipcMain.handle('db-create-solution', async (_event, solution: Omit<Solution, 'id'>) => {
  const newSolution: Solution = {
    ...solution,
    actions: solution.actions || [],
    id: `SOL-${Math.random().toString(36).slice(2, 11).toUpperCase()}`,
    workspaceId: db.data.settings.activeWorkspaceId,
  };
  db.data.solutions.push(newSolution);
  await db.write();
  return newSolution;
});

ipcMain.handle('db-find-solutions', (_event, problemDescription: string) => {
  const workspaceId = db.data.settings.activeWorkspaceId;
  const searchTerms = (problemDescription || '')
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length > 2);
  if (searchTerms.length === 0) return [];

  return db.data.solutions
    .filter((s) => (s.workspaceId || 'DEFAULT') === workspaceId)
    .filter((solution) => {
      const hay = `${solution.problemDescription} ${(solution.tags || []).join(' ')}`.toLowerCase();
      return searchTerms.some((term) => hay.includes(term));
    });
});

ipcMain.handle('db-upsert-remote-session', async (_event, session: RemoteSession) => {
  const index = db.data.remoteSessions.findIndex((s) => s.ticketId === session.ticketId);
  const next = { ...session, updatedAt: new Date().toISOString() };
  if (index !== -1) {
    db.data.remoteSessions[index] = { ...db.data.remoteSessions[index], ...next };
  } else {
    db.data.remoteSessions.push(next);
  }
  await db.write();
  return next;
});

ipcMain.handle('db-get-remote-session', (_event, ticketId: string) => {
  return db.data.remoteSessions.find((s) => s.ticketId === ticketId);
});

ipcMain.handle('db-delete-remote-session', async (_event, ticketId: string) => {
  db.data.remoteSessions = db.data.remoteSessions.filter((s) => s.ticketId !== ticketId);
  await db.write();
});

ipcMain.handle('db-get-automation-rules', () => {
  return db.data.automationRules.filter(
    (r) => r.workspaceId === db.data.settings.activeWorkspaceId
  );
});

ipcMain.handle('db-update-automation-rule', async (_event, updatedRule: AutomationRule) => {
  const index = db.data.automationRules.findIndex((r) => r.id === updatedRule.id);
  if (index === -1) throw new Error('Rule not found');
  db.data.automationRules[index] = updatedRule;
  await db.write();
  return updatedRule;
});

ipcMain.handle(
  'db-create-automation-rule',
  async (_event, rule: Omit<AutomationRule, 'id' | 'executionCount'>) => {
    const newRule: AutomationRule = {
      ...rule,
      id: `rule-${Math.random().toString(36).slice(2, 11)}`,
      workspaceId: db.data.settings.activeWorkspaceId,
      executionCount: 0,
    };
    db.data.automationRules.push(newRule);
    await db.write();
    return newRule;
  }
);

ipcMain.handle('db-delete-automation-rule', async (_event, id: string) => {
  db.data.automationRules = db.data.automationRules.filter((r) => r.id !== id);
  await db.write();
  return true;
});

ipcMain.handle('db-get-settings', () => getClientSettings());

ipcMain.handle('db-update-settings', async (_event, payload: UpdateSettingsPayload) => {
  const { geminiApiKey, ...safeFields } = payload;

  if (typeof geminiApiKey === 'string' && geminiApiKey.trim().length > 0) {
    const rawKey = geminiApiKey.trim();
    initializeGeminiClient(rawKey);
    db.data.settings.geminiApiKeyEncrypted = encryptSecret(rawKey);
    delete (db.data.settings as any).geminiApiKey;
  }

  db.data.settings = {
    ...db.data.settings,
    ...safeFields,
  };
  await db.write();

  if (safeFields.autoLaunch !== undefined) {
    app.setLoginItemSettings({
      openAtLogin: safeFields.autoLaunch,
      path: app.getPath('exe'),
    });
  }

  return getClientSettings();
});

ipcMain.handle('export-support-bundle', async () => {
  const { filePath } = await dialog.showSaveDialog({
    title: 'Export Support Bundle',
    defaultPath: path.join(
      app.getPath('downloads'),
      `fixdesk-support-${new Date().toISOString().split('T')[0]}.json`
    ),
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });

  if (!filePath) return false;

  const diagnostics = await si.osInfo();
  const bundle = {
    exportedAt: new Date().toISOString(),
    diagnostics,
    // Strip all secrets/keys from exported bundles
    settings: getClientSettings(),
    tickets: db.data.tickets,
    solutions: db.data.solutions,
  };
  fs.writeFileSync(filePath, JSON.stringify(bundle, null, 2), 'utf-8');
  return true;
});

ipcMain.handle('ai-analyze-support-bundle', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: 'Select Support Bundle for AI Analysis',
    filters: [{ name: 'JSON', extensions: ['json'] }],
    properties: ['openFile'],
  });

  if (canceled || filePaths.length === 0) return null;

  const bundleContent = fs.readFileSync(filePaths[0], 'utf-8');
  const model = getGeminiModel();
  const prompt = `
    You are an Enterprise IT Systems Analyst. Analyze this FixDesk AI Support Bundle.
    Provide:
    1. Pattern Recognition
    2. Resolution Efficiency
    3. AIOps Health Score (0-100)
    4. Strategic Recommendations (3 high-impact actions)

    BUNDLE DATA (truncated): ${scrubPII(bundleContent.slice(0, 30000))}

    Respond in concise Markdown.
  `;
  const result = await model.generateContent(prompt);
  return {
    analysis: result.response.text(),
    fileName: path.basename(filePaths[0]),
  };
});

ipcMain.handle('db-generate-mock-data', async () => {
  const statuses: TicketStatus[] = [
    TicketStatus.NEW,
    TicketStatus.IN_PROGRESS,
    TicketStatus.RESOLVED,
    TicketStatus.NEEDS_ATTENTION,
    TicketStatus.AI_RESOLVED,
  ];
  const priorities: Array<'Low' | 'Medium' | 'High'> = ['Low', 'Medium', 'High'];
  const sentiments: Array<'Frustrated' | 'Neutral' | 'Positive'> = [
    'Frustrated',
    'Neutral',
    'Positive',
  ];
  const issues = ['VPN', 'Email', 'Hardware', 'Software', 'Network'];
  const users = ['Jane Doe', 'John Smith', 'Robert Brown', 'Emily Davis'];

  const mockTickets: Ticket[] = [];
  const now = Date.now();

  for (let i = 0; i < 50; i++) {
    const createdAt = new Date(now - Math.random() * 30 * 24 * 60 * 60 * 1000).toISOString();
    const issue = issues[Math.floor(Math.random() * issues.length)];
    const status = statuses[Math.floor(Math.random() * statuses.length)];

    const ticket: Ticket = {
      id: `TICK-MOCK-${Date.now().toString(36).toUpperCase()}-${i}`,
      workspaceId: db.data.settings.activeWorkspaceId,
      title: `${issue}: Sample issue ${i + 1}`,
      description: `Generated sample ticket for testing ${issue} troubleshooting workflows.`,
      category: issue,
      status,
      priority: priorities[Math.floor(Math.random() * priorities.length)],
      sentiment: sentiments[Math.floor(Math.random() * sentiments.length)],
      reportedBy: users[Math.floor(Math.random() * users.length)],
      createdAt,
      activities: [
        {
          id: `A-${i}-1`,
          timestamp: createdAt,
          type: 'note',
          message: 'Ticket created by sample data generator.',
          user: 'System',
        },
      ],
    };

    if (status === TicketStatus.RESOLVED || status === TicketStatus.AI_RESOLVED) {
      const resTime = new Date(
        new Date(createdAt).getTime() + Math.random() * 24 * 60 * 60 * 1000
      ).toISOString();
      ticket.resolution = 'Resolved via standard diagnostic procedure.';
      ticket.activities?.push({
        id: `A-${i}-2`,
        timestamp: resTime,
        type: 'resolution',
        message: 'Issue resolved.',
        user: status === TicketStatus.AI_RESOLVED ? 'FixDesk AI' : 'IT Admin',
      });
    }

    mockTickets.push(ticket);
  }

  db.data.tickets = [...db.data.tickets, ...mockTickets];
  await db.write();
  return true;
});

ipcMain.handle('execute-command', async (_event, commands: string[]) => {
  const results = { stdout: '', stderr: '' };
  for (const command of commands) {
    const res = await runSafeCommand(command);
    if (res.stdout) results.stdout += `${res.stdout}\n`;
    if (res.stderr) results.stderr += `${res.stderr}\n`;
    await recordAuditLog(command, res.outcome, res.reason);
    if (res.outcome !== 'Success') break;
  }
  return {
    stdout: results.stdout.trim(),
    stderr: results.stderr.trim(),
  };
});

ipcMain.handle('db-get-audit-logs', () => {
  return db.data.auditLogs.slice(-100).reverse();
});

ipcMain.handle('export-audit-report', async (_event, format: 'json' | 'csv' = 'json') => {
  const isCsv = format === 'csv';
  const { filePath } = await dialog.showSaveDialog({
    title: `Export Command Audit Log (${format.toUpperCase()})`,
    defaultPath: path.join(
      app.getPath('downloads'),
      `fixdesk-audit-${new Date().toISOString().split('T')[0]}.${isCsv ? 'csv' : 'json'}`
    ),
    filters: [{ name: format.toUpperCase(), extensions: [isCsv ? 'csv' : 'json'] }],
  });

  if (!filePath) return false;

  if (isCsv) {
    const header = 'Timestamp,Operator,Command,Outcome,Reason\n';
    const rows = db.data.auditLogs
      .map(
        (log) =>
          `"${log.timestamp}","${log.user.replace(/"/g, '""')}","${log.command.replace(
            /"/g,
            '""'
          )}","${log.outcome}","${(log.reason || '').replace(/"/g, '""')}"`
      )
      .join('\n');
    fs.writeFileSync(filePath, header + rows, 'utf-8');
    return true;
  }

  const report = {
    exportedAt: new Date().toISOString(),
    exportedBy: db.data.settings.userName,
    workspaceId: db.data.settings.activeWorkspaceId,
    auditLogs: db.data.auditLogs,
    policies: {
      aiOpsMode: db.data.settings.aiOpsPolicy,
      platform: process.platform,
      commandAllowlist: getAllowedCommands(process.platform),
    },
  };
  fs.writeFileSync(filePath, JSON.stringify(report, null, 2), 'utf-8');
  return true;
});

ipcMain.handle('get-system-diagnostics', async () => {
  try {
    const [osInfo, mem, cpu] = await Promise.all([si.osInfo(), si.mem(), si.cpu()]);
    const time = si.time();
    return {
      platform: osInfo.platform,
      distro: osInfo.distro,
      release: osInfo.release,
      arch: osInfo.arch,
      totalMemory: `${Math.round(mem.total / 1024 ** 3)} GB`,
      freeMemory: `${Math.round(mem.free / 1024 ** 3)} GB`,
      cpuModel: `${cpu.manufacturer} ${cpu.brand}`.trim(),
      uptime: `${Math.round(time.uptime / 3600)} hours`,
      timestamp: new Date().toISOString(),
    };
  } catch (error) {
    console.error('Diagnostic error:', error);
    return { error: 'Failed to gather diagnostics' };
  }
});

ipcMain.handle('get-system-metrics', async () => {
  try {
    const [cpu, mem, disk] = await Promise.all([si.currentLoad(), si.mem(), si.fsSize()]);
    return {
      cpuUsage: Math.round(cpu.currentLoad || 0),
      memUsage: mem.total > 0 ? Math.round((mem.active / mem.total) * 100) : 0,
      diskUsage: Math.round(disk[0]?.use || 0),
    };
  } catch (error) {
    console.error('Metrics error:', error);
    return { cpuUsage: 0, memUsage: 0, diskUsage: 0 };
  }
});

// --- AI Handlers ---

ipcMain.handle('ai-categorize-prioritize', async (_event, { title, description }) => {
  try {
    const model = getGeminiModel({ json: true });
    const prompt = `
      Analyze this IT support request:
      1. Determine priority (Low, Medium, High).
      2. Identify a short category (e.g., VPN, Software, Hardware, Network, Account, Email).
      3. Analyze user sentiment (Frustrated, Neutral, Positive).

      TITLE: ${title}
      DESCRIPTION: ${description}

      Respond with JSON: { "priority": "Low" | "Medium" | "High", "category": "string", "sentiment": "Frustrated" | "Neutral" | "Positive" }
    `;
    const result = await model.generateContent(prompt);
    return parseJsonResponse(result.response.text());
  } catch (error) {
    console.error('[AI] categorize-prioritize error:', error);
    return { priority: 'Medium', category: 'General', sentiment: 'Neutral' };
  }
});

ipcMain.handle('ai-chat', async (_event, { message, history, screenshot }) => {
  try {
    const model = getGeminiModel({
      systemInstruction:
        'You are a helpful IT Support Assistant for FixDesk AI. Help users troubleshoot technical issues concisely. If you cannot solve the issue, advise them to create a support ticket.',
    });

    const contents: any[] = [];
    if (Array.isArray(history)) {
      contents.push(...history);
    }

    const userParts: any[] = [{ text: message }];
    if (screenshot && typeof screenshot === 'string') {
      const base64Data = screenshot.includes(',') ? screenshot.split(',')[1] : screenshot;
      userParts.push({
        inlineData: {
          mimeType: 'image/png',
          data: base64Data,
        },
      });
    }

    contents.push({ role: 'user', parts: userParts });
    const result = await model.generateContent({ contents });
    return result.response.text();
  } catch (error: any) {
    console.error('[AI] chat error:', error);
    return `AI Error: ${error?.message || 'Unable to complete request.'}`;
  }
});

ipcMain.handle('ai-ask-about-ticket', async (_event, { ticket, question }) => {
  try {
    const model = getGeminiModel();
    const prompt = `
      You are an IT support assistant. Answer the question about this ticket.

      DIAGNOSTIC DATA:
      ${(ticket.logs || []).filter((l: string) => l.startsWith('System Diagnostics')).join('\n')}

      TICKET CONTEXT:
      ${JSON.stringify(ticket)}

      QUESTION: ${question}
    `;
    const result = await model.generateContent(prompt);
    return result.response.text();
  } catch (error: any) {
    if (error?.message?.includes('429')) return 'AI Error: Rate limit exceeded. Please wait a moment.';
    return `AI Error: ${error?.message || 'Unknown error occurred.'}`;
  }
});

ipcMain.handle('ai-draft-response', async (_event, ticket) => {
  try {
    const model = getGeminiModel();
    const prompt = `Draft a clear, professional IT support response for this ticket:\n${JSON.stringify(ticket)}`;
    const result = await model.generateContent(prompt);
    return result.response.text();
  } catch (error: any) {
    if (error?.message?.includes('429')) return 'AI Error: Rate limit exceeded.';
    return `AI Error: ${error?.message || 'Failed to draft response.'}`;
  }
});

ipcMain.handle('ai-summarize-ticket', async (_event, ticket) => {
  try {
    const model = getGeminiModel();
    const prompt = `Summarize this IT ticket in 3 concise sentences:\n${JSON.stringify(ticket)}`;
    const result = await model.generateContent(prompt);
    return result.response.text();
  } catch (error: any) {
    return `AI Error: ${error?.message || 'Failed to summarize ticket.'}`;
  }
});

ipcMain.handle('ai-generate-kb-article', async (_event, ticket) => {
  try {
    const model = getGeminiModel();
    const prompt = `
      Convert this support ticket into a clean Knowledge Base article in Markdown.
      Include: Problem Summary, Symptoms, and Step-by-Step Resolution.
      TICKET: ${JSON.stringify(ticket)}
    `;
    const result = await model.generateContent(prompt);
    return result.response.text();
  } catch {
    return `## Problem Summary\n${ticket.title}\n\n## Resolution\n${ticket.resolution || 'No resolution details.'}`;
  }
});

ipcMain.handle('ai-get-system-health', async (_event, tickets) => {
  try {
    const model = getGeminiModel({ json: true });
    const prompt = `
      Analyze these IT support tickets and assess overall system health.
      TICKETS: ${JSON.stringify(tickets.slice(0, 50))}

      Respond with ONLY JSON:
      {
        "status": "Healthy" | "Warning" | "Critical",
        "summary": "1-2 sentence overall summary",
        "risks": ["2-3 key risk areas"]
      }
    `;
    const result = await model.generateContent(prompt);
    return parseJsonResponse(result.response.text());
  } catch {
    return {
      status: 'Healthy',
      summary: genAI
        ? 'System operational.'
        : 'Configure a Gemini API key in Settings to enable AI health assessments.',
      risks: [],
    };
  }
});

ipcMain.handle('ai-root-cause-analysis', async (_event, ticket) => {
  try {
    const model = getGeminiModel();
    const prompt = `
      Perform a technical root cause analysis (RCA) for this IT ticket in Markdown:
      - Root Cause Hypothesis
      - Technical Mechanism
      - Long-term Prevention
      - Confidence Level (Low, Medium, or High)

      TICKET: ${JSON.stringify(ticket)}
    `;
    const result = await model.generateContent(prompt);
    return result.response.text();
  } catch (error: any) {
    return `AI Error: ${error?.message || 'Failed to perform root cause analysis.'}`;
  }
});

ipcMain.handle('ai-parse-search-query', async (_event, query: string) => {
  try {
    const model = getGeminiModel({ json: true });
    const prompt = `
      Parse this natural language IT ticket search query into structured filter criteria.
      QUERY: "${query}"

      Respond with ONLY JSON:
      {
        "status": "New" | "In Progress" | "Resolved" | "AI Resolved" | "Needs Attention" | "Self-Healed" | null,
        "priority": "Low" | "Medium" | "High" | null,
        "category": "string" | null,
        "timeRange": "24h" | "7d" | "30d" | null,
        "keyword": "string" | null
      }
    `;
    const result = await model.generateContent(prompt);
    return parseJsonResponse(result.response.text());
  } catch {
    return { status: null, priority: null, category: null, timeRange: null, keyword: query };
  }
});

ipcMain.handle('ai-semantic-search-kb', async (_event, { query, solutions }) => {
  try {
    const model = getGeminiModel({ json: true });
    const context = solutions.map((s: Solution) => ({ id: s.id, problem: s.problemDescription }));
    const prompt = `
      Rank these IT Knowledge Base solutions by relevance to the query.
      QUERY: "${query}"
      SOLUTIONS: ${JSON.stringify(context)}

      Respond with ONLY a JSON array of solution IDs: ["id1", "id2"]
    `;
    const result = await model.generateContent(prompt);
    const rankedIds = parseJsonResponse<string[]>(result.response.text());
    return rankedIds
      .map((id) => solutions.find((s: Solution) => s.id === id))
      .filter(Boolean);
  } catch {
    return solutions;
  }
});

ipcMain.handle('ai-start-conversation', async (_event, { videoBase64, prompt, history }) => {
  try {
    const model = getGeminiModel({ json: true });
    const allowed = getAllowedCommands(process.platform);
    const systemPrompt = `
      You are an IT Support Engineer on platform "${process.platform}".
      Analyze the user's issue description, conversation history, and optional screen recording.
      Determine whether you have enough information to diagnose and propose a fix.

      If YES:
      {
        "type": "analysis",
        "data": {
          "title": "Short descriptive title",
          "description": "Clear explanation of the problem",
          "resolution": "Step-by-step fix instructions or null",
          "status": "New",
          "priority": "Low" | "Medium" | "High",
          "sentiment": "Frustrated" | "Neutral" | "Positive",
          "suggestedScript": ["optional diagnostic commands from: ${allowed.join(', ')}"]
        }
      }

      If NO (need clarification):
      {
        "type": "question",
        "question": "One specific clarifying question"
      }
    `;

    const historyText = Array.isArray(history) && history.length > 0
      ? `\nCONVERSATION HISTORY:\n${history
          .map((h: { role: string; text: string }) => `${h.role.toUpperCase()}: ${h.text}`)
          .join('\n')}`
      : '';

    const parts: any[] = [
      { text: systemPrompt },
      { text: `USER DESCRIPTION: ${prompt}${historyText}` },
    ];

    if (videoBase64 && typeof videoBase64 === 'string') {
      // Guard against exceeding inline base64 payload limits (~15MB raw)
      if (videoBase64.length <= 20_000_000) {
        parts.push({
          inlineData: { mimeType: 'video/webm', data: videoBase64 },
        });
      }
    }

    const result = await model.generateContent({ contents: [{ role: 'user', parts }] });
    return parseJsonResponse(result.response.text());
  } catch (error: any) {
    console.error('[AI] start-conversation error:', error);
    return {
      type: 'error',
      message: error?.message || 'AI analysis failed. You can still submit this ticket manually.',
    };
  }
});

// --- Endpoint Agent Enrollment ---

ipcMain.handle('agent-get-status', () => agentSync.getState());

ipcMain.handle(
  'agent-enroll',
  async (_event, { serverUrl, enrollmentToken }: { serverUrl: string; enrollmentToken: string }) => {
    const enrolled = await agentSync.enroll(serverUrl, enrollmentToken);
    db.data.settings.agentServerUrl = enrolled.serverUrl;
    db.data.settings.agentDeviceId = enrolled.deviceId;
    db.data.settings.agentDeviceTokenEncrypted = encryptSecret(enrolled.deviceToken);
    db.data.settings.agentOrgName = enrolled.organizationName;
    await db.write();
    return agentSync.getState();
  }
);

const inputDriver = createInputDriver(__dirname);

// --- Remote Input Handlers (Rust enigo persistent daemon with explicit consent arming) ---

ipcMain.handle('input-get-status', () => inputDriver.getStatus());

ipcMain.handle('get-displays', () => {
  const primaryId = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((d, idx) => ({
    id: String(d.id),
    index: idx,
    label: d.label || `Monitor ${idx + 1}${d.id === primaryId ? ' (Primary)' : ''}`,
    primary: d.id === primaryId,
    bounds: d.bounds,
    scaleFactor: d.scaleFactor,
  }));
});

ipcMain.handle('set-privacy-curtain', (_event, enabled: boolean) => {
  return setPrivacyCurtainEnabled(Boolean(enabled));
});

// Item #14: Pre-action 1-second click highlight ring on remote employee screen
ipcMain.handle('show-click-preview', (_event, payload: { x: number; y: number; label?: string }) => {
  const primary = screen.getPrimaryDisplay().bounds;
  const px = Math.round(primary.x + Math.max(0, Math.min(1, Number(payload?.x || 0.5))) * primary.width);
  const py = Math.round(primary.y + Math.max(0, Math.min(1, Number(payload?.y || 0.5))) * primary.height);
  const ring = new BrowserWindow({
    x: px - 36,
    y: py - 36,
    width: 72,
    height: 72,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    resizable: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  ring.setIgnoreMouseEvents(true);
  const html = encodeURIComponent(
    `<!doctype html><html><body style="margin:0;background:transparent;display:flex;align-items:center;justify-content:center;width:72px;height:72px;overflow:hidden;">
      <div style="width:52px;height:52px;border-radius:50%;border:3px solid #2563EB;background:rgba(37,99,235,0.18);display:flex;align-items:center;justify-content:center;">
        <div style="width:10px;height:10px;border-radius:50%;background:#2563EB;"></div>
      </div>
    </body></html>`
  );
  void ring.loadURL(`data:text/html;charset=utf-8,${html}`);
  setTimeout(() => {
    if (!ring.isDestroyed()) ring.close();
  }, 1000);
  return { ok: true };
});

// Item #11 + CU 5.0: Live OS Accessibility / UIA Tree + open windows probe via Rust fixdesk-input --ui-tree
ipcMain.handle('get-ui-tree', async () => {
  const binPath = resolveSidecarBinaryPath(__dirname);
  if (!binPath) return { ok: false, windowTitle: '', openWindows: [], elements: [] };
  return new Promise((resolve) => {
    execFile(binPath, ['--ui-tree'], { timeout: 6000, windowsHide: true }, (err, stdout) => {
      if (err || !stdout) {
        resolve({ ok: false, windowTitle: '', openWindows: [], elements: [] });
        return;
      }
      try {
        const parsed = JSON.parse(stdout.trim());
        resolve({
          ok: Boolean(parsed.ok),
          windowTitle: typeof parsed.windowTitle === 'string' ? parsed.windowTitle : '',
          displayBounds: parsed.displayBounds || undefined,
          openWindows: Array.isArray(parsed.openWindows) ? parsed.openWindows : [],
          elements: Array.isArray(parsed.elements) ? parsed.elements : [],
        });
      } catch {
        resolve({ ok: false, windowTitle: '', openWindows: [], elements: [] });
      }
    });
  });
});

// CU 5.0: Zero-dependency native OS OCR probe via Rust fixdesk-input --ocr
ipcMain.handle('get-screen-ocr', async () => {
  const binPath = resolveSidecarBinaryPath(__dirname);
  if (!binPath) return { ok: false, blocks: [] };
  return new Promise((resolve) => {
    execFile(binPath, ['--ocr'], { timeout: 8000, windowsHide: true }, (err, stdout) => {
      if (err || !stdout) {
        resolve({ ok: false, blocks: [] });
        return;
      }
      try {
        const parsed = JSON.parse(stdout.trim());
        resolve({
          ok: Boolean(parsed.ok),
          blocks: Array.isArray(parsed.blocks) ? parsed.blocks : [],
        });
      } catch {
        resolve({ ok: false, blocks: [] });
      }
    });
  });
});

ipcMain.handle('input-set-armed', (_event, armed: boolean) => {
  inputDriver.setArmed(Boolean(armed));
  return inputDriver.getStatus();
});

ipcMain.handle('input-execute', async (_event, action: any) => {
  return inputDriver.execute(action);
});

ipcMain.on('robot-input-action', (_event, action) => {
  if (action && typeof action.type === 'string') {
    void inputDriver.execute(action);
  }
});

ipcMain.on('robot-mouse-move', (_event, coords) => {
  if (coords && typeof coords.x === 'number' && typeof coords.y === 'number') {
    void inputDriver.execute({ type: 'move', x: coords.x, y: coords.y });
  }
});

ipcMain.on('robot-mouse-click', (_event, payload) => {
  void inputDriver.execute({
    type: payload?.button === 'right' ? 'right_click' : 'click',
    x: payload?.x,
    y: payload?.y,
    button: payload?.button,
  });
});

ipcMain.on('robot-key-tap', (_event, payload) => {
  if (typeof payload === 'string') {
    void inputDriver.execute({ type: 'key', key: payload });
  } else if (payload && typeof payload.key === 'string') {
    void inputDriver.execute({
      type: 'key',
      key: payload.key,
      modifiers: Array.isArray(payload.modifiers) ? payload.modifiers : undefined,
    });
  }
});

app.whenReady().then(initDatabase).then(() => {
  createWindow();
  createTray();
  startMonitoring();

  // Global OS Kill Switch: Ctrl+Shift+Escape immediately disarms remote mouse/keyboard input
  try {
    globalShortcut.register('CommandOrControl+Shift+Escape', () => {
      inputDriver.setArmed(false);
      setPrivacyCurtainEnabled(false);
      win?.webContents.send('remote-kill-switch');
    });
  } catch (err) {
    console.warn('[InputDriver] Could not register global kill-switch shortcut:', err);
  }
});

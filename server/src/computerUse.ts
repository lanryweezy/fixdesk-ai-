import { scrubPII } from '../../electron/commandSecurity';
import {
  type AiProviderConfig,
  invokeExternalLlm,
  isExternalProviderReady,
  normalizeAiConfig,
} from './ai';
import { BUILTIN_PLAYBOOKS } from './playbooks';

export type ComputerUseActionType =
  | 'run_playbook'
  | 'click'
  | 'double_click'
  | 'right_click'
  | 'drag'
  | 'type'
  | 'key'
  | 'hotkey'
  | 'scroll'
  | 'wait'
  | 'done'
  | 'escalate';

export type ComputerUseRiskLevel = 'low' | 'medium' | 'high';

export interface NormalizedCropBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ComputerUseStepHistoryEntry {
  action: string;
  targetLabel?: string;
  x?: number;
  y?: number;
  text?: string;
  key?: string;
  modifiers?: string[];
  screenDiffPct?: number;
  decision?: 'approved' | 'auto_approved' | 'rejected' | 'aborted';
  reasoning?: string;
}

export interface ComputerUseProposal {
  action: ComputerUseActionType;
  requiresApproval: true;
  autoApproveEligible: boolean;
  riskLevel: ComputerUseRiskLevel;
  safetyReason: string;
  blockedBySafety?: boolean;
  confidence: number;
  reasoning: string;
  targetLabel?: string;
  expectedOutcome?: string;
  playbookId?: string;
  x?: number;
  y?: number;
  fromX?: number;
  fromY?: number;
  text?: string;
  pressEnter?: boolean;
  key?: string;
  modifiers?: Array<'ctrl' | 'shift' | 'alt' | 'meta'>;
  scrollDeltaY?: number;
  scrollDeltaX?: number;
  waitMs?: number;
  needsZoomRefine?: boolean;
  zoomBox?: NormalizedCropBox;
  alternativeShortcut?: string;
  stuckWarning?: string;
  providerUsed: string;
}

export interface ComputerUseRefineResult {
  x: number;
  y: number;
  localX: number;
  localY: number;
  confidence: number;
  reasoning: string;
  refinedByVision: boolean;
}

const DESTRUCTIVE_TEXT_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\brm\s+-[a-z]*r[a-z]*f\b/i, reason: 'Recursive force-delete command blocked by safety policy.' },
  { re: /\bformat\s+[a-z]:/i, reason: 'Disk format command blocked by safety policy.' },
  { re: /\bdel\s+\/[fqs]/i, reason: 'Force file deletion command blocked by safety policy.' },
  { re: /\brmdir\s+\/s/i, reason: 'Recursive directory deletion blocked by safety policy.' },
  { re: /\bdiskpart\b/i, reason: 'Disk partition utility blocked by safety policy.' },
  { re: /\bcipher\s+\/w/i, reason: 'Drive wipe command blocked by safety policy.' },
  { re: /\breg\s+delete\b/i, reason: 'Registry deletion command blocked by safety policy.' },
  { re: /\bnet\s+user\b.*\/add/i, reason: 'Unauthorized user creation blocked by safety policy.' },
  { re: /\bbcdedit\b/i, reason: 'Boot configuration edit blocked by safety policy.' },
  { re: /\bpowershell\b.*-enc(odedcommand)?\b/i, reason: 'Encoded PowerShell payload blocked by safety policy.' },
  { re: /\bmkfs\./i, reason: 'Filesystem format command blocked by safety policy.' },
  { re: /\bdd\s+if=/i, reason: 'Raw block device write blocked by safety policy.' },
];

const HIGH_RISK_SEMANTIC_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\b(password|passcode|pin|secret|api[_\s-]?key|token|credential|mfa|2fa|otp)\b/i, reason: 'Involves credentials or authentication data.' },
  { re: /\b(uac|user account control|run as administrator|elevate|sudo|admin consent)\b/i, reason: 'Involves OS privilege elevation or UAC prompt.' },
  { re: /\b(registry|regedit|bios|uefi|bitlocker|recovery key|partition|format|wipe|factory reset)\b/i, reason: 'Involves critical system configuration or data loss risk.' },
  { re: /\b(uninstall|delete|remove permanently|empty recycle|disable firewall|disable defender|antivirus)\b/i, reason: 'Involves destructive removal or disabling security controls.' },
  { re: /\b(send email|submit payment|transfer|wire|purchase|checkout|approve invoice)\b/i, reason: 'Involves external communication or financial commitment.' },
];

const MEDIUM_RISK_SEMANTIC_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\b(restart|reboot|kill|end task|stop service|disconnect|reconnect|toggle|apply|save|change)\b/i, reason: 'Modifies active service, connection, or system state.' },
];

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(n) ? n : 0.5));
}

export function computeZoomCropBox(x: number, y: number, zoomFactor = 2.5): NormalizedCropBox {
  const clampedFactor = Math.max(1.5, Math.min(5, zoomFactor));
  const width = Number((1 / clampedFactor).toFixed(4));
  const height = Number((1 / clampedFactor).toFixed(4));
  const cx = clamp01(x);
  const cy = clamp01(y);
  const left = Math.max(0, Math.min(1 - width, cx - width / 2));
  const top = Math.max(0, Math.min(1 - height, cy - height / 2));
  return {
    x: Number(left.toFixed(4)),
    y: Number(top.toFixed(4)),
    width,
    height,
  };
}

export function projectLocalCropToGlobal(
  localX: number,
  localY: number,
  cropBox: NormalizedCropBox
): { x: number; y: number } {
  const lx = clamp01(localX);
  const ly = clamp01(localY);
  const gx = clamp01(cropBox.x + lx * cropBox.width);
  const gy = clamp01(cropBox.y + ly * cropBox.height);
  return {
    x: Number(gx.toFixed(4)),
    y: Number(gy.toFixed(4)),
  };
}

export function detectStuckTrajectory(history: ComputerUseStepHistoryEntry[]): {
  isStuck: boolean;
  warning?: string;
} {
  if (!Array.isArray(history) || history.length === 0) {
    return { isStuck: false };
  }

  if (history.length >= 10) {
    return {
      isStuck: true,
      warning: `Reached ${history.length} steps without finishing. Consider running an OS playbook or escalating to manual technician control.`,
    };
  }

  if (history.length >= 2) {
    const prev = history[history.length - 2];
    const last = history[history.length - 1];
    const bothSpatial =
      typeof prev.x === 'number' &&
      typeof prev.y === 'number' &&
      typeof last.x === 'number' &&
      typeof last.y === 'number';

    if (bothSpatial && prev.action === last.action) {
      const dist = Math.hypot((prev.x || 0) - (last.x || 0), (prev.y || 0) - (last.y || 0));
      const noVisualDelta =
        typeof last.screenDiffPct === 'number' && last.screenDiffPct < 1.2;
      if (dist <= 0.035 && noVisualDelta) {
        return {
          isStuck: true,
          warning: `Repeated ${last.action} near (${last.x!.toFixed(2)}, ${last.y!.toFixed(
            2
          )}) produced only ${last.screenDiffPct!.toFixed(
            1
          )}% visual change. Use 2.5x Zoom Refine, try a keyboard shortcut, or escalate.`,
        };
      }
    }
  }

  if (history.length >= 3) {
    const tail = history.slice(-3);
    const allSameAction = tail.every((s) => s.action === tail[0].action);
    const allLowDiff = tail.every(
      (s) => typeof s.screenDiffPct === 'number' && s.screenDiffPct < 1.0
    );
    if (allSameAction && allLowDiff) {
      return {
        isStuck: true,
        warning: `Last 3 "${tail[0].action}" steps caused under 1% screen change. UI may be unresponsive or elevated (UAC).`,
      };
    }
  }

  return { isStuck: false };
}

export function assessComputerUseRisk(
  draft: Omit<
    ComputerUseProposal,
    'requiresApproval' | 'autoApproveEligible' | 'riskLevel' | 'safetyReason' | 'blockedBySafety'
  >
): ComputerUseProposal {
  const combinedText = [
    draft.text || '',
    draft.targetLabel || '',
    draft.reasoning || '',
    draft.expectedOutcome || '',
  ].join(' ');

  // 1. Hard-block destructive shell/OS payloads
  if (draft.text) {
    for (const rule of DESTRUCTIVE_TEXT_PATTERNS) {
      if (rule.re.test(draft.text)) {
        return {
          ...draft,
          action: 'escalate',
          text: undefined,
          requiresApproval: true,
          autoApproveEligible: false,
          riskLevel: 'high',
          blockedBySafety: true,
          safetyReason: rule.reason,
          reasoning: `Safety Policy Blocked Action: ${rule.reason} Handing control to human IT technician.`,
          confidence: 1.0,
        };
      }
    }
  }

  // 2. Check dangerous hotkeys
  const modsLower = (draft.modifiers || []).map((m) => m.toLowerCase());
  const keyLower = (draft.key || '').toLowerCase();
  if (
    (draft.action === 'hotkey' || draft.action === 'key') &&
    ((modsLower.includes('alt') && keyLower === 'f4') ||
      (modsLower.includes('shift') && (keyLower === 'delete' || keyLower === 'del')) ||
      (modsLower.includes('ctrl') && modsLower.includes('alt') && (keyLower === 'delete' || keyLower === 'del')))
  ) {
    return {
      ...draft,
      requiresApproval: true,
      autoApproveEligible: false,
      riskLevel: 'high',
      safetyReason: `System-level shortcut (${[...modsLower, keyLower].join('+')}) requires explicit human confirmation.`,
    };
  }

  // 3. Semantic high-risk check
  for (const rule of HIGH_RISK_SEMANTIC_PATTERNS) {
    if (rule.re.test(combinedText)) {
      return {
        ...draft,
        requiresApproval: true,
        autoApproveEligible: false,
        riskLevel: 'high',
        safetyReason: rule.reason,
      };
    }
  }

  // 4. Medium-risk actions (state-mutating)
  if (draft.action === 'type' || draft.action === 'drag' || draft.action === 'run_playbook') {
    return {
      ...draft,
      requiresApproval: true,
      autoApproveEligible: false,
      riskLevel: 'medium',
      safetyReason:
        draft.action === 'type'
          ? 'Text entry onto remote machine requires review.'
          : draft.action === 'run_playbook'
          ? 'Executing an OS remediation playbook modifies endpoint state.'
          : 'Drag interaction modifies remote UI layout or files.',
    };
  }

  for (const rule of MEDIUM_RISK_SEMANTIC_PATTERNS) {
    if (rule.re.test(combinedText)) {
      return {
        ...draft,
        requiresApproval: true,
        autoApproveEligible: false,
        riskLevel: 'medium',
        safetyReason: rule.reason,
      };
    }
  }

  // 5. Low-risk read-only navigation / observation
  const isTerminalAction = draft.action === 'done' || draft.action === 'escalate';
  const lowRiskAutoEligible =
    !isTerminalAction &&
    !draft.stuckWarning &&
    draft.confidence >= 0.72 &&
    ['scroll', 'wait', 'click', 'double_click', 'right_click', 'key', 'hotkey'].includes(draft.action);

  return {
    ...draft,
    requiresApproval: true,
    autoApproveEligible: lowRiskAutoEligible,
    riskLevel: 'low',
    safetyReason: isTerminalAction
      ? 'Session milestone — no input executed.'
      : 'Non-destructive UI navigation or inspection.',
  };
}

function planBuiltinComputerUseStep(params: {
  goal: string;
  platform: string;
  previousSteps: string[];
  stepHistory: ComputerUseStepHistoryEntry[];
  stuckWarning?: string;
}): ComputerUseProposal {
  const g = params.goal.toLowerCase();
  const isMac = params.platform === 'darwin';
  const alreadyRanPlaybook = (id: string) =>
    params.stepHistory.some((s) => s.action === 'run_playbook' && (s.targetLabel || s.reasoning || '').includes(id)) ||
    params.previousSteps.some((s) => s.includes(id));

  if (params.stuckWarning) {
    return assessComputerUseRisk({
      action: 'escalate',
      confidence: 0.9,
      reasoning: `${params.stuckWarning} Switch to manual technician control or connect a Vision LLM (OpenAI GPT-4o, Claude Sonnet, Gemini 2.5, or Ollama Qwen2.5-VL) for visual recovery.`,
      stuckWarning: params.stuckWarning,
      providerUsed: 'builtin',
    });
  }

  // Deterministic OS playbooks ALWAYS beat fragile GUI clicks when applicable
  if ((g.includes('dns') || g.includes('cache') || g.includes('resolve') || g.includes('website won')) && !alreadyRanPlaybook('pb-dns-repair')) {
    return assessComputerUseRisk({
      action: 'run_playbook',
      playbookId: 'pb-dns-repair',
      targetLabel: 'DNS Flush & Connectivity Repair Playbook',
      expectedOutcome: 'Flushes stale OS DNS cache and validates outbound internet + DNS resolution without GUI clicks.',
      confidence: 0.94,
      reasoning: 'Deterministic OS DNS Repair playbook resolves DNS/connectivity issues 10x faster and more reliably than clicking through network control panels.',
      providerUsed: 'builtin',
    });
  }

  if ((g.includes('vpn') || g.includes('wifi') || g.includes('wi-fi') || g.includes('network') || g.includes('internet')) && !alreadyRanPlaybook('pb-net-diag')) {
    return assessComputerUseRisk({
      action: 'run_playbook',
      playbookId: 'pb-net-diag',
      targetLabel: 'Network & DNS Diagnostic Playbook',
      expectedOutcome: 'Captures IP, routing table, and gateway latency so the technician can pinpoint VPN/Wi-Fi failure.',
      confidence: 0.92,
      reasoning: 'Run the deterministic Network & DNS Diagnostic playbook first before altering VPN or adapter settings in the GUI.',
      providerUsed: 'builtin',
    });
  }

  if ((g.includes('print') || g.includes('spooler') || g.includes('queue')) && !alreadyRanPlaybook('pb-printer-spooler')) {
    return assessComputerUseRisk({
      action: 'run_playbook',
      playbookId: 'pb-printer-spooler',
      targetLabel: 'Printer Spooler & Queue Check Playbook',
      expectedOutcome: 'Inspects print spooler service health and stuck jobs.',
      confidence: 0.93,
      reasoning: 'Run the deterministic Printer Spooler Check playbook to inspect stuck jobs before opening Devices & Printers.',
      providerUsed: 'builtin',
    });
  }

  if ((g.includes('slow') || g.includes('freeze') || g.includes('lag') || g.includes('cpu') || g.includes('memory') || g.includes('ram') || g.includes('disk'))) {
    if (!alreadyRanPlaybook('pb-sys-health')) {
      return assessComputerUseRisk({
        action: 'run_playbook',
        playbookId: 'pb-sys-health',
        targetLabel: 'System Health & Process Snapshot Playbook',
        expectedOutcome: 'Returns top CPU/RAM consumers, disk pressure, and uptime.',
        confidence: 0.92,
        reasoning: 'Capture a deterministic OS process and memory snapshot first to spot runaway processes.',
        alternativeShortcut: isMac ? 'Cmd+Space -> Activity Monitor' : 'Ctrl+Shift+Esc',
        providerUsed: 'builtin',
      });
    }
    return assessComputerUseRisk({
      action: 'hotkey',
      modifiers: isMac ? ['meta'] : ['ctrl', 'shift'],
      key: isMac ? 'Space' : 'Escape',
      targetLabel: isMac ? 'Spotlight (Activity Monitor)' : 'Windows Task Manager',
      expectedOutcome: isMac ? 'Opens Spotlight to launch Activity Monitor.' : 'Opens Task Manager directly to inspect live CPU/RAM usage.',
      confidence: 0.88,
      reasoning: 'System snapshot already ran. Opening Task Manager via OS shortcut avoids hunting through taskbar menus.',
      providerUsed: 'builtin',
    });
  }

  if ((g.includes('update') || g.includes('patch') || g.includes('version')) && !alreadyRanPlaybook('pb-patch-audit')) {
    return assessComputerUseRisk({
      action: 'run_playbook',
      playbookId: 'pb-patch-audit',
      targetLabel: 'OS Build & Patch Inventory Audit',
      expectedOutcome: 'Lists OS build version and recent security hotfixes.',
      confidence: 0.91,
      reasoning: 'Run the deterministic OS Patch Inventory playbook before opening Windows/macOS Update UI.',
      providerUsed: 'builtin',
    });
  }

  if ((g.includes('software') || g.includes('install') || g.includes('app list') || g.includes('inventory')) && !alreadyRanPlaybook('pb-software-inventory')) {
    return assessComputerUseRisk({
      action: 'run_playbook',
      playbookId: 'pb-software-inventory',
      targetLabel: 'Installed Software & Services Audit',
      expectedOutcome: 'Enumerates installed applications and active background services.',
      confidence: 0.9,
      reasoning: 'Run the Software Inventory playbook directly instead of manually scrolling through Add/Remove Programs.',
      providerUsed: 'builtin',
    });
  }

  if (g.includes('sound') || g.includes('audio') || g.includes('mic') || g.includes('speaker') || g.includes('display') || g.includes('monitor') || g.includes('settings') || g.includes('bluetooth')) {
    if (params.stepHistory.length === 0) {
      return assessComputerUseRisk({
        action: 'hotkey',
        modifiers: isMac ? ['meta'] : ['meta'],
        key: isMac ? 'Space' : 'i',
        targetLabel: isMac ? 'macOS Spotlight' : 'Windows Settings (Win+I)',
        expectedOutcome: isMac ? 'Opens Spotlight to jump to System Settings.' : 'Opens Windows Settings directly.',
        confidence: 0.85,
        reasoning: `Using native OS shortcut (${isMac ? 'Cmd+Space' : 'Win+I'}) is faster and more accurate than hunting for the Settings icon.`,
        providerUsed: 'builtin',
      });
    }
  }

  if (g.includes('browser') || g.includes('chrome') || g.includes('edge') || g.includes('cookies') || g.includes('clear cache')) {
    if (params.stepHistory.length === 0) {
      return assessComputerUseRisk({
        action: 'hotkey',
        modifiers: isMac ? ['meta', 'shift'] : ['ctrl', 'shift'],
        key: 'Delete',
        targetLabel: 'Browser Clear Browsing Data Dialog',
        expectedOutcome: 'Opens the Clear Browsing Data dialog directly in Chrome/Edge/Firefox.',
        confidence: 0.82,
        reasoning: 'Opens the browser Clear Cache & Cookies dialog via standard shortcut (flagged high-risk for technician review before executing).',
        providerUsed: 'builtin',
      });
    }
  }

  return assessComputerUseRisk({
    action: 'escalate',
    confidence: 0.65,
    reasoning:
      'Built-in FixDesk AI handled deterministic OS workflows. Connect a Vision LLM (OpenAI GPT-4o, Anthropic Claude, Google Gemini, or local Ollama Qwen2.5-VL / Llama-Vision) in Settings -> AI Engine to enable pixel-grounded GUI clicking on arbitrary desktop apps.',
    providerUsed: 'builtin',
  });
}

function parseJsonLoose(raw: string): any {
  const cleaned = raw
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '');
  const s = cleaned.indexOf('{');
  const e = cleaned.lastIndexOf('}');
  return JSON.parse(s !== -1 && e > s ? cleaned.slice(s, e + 1) : cleaned);
}

/**
 * Safe, SOTA Human-in-the-Loop Computer-Use 2.0 Planner.
 * - Prefers deterministic OS playbooks and native keyboard shortcuts over brittle GUI clicks.
 * - Uses 10x10 grid-grounded vision + optional previous frame for visual change verification.
 * - Enforces server-side risk classification & safety blocking on every single proposal.
 * - Detects stuck/repeating click loops and requests 2.5x Zoom Refinement when precision is needed.
 */
export interface UiTreeElement {
  name: string;
  controlType: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ComputerUseSubTask {
  id: string;
  title: string;
  actionHint: string;
  checkpoint: string;
  status: 'pending' | 'completed';
}

export async function decomposeComputerUseGoal(
  configOrKey: AiProviderConfig | string | null,
  params: { goal: string; platform: string }
): Promise<{ goal: string; subTasks: ComputerUseSubTask[]; providerUsed: string }> {
  const config = normalizeAiConfig(configOrKey);
  const g = params.goal.toLowerCase();

  if (isExternalProviderReady(config)) {
    try {
      const text = await invokeExternalLlm(config, {
        systemPrompt:
          'Break an enterprise IT desktop troubleshooting goal into 4 to 6 short, ordered sub-tasks with clear verification checkpoints. Return ONLY valid JSON: {"subTasks":[{"title":"...","actionHint":"...","checkpoint":"..."}]}',
        userPrompt: `OS: ${params.platform}\nGOAL: ${scrubPII(params.goal)}`,
        jsonMode: true,
        timeoutMs: 18_000,
      });
      const parsed = parseJsonLoose(text);
      if (Array.isArray(parsed.subTasks) && parsed.subTasks.length > 0) {
        return {
          goal: params.goal,
          providerUsed: `${config.provider}:${config.model}`,
          subTasks: parsed.subTasks.slice(0, 6).map((t: any, idx: number) => ({
            id: `SUB-${idx + 1}`,
            title: String(t.title || `Step ${idx + 1}`),
            actionHint: String(t.actionHint || 'Inspect screen and execute safe step'),
            checkpoint: String(t.checkpoint || 'Confirm expected UI state change'),
            status: 'pending' as const,
          })),
        };
      }
    } catch {
      // Fall back to deterministic decomposition
    }
  }

  const subTasks: ComputerUseSubTask[] = g.includes('outlook') || g.includes('mail')
    ? [
        { id: 'SUB-1', title: 'Check Outlook connection status bar', actionHint: 'Inspect bottom-right status bar for Work Offline / Disconnected', checkpoint: 'Identify offline or auth prompt', status: 'pending' },
        { id: 'SUB-2', title: 'Toggle Work Offline or re-authenticate', actionHint: 'Click Send/Receive -> Work Offline or sign-in dialog', checkpoint: 'Status bar switches to Connected', status: 'pending' },
        { id: 'SUB-3', title: 'Verify network & DNS resolution', actionHint: 'Run pb-dns-repair if mail server unreachable', checkpoint: 'DNS resolves cleanly', status: 'pending' },
        { id: 'SUB-4', title: 'Confirm inbox sync & test mail flow', actionHint: 'Click Send/Receive All Folders', checkpoint: 'New mail syncs with zero errors', status: 'pending' },
      ]
    : g.includes('vpn') || g.includes('network') || g.includes('wifi')
    ? [
        { id: 'SUB-1', title: 'Capture network & DNS diagnostics', actionHint: 'Run pb-dns-repair or pb-net-diag playbook', checkpoint: 'Confirm gateway and DNS status', status: 'pending' },
        { id: 'SUB-2', title: 'Inspect VPN client connection state', actionHint: 'Bring VPN client window to foreground', checkpoint: 'Verify tunnel status or error banner', status: 'pending' },
        { id: 'SUB-3', title: 'Disconnect and reconnect corporate tunnel', actionHint: 'Click Disconnect, wait 2s, click Connect', checkpoint: 'Tunnel acquires corporate IP', status: 'pending' },
        { id: 'SUB-4', title: 'Verify internal resource reachability', actionHint: 'Confirm ping/HTTPS reachability', checkpoint: 'Employee confirms access restored', status: 'pending' },
      ]
    : [
        { id: 'SUB-1', title: 'Run safe baseline OS diagnostics', actionHint: 'Run matching OS playbook (pb-sys-health / pb-net-diag)', checkpoint: 'Baseline telemetry captured', status: 'pending' },
        { id: 'SUB-2', title: 'Open target application or OS settings', actionHint: 'Use OS hotkey (Win+I / Ctrl+Shift+Esc) or UI click', checkpoint: 'Target window visible in foreground', status: 'pending' },
        { id: 'SUB-3', title: 'Apply targeted configuration fix', actionHint: 'Execute human-approved UI or playbook step', checkpoint: 'UI reflects updated state (Delta > 1%)', status: 'pending' },
        { id: 'SUB-4', title: 'Verify fix and document resolution', actionHint: 'Confirm issue no longer reproduces', checkpoint: 'Ready to mark ticket resolved', status: 'pending' },
      ];

  return { goal: params.goal, subTasks, providerUsed: 'builtin' };
}

export interface SavedRecipeMatchInput {
  id: string;
  name: string;
  goalPattern: string;
  platform: string;
  steps: Array<{
    type: string;
    label?: string;
    x?: number;
    y?: number;
    key?: string;
    text?: string;
  }>;
}

const UI_SYNONYMS: Record<string, string[]> = {
  disconnect: ['disconnect', 'stop', 'turn off', 'off', 'disable', 'deactivate', 'sign out', 'logout', 'leave'],
  connect: ['connect', 'start', 'turn on', 'enable', 'activate', 'join', 'reconnect'],
  login: ['login', 'sign in', 'log in', 'authenticate', 'next', 'continue'],
  search: ['search', 'find', 'filter', 'query', 'address'],
  settings: ['settings', 'preferences', 'options', 'configure', 'properties'],
  save: ['save', 'apply', 'ok', 'confirm', 'submit', 'done'],
  close: ['close', 'dismiss', 'cancel', 'exit'],
  restart: ['restart', 'reboot', 'reload', 'refresh', 'reset'],
};

const INTERACTIVE_CONTROL_TYPES = new Set([
  'button',
  'edit',
  'checkbox',
  'menuitem',
  'tabitem',
  'hyperlink',
  'combobox',
  'radiobutton',
  'listitem',
  'toggleswitch',
  'splitbutton',
]);

export async function proposeComputerUseStep(
  configOrKey: AiProviderConfig | string | null,
  params: {
    goal: string;
    platform: string;
    screenshotBase64?: string;
    previousScreenshotBase64?: string;
    previousSteps?: string[];
    stepHistory?: ComputerUseStepHistoryEntry[];
    lastScreenDiffPct?: number;
    screenResolution?: { width: number; height: number };
    uiTree?: UiTreeElement[];
    savedRecipes?: SavedRecipeMatchInput[];
  }
): Promise<ComputerUseProposal> {
  const config = normalizeAiConfig(configOrKey);
  const stepHistory = Array.isArray(params.stepHistory) ? params.stepHistory : [];
  const previousSteps = Array.isArray(params.previousSteps) ? params.previousSteps : [];
  const stuck = detectStuckTrajectory(stepHistory);

  // Computer-Use 3.0 — Stage 0: Saved Organization Recipe Auto-Replay (100% repeatable human-recorded workflows)
  if (Array.isArray(params.savedRecipes) && params.savedRecipes.length > 0 && !stuck.isStuck) {
    const goalLower = params.goal.toLowerCase();
    const matchedRecipe = params.savedRecipes.find((r) => {
      if (r.platform && r.platform !== params.platform) return false;
      const patternTokens = r.goalPattern
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 3);
      if (patternTokens.length === 0) return false;
      const hits = patternTokens.filter((w) => goalLower.includes(w)).length;
      return hits / patternTokens.length >= 0.6;
    });
    if (matchedRecipe && matchedRecipe.steps.length > 0) {
      const nextStepIdx = stepHistory.length;
      if (nextStepIdx < matchedRecipe.steps.length) {
        const recStep = matchedRecipe.steps[nextStepIdx];
        const validRecActions: ComputerUseActionType[] = [
          'click',
          'double_click',
          'right_click',
          'type',
          'key',
          'hotkey',
          'scroll',
          'wait',
          'run_playbook',
        ];
        const act: ComputerUseActionType = validRecActions.includes(recStep.type as any)
          ? (recStep.type as ComputerUseActionType)
          : 'click';
        return assessComputerUseRisk({
          action: act,
          x: typeof recStep.x === 'number' ? clamp01(recStep.x) : undefined,
          y: typeof recStep.y === 'number' ? clamp01(recStep.y) : undefined,
          text: recStep.text,
          key: recStep.key,
          targetLabel: `${recStep.label || `Step ${nextStepIdx + 1}`} (Recipe: ${matchedRecipe.name})`,
          expectedOutcome: `Replays verified step ${nextStepIdx + 1}/${matchedRecipe.steps.length} from org recipe "${matchedRecipe.name}".`,
          confidence: 0.96,
          reasoning: `Matched saved organization Computer-Use recipe "${matchedRecipe.name}" (${matchedRecipe.id}), executing step ${nextStepIdx + 1} of ${matchedRecipe.steps.length}.`,
          providerUsed: `org-recipe:${matchedRecipe.id}`,
        });
      } else {
        return assessComputerUseRisk({
          action: 'done',
          targetLabel: matchedRecipe.name,
          expectedOutcome: 'All recorded recipe steps have been completed.',
          confidence: 0.95,
          reasoning: `Completed all ${matchedRecipe.steps.length} step(s) from organization recipe "${matchedRecipe.name}".`,
          providerUsed: `org-recipe:${matchedRecipe.id}`,
        });
      }
    }
  }

  // Computer-Use 3.0 — Stage 1: Native OS UI Automation (UIA) / Accessibility Tree Grounding (control-type weighted + auto-type)
  if (Array.isArray(params.uiTree) && params.uiTree.length > 0) {
    const typeQuoteMatch = params.goal.match(/(?:type|enter|write)\s+["']([^"']+)["']/i);
    const wantsType = Boolean(typeQuoteMatch);
    const textToType = typeQuoteMatch?.[1];
    const cleanGoalForMatch = wantsType
      ? params.goal.replace(/(?:type|enter|write)\s+["'][^"']+["']/i, '')
      : params.goal;
    const rawWords = cleanGoalForMatch
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(
        (w) =>
          w.length >= 3 &&
          !['click', 'the', 'button', 'open', 'turn', 'mode', 'into', 'field', 'box', 'type', 'enter', 'press'].includes(w)
      );

    const expandedSets = rawWords.map((w) => {
      for (const group of Object.values(UI_SYNONYMS)) {
        if (group.includes(w)) return group;
      }
      return [w];
    });

    const scored = params.uiTree
      .map((el) => {
        const elName = (el.name || '').toLowerCase();
        const ctLower = (el.controlType || '').toLowerCase();
        if (!elName || el.width <= 0 || el.height <= 0) return { el, score: 0 };
        const hits = expandedSets.filter((syns) => syns.some((s) => elName.includes(s))).length;
        if (hits === 0) return { el, score: 0 };
        const baseScore = hits / Math.max(1, expandedSets.length);
        const interactiveBoost = INTERACTIVE_CONTROL_TYPES.has(ctLower) ? 1.5 : 0.85;
        const editBoost = wantsType && (ctLower === 'edit' || ctLower === 'combobox') ? 1.4 : 1.0;
        return { el, score: baseScore * interactiveBoost * editBoost };
      })
      .sort((a, b) => b.score - a.score);

    const best = scored[0];
    if (best && best.score >= 0.55) {
      const cx = Number(clamp01(best.el.x + best.el.width / 2).toFixed(4));
      const cy = Number(clamp01(best.el.y + best.el.height / 2).toFixed(4));
      const alreadyTargeted = stepHistory.some(
        (s) =>
          typeof s.x === 'number' &&
          typeof s.y === 'number' &&
          Math.hypot(s.x - cx, s.y - cy) < 0.02 &&
          s.action === (wantsType ? 'type' : 'click')
      );
      if (!alreadyTargeted) {
        if (wantsType && textToType) {
          return assessComputerUseRisk({
            action: 'type',
            x: cx,
            y: cy,
            text: textToType,
            pressEnter: /\band\s+(?:press\s+)?enter\b|\bsubmit\b/i.test(params.goal),
            targetLabel: `${best.el.name} (${best.el.controlType} via OS UIA Tree)`,
            expectedOutcome: `Focuses "${best.el.name}" input box and types "${textToType}".`,
            confidence: 0.97,
            reasoning: `Matched native OS Accessibility input "${best.el.name}" (${best.el.controlType}) via --ui-tree at exact center (${cx}, ${cy}) to click-to-focus and type text.`,
            providerUsed: 'os-uia-tree',
          });
        }
        return assessComputerUseRisk({
          action: 'click',
          x: cx,
          y: cy,
          targetLabel: `${best.el.name} (${best.el.controlType} via OS UIA Tree)`,
          expectedOutcome: `Activates native OS control "${best.el.name}" directly via Accessibility bounding box.`,
          confidence: 0.98,
          reasoning: `Matched native OS Accessibility element "${best.el.name}" (${best.el.controlType}) directly from --ui-tree with exact bounding-box center (${cx}, ${cy}).`,
          providerUsed: 'os-uia-tree',
        });
      }
    }
  }

  if (!isExternalProviderReady(config)) {
    return planBuiltinComputerUseStep({
      goal: params.goal,
      platform: params.platform,
      previousSteps,
      stepHistory,
      stuckWarning: stuck.warning,
    });
  }

  try {
    const playbooksSummary = BUILTIN_PLAYBOOKS.map(
      (p) => `- ${p.id}: ${p.name} — ${p.description}`
    ).join('\n');

    const recentHistorySummary =
      stepHistory.length > 0
        ? stepHistory
            .slice(-6)
            .map(
              (s, idx) =>
                `${idx + 1}. ${s.action.toUpperCase()}${
                  typeof s.x === 'number' && typeof s.y === 'number'
                    ? ` (${s.x.toFixed(3)}, ${s.y.toFixed(3)})`
                    : ''
                }${s.targetLabel ? ` on "${s.targetLabel}"` : ''}${
                  typeof s.screenDiffPct === 'number'
                    ? ` -> screen changed ${s.screenDiffPct.toFixed(1)}%`
                    : ''
                }${s.decision ? ` [${s.decision}]` : ''}`
            )
            .join('\n')
        : previousSteps.slice(-6).join('\n') || 'None yet.';

    const systemPrompt = `You are FixDesk AI Computer-Use 2.0, an expert enterprise IT support operator controlling an endpoint on OS "${params.platform}".
Your job is to propose EXACTLY ONE safest, highest-precision next action to achieve the technician's goal.

CORE OPERATING PRINCIPLES:
1. PLAYBOOK FIRST: If an available deterministic OS playbook directly solves or diagnoses the issue (DNS, VPN/Network, Printer Spooler, System Health, Patch Audit, Software Inventory), choose "run_playbook" instead of clicking menus.
2. SHORTCUT SECOND: Prefer reliable OS keyboard shortcuts (e.g., Win+I for Settings, Ctrl+Shift+Esc for Task Manager, Win+R for Run, Cmd+Space on macOS) over multi-step mouse hunting.
3. GRID-GROUNDED PRECISION: The screenshot has a blue 10x10 normalized coordinate grid (0.1 to 0.9 on X left-to-right and Y top-to-bottom). Compute coordinates to 3 decimal places at the EXACT visual center of the target UI control.
4. ZOOM REFINEMENT: If the target control is small (system tray icon, tiny checkbox, dense toolbar icon, small link) or your confidence is < 0.82, set "needsZoomRefine": true so the client performs a 2.5x magnified precision pass before clicking.
5. SELF-CORRECTION: Look closely at recent step screen-change percentages. If a previous click produced < 1.2% screen change, it likely missed or the dialog is blocked — adjust coordinates, try double_click/hotkey, or escalate.
6. ZERO DESTRUCTIVE ACTIONS: Never propose deleting user files, formatting disks, editing registry destructively, or typing passwords/secrets. Escalate if UAC or credential entry is required.
7. COMPLETION: If the screenshot clearly shows the goal is already achieved, return action "done".`;

    const userPrompt = `GOAL: ${scrubPII(params.goal)}
SCREEN RESOLUTION: ${
      params.screenResolution
        ? `${params.screenResolution.width}x${params.screenResolution.height}`
        : 'unknown'
    }
LAST ACTION VISUAL SCREEN CHANGE: ${
      typeof params.lastScreenDiffPct === 'number'
        ? `${params.lastScreenDiffPct.toFixed(1)}%`
        : 'N/A (first step)'
    }
${stuck.warning ? `STUCK-LOOP WARNING: ${stuck.warning}\n` : ''}
RECENT TRAJECTORY:
${recentHistorySummary}

AVAILABLE DETERMINISTIC PLAYBOOKS:
${playbooksSummary}

Return ONLY valid JSON matching this schema:
{
  "action": "run_playbook" | "click" | "double_click" | "right_click" | "drag" | "type" | "key" | "hotkey" | "scroll" | "wait" | "done" | "escalate",
  "targetLabel": "short name of the exact UI element or dialog targeted",
  "reasoning": "concise technical explanation for human operator review",
  "expectedOutcome": "what should visibly change on screen after this action",
  "confidence": 0.0,
  "needsZoomRefine": false,
  "alternativeShortcut": "optional keyboard shortcut if applicable",
  "playbookId": "required if action=run_playbook",
  "x": 0.500,
  "y": 0.500,
  "fromX": 0.200,
  "fromY": 0.200,
  "text": "required if action=type",
  "pressEnter": false,
  "key": "required if action=key or hotkey (e.g. 'Enter', 'Escape', 'i', 'r')",
  "modifiers": ["ctrl", "shift"],
  "scrollDeltaY": 3,
  "scrollDeltaX": 0,
  "waitMs": 1000
}`;

    const images: string[] = [];
    if (params.previousScreenshotBase64) images.push(params.previousScreenshotBase64);
    if (params.screenshotBase64) images.push(params.screenshotBase64);

    const text = await invokeExternalLlm(config, {
      systemPrompt,
      userPrompt,
      jsonMode: true,
      imagesBase64: images.length > 0 ? images : undefined,
      timeoutMs: 30_000,
    });

    const parsed = parseJsonLoose(text);
    const validActions: ComputerUseActionType[] = [
      'run_playbook',
      'click',
      'double_click',
      'right_click',
      'drag',
      'type',
      'key',
      'hotkey',
      'scroll',
      'wait',
      'done',
      'escalate',
    ];
    const action: ComputerUseActionType = validActions.includes(parsed.action)
      ? parsed.action
      : 'escalate';

    const x = typeof parsed.x === 'number' ? Number(clamp01(parsed.x).toFixed(4)) : undefined;
    const y = typeof parsed.y === 'number' ? Number(clamp01(parsed.y).toFixed(4)) : undefined;
    const fromX =
      typeof parsed.fromX === 'number' ? Number(clamp01(parsed.fromX).toFixed(4)) : undefined;
    const fromY =
      typeof parsed.fromY === 'number' ? Number(clamp01(parsed.fromY).toFixed(4)) : undefined;
    const confidence =
      typeof parsed.confidence === 'number' ? Number(clamp01(parsed.confidence).toFixed(2)) : 0.78;

    const spatialAction = ['click', 'double_click', 'right_click', 'type'].includes(action);
    const needsZoomRefine =
      spatialAction &&
      typeof x === 'number' &&
      typeof y === 'number' &&
      (Boolean(parsed.needsZoomRefine) || confidence < 0.8 || stuck.isStuck);

    const zoomBox =
      needsZoomRefine && typeof x === 'number' && typeof y === 'number'
        ? computeZoomCropBox(x, y, 2.5)
        : undefined;

    const validModifiers = Array.isArray(parsed.modifiers)
      ? parsed.modifiers
          .map((m: any) => String(m).toLowerCase())
          .filter((m: string) => ['ctrl', 'shift', 'alt', 'meta'].includes(m))
      : undefined;

    return assessComputerUseRisk({
      action,
      targetLabel: typeof parsed.targetLabel === 'string' ? parsed.targetLabel.slice(0, 120) : undefined,
      reasoning:
        typeof parsed.reasoning === 'string' && parsed.reasoning.trim()
          ? parsed.reasoning.trim()
          : 'Proposed next computer-use troubleshooting step.',
      expectedOutcome:
        typeof parsed.expectedOutcome === 'string' ? parsed.expectedOutcome.slice(0, 200) : undefined,
      confidence,
      playbookId: typeof parsed.playbookId === 'string' ? parsed.playbookId : undefined,
      x,
      y,
      fromX,
      fromY,
      text: typeof parsed.text === 'string' ? parsed.text : undefined,
      pressEnter: typeof parsed.pressEnter === 'boolean' ? parsed.pressEnter : undefined,
      key: typeof parsed.key === 'string' ? parsed.key : undefined,
      modifiers: validModifiers && validModifiers.length > 0 ? validModifiers : undefined,
      scrollDeltaY: typeof parsed.scrollDeltaY === 'number' ? parsed.scrollDeltaY : undefined,
      scrollDeltaX: typeof parsed.scrollDeltaX === 'number' ? parsed.scrollDeltaX : undefined,
      waitMs:
        typeof parsed.waitMs === 'number'
          ? Math.max(200, Math.min(5000, Math.round(parsed.waitMs)))
          : undefined,
      needsZoomRefine,
      zoomBox,
      alternativeShortcut:
        typeof parsed.alternativeShortcut === 'string' ? parsed.alternativeShortcut : undefined,
      stuckWarning: stuck.warning,
      providerUsed: `${config.provider}:${config.model}`,
    });
  } catch (err: any) {
    return assessComputerUseRisk({
      action: 'escalate',
      confidence: 0,
      reasoning: `Computer-Use planner failed (${err?.message || 'unknown error'}). Escalating to manual technician control.`,
      stuckWarning: stuck.warning,
      providerUsed: `${config.provider}:${config.model}`,
    });
  }
}

/**
 * Stage-2 Coarse-to-Fine High-Precision Zoom Grounding.
 * Takes a 2.5x magnified crop (annotated with a 10x10 fine sub-grid) around an initial click
 * target and returns exact global [0..1] screen coordinates.
 */
export async function refineComputerUseTarget(
  configOrKey: AiProviderConfig | string | null,
  params: {
    goal: string;
    targetLabel: string;
    cropBox: NormalizedCropBox;
    croppedScreenshotBase64?: string;
    initialX?: number;
    initialY?: number;
  }
): Promise<ComputerUseRefineResult> {
  const config = normalizeAiConfig(configOrKey);
  const safeBox: NormalizedCropBox = {
    x: clamp01(params.cropBox.x),
    y: clamp01(params.cropBox.y),
    width: Math.max(0.05, Math.min(1, params.cropBox.width)),
    height: Math.max(0.05, Math.min(1, params.cropBox.height)),
  };

  if (!isExternalProviderReady(config) || !params.croppedScreenshotBase64) {
    const fallbackGlobal = projectLocalCropToGlobal(0.5, 0.5, safeBox);
    return {
      x: typeof params.initialX === 'number' ? clamp01(params.initialX) : fallbackGlobal.x,
      y: typeof params.initialY === 'number' ? clamp01(params.initialY) : fallbackGlobal.y,
      localX: 0.5,
      localY: 0.5,
      confidence: 0.8,
      reasoning: isExternalProviderReady(config)
        ? 'No zoomed frame provided; kept centered coordinates.'
        : 'Built-in mode: connect a Vision LLM (OpenAI/Claude/Gemini/Ollama) for sub-pixel visual zoom refinement.',
      refinedByVision: false,
    };
  }

  try {
    const text = await invokeExternalLlm(config, {
      systemPrompt:
        'You are a precision UI coordinate grounder. You are viewing a 2.5x ZOOMED-IN crop of a desktop screen with a 10x10 coordinate grid labeled 0.1 to 0.9 inside this crop. Return the EXACT center (localX, localY) of the requested UI element inside this zoomed crop.',
      userPrompt: `GOAL: ${scrubPII(params.goal)}
TARGET ELEMENT: ${scrubPII(params.targetLabel)}
Return ONLY valid JSON:
{
  "localX": 0.500,
  "localY": 0.500,
  "confidence": 0.95,
  "reasoning": "exact visual landmark confirming center of target"
}`,
      jsonMode: true,
      imageBase64: params.croppedScreenshotBase64,
      timeoutMs: 20_000,
    });

    const parsed = parseJsonLoose(text);
    const localX = clamp01(typeof parsed.localX === 'number' ? parsed.localX : 0.5);
    const localY = clamp01(typeof parsed.localY === 'number' ? parsed.localY : 0.5);
    const globalPt = projectLocalCropToGlobal(localX, localY, safeBox);

    return {
      x: globalPt.x,
      y: globalPt.y,
      localX: Number(localX.toFixed(4)),
      localY: Number(localY.toFixed(4)),
      confidence: Number(clamp01(typeof parsed.confidence === 'number' ? parsed.confidence : 0.92).toFixed(2)),
      reasoning:
        typeof parsed.reasoning === 'string' && parsed.reasoning.trim()
          ? parsed.reasoning.trim()
          : 'Refined click target using 2.5x zoomed sub-grid.',
      refinedByVision: true,
    };
  } catch (err: any) {
    const fallbackGlobal = projectLocalCropToGlobal(0.5, 0.5, safeBox);
    return {
      x: typeof params.initialX === 'number' ? clamp01(params.initialX) : fallbackGlobal.x,
      y: typeof params.initialY === 'number' ? clamp01(params.initialY) : fallbackGlobal.y,
      localX: 0.5,
      localY: 0.5,
      confidence: 0.7,
      reasoning: `Zoom refinement fell back to initial target (${err?.message || 'error'}).`,
      refinedByVision: false,
    };
  }
}

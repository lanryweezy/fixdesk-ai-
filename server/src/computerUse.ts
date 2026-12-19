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
  | 'batch'
  | 'focus_window'
  | 'window_action'
  | 'launch_url'
  | 'launch_app'
  | 'ui_invoke'
  | 'ui_toggle'
  | 'ui_set_value'
  | 'ui_select'
  | 'ui_read_value'
  | 'ui_expand_tree'
  | 'ui_scroll_into_view'
  | 'ui_click_tray'
  | 'read_clipboard'
  | 'preflight_check'
  | 'paste_text'
  | 'wait_for_ui'
  | 'wait_for_screen_stable'
  | 'hover'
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

export interface OpenDesktopWindow {
  title: string;
  processName: string;
  isForeground?: boolean;
}

export interface OcrTextBlock {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FailedTargetRef {
  x?: number;
  y?: number;
  targetName?: string;
}

export type ComputerUseRiskLevel = 'low' | 'medium' | 'high';

export interface ComputerUseMicroAction {
  type:
    | 'click'
    | 'double_click'
    | 'right_click'
    | 'type'
    | 'paste_text'
    | 'key'
    | 'hotkey'
    | 'scroll'
    | 'wait'
    | 'wait_for_ui'
    | 'wait_for_screen_stable'
    | 'launch_url'
    | 'launch_app'
    | 'ui_select'
    | 'ui_read_value'
    | 'ui_expand_tree'
    | 'ui_scroll_into_view'
    | 'ui_click_tray'
    | 'read_clipboard'
    | 'hover'
    | 'window_action';
  x?: number;
  y?: number;
  text?: string;
  url?: string;
  appName?: string;
  optionValue?: string;
  windowOp?: 'maximize' | 'minimize' | 'restore' | 'close';
  pressEnter?: boolean;
  replaceExisting?: boolean;
  key?: string;
  modifiers?: Array<'ctrl' | 'shift' | 'alt' | 'meta'>;
  keys?: string[];
  targetName?: string;
  windowTitle?: string;
  timeoutMs?: number;
  deltaY?: number;
  deltaX?: number;
  durationMs?: number;
}

export interface NormalizedCropBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ComputerUseStepHistoryEntry {
  action: string;
  playbookId?: string;
  targetLabel?: string;
  x?: number;
  y?: number;
  text?: string;
  key?: string;
  modifiers?: string[];
  screenDiffPct?: number;
  localDiffPct?: number;
  decision?: 'approved' | 'auto_approved' | 'rejected' | 'aborted';
  reasoning?: string;
}

export interface DesktopPreflightState {
  sessionLocked?: boolean;
  uipiBlocked?: boolean;
  dpiScalePercent?: number;
  monitorCount?: number;
  agentElevated?: boolean;
  foregroundProcess?: string;
  foregroundTitle?: string;
  warning?: string;
}

export interface DisplayBoundsBox {
  x: number;
  y: number;
  width: number;
  height: number;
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
  displayBounds?: DisplayBoundsBox;
  clauseIndex?: number;
  totalClauses?: number;
  text?: string;
  pressEnter?: boolean;
  replaceExisting?: boolean;
  key?: string;
  modifiers?: Array<'ctrl' | 'shift' | 'alt' | 'meta'>;
  scrollDeltaY?: number;
  scrollDeltaX?: number;
  waitMs?: number;
  chainedActions?: ComputerUseMicroAction[];
  elementId?: number;
  snappedElement?: string;
  windowTitle?: string;
  windowOp?: 'maximize' | 'minimize' | 'restore' | 'close';
  url?: string;
  appName?: string;
  targetName?: string;
  optionValue?: string;
  readValue?: string;
  controlType?: string;
  nativeInvokeSpec?: {
    mode: 'ui_invoke' | 'ui_toggle' | 'ui_set_value';
    targetName: string;
    controlType?: string;
  };
  recoveryStrategy?: string;
  needsZoomRefine?: boolean;
  zoomBox?: NormalizedCropBox;
  alternativeShortcut?: string;
  stuckWarning?: string;
  providerUsed: string;
}

export interface ComputerUseVerifyResult {
  verified: boolean;
  status: 'achieved' | 'progressed' | 'no_effect' | 'unexpected_dialog' | 'uac_or_error';
  confidence: number;
  summary: string;
  nextHint?: string;
  windowChanged?: boolean;
  addedControls?: string[];
  removedControls?: string[];
  errorIndicators?: string[];
  verifiedBy: 'uia-diff' | 'roi-visual' | 'vision-llm';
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
  recoveryStrategy?: string;
} {
  if (!Array.isArray(history) || history.length === 0) {
    return { isStuck: false };
  }

  const hadNoVisualEffect = (entry: ComputerUseStepHistoryEntry) => {
    const globalFlat = typeof entry.screenDiffPct === 'number' && entry.screenDiffPct < 1.2;
    // Localized ROI diff around clicked target prevents tiny checkbox toggles from looking stuck
    const localFlat = typeof entry.localDiffPct !== 'number' || entry.localDiffPct < 2.0;
    return globalFlat && localFlat;
  };

  if (history.length >= 10) {
    return {
      isStuck: true,
      warning: `Reached ${history.length} steps without finishing. Consider running an OS playbook or escalating to manual technician control.`,
      recoveryStrategy: 'Escalate to technician or switch to deterministic OS playbook.',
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
      if (dist <= 0.035 && hadNoVisualEffect(last)) {
        return {
          isStuck: true,
          warning: `Repeated ${last.action} near (${last.x!.toFixed(2)}, ${last.y!.toFixed(
            2
          )}) produced only ${last.screenDiffPct!.toFixed(
            1
          )}% global change. Use 2.5x Zoom Refine, try double_click or a keyboard shortcut, or check for an elevated UAC window.`,
          recoveryStrategy:
            last.action === 'click'
              ? 'Try double_click, 2.5x Zoom Refine, or native keyboard shortcut.'
              : 'Check for UAC elevation prompt or escalate to manual control.',
        };
      }
    }
  }

  if (history.length >= 3) {
    const tail = history.slice(-3);
    const allSameAction = tail.every((s) => s.action === tail[0].action);
    const allLowDiff = tail.every((s) => hadNoVisualEffect(s));
    if (allSameAction && allLowDiff) {
      return {
        isStuck: true,
        warning: `Last 3 "${tail[0].action}" steps caused minimal global and local visual change. UI may be unresponsive or blocked by an elevated UAC window.`,
        recoveryStrategy: 'Verify LocalSystem UAC elevation or switch to deterministic OS command.',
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
  const batchTexts = Array.isArray(draft.chainedActions)
    ? draft.chainedActions.map((a) => a.text || '').filter(Boolean)
    : [];
  const combinedText = [
    draft.text || '',
    ...batchTexts,
    draft.targetLabel || '',
    draft.reasoning || '',
    draft.expectedOutcome || '',
  ].join(' ');

  // 1. Hard-block destructive shell/OS payloads (including every sub-action in a batch!)
  const textsToInspect = [draft.text, ...batchTexts].filter((t): t is string => Boolean(t));
  for (const t of textsToInspect) {
    for (const rule of DESTRUCTIVE_TEXT_PATTERNS) {
      if (rule.re.test(t)) {
        return {
          ...draft,
          action: 'escalate',
          text: undefined,
          chainedActions: undefined,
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

  // 1b. Hard-block unsafe launch_url schemes or non-allowlisted launch_app executables
  if (draft.action === 'launch_url') {
    const rawUrl = (draft.url || draft.text || '').trim();
    const safeScheme = /^(https?:\/\/|ms-settings:|mailto:)/i.test(rawUrl);
    const hasShellChars = /[;&|`$<>'"\r\n]/.test(rawUrl);
    if (!rawUrl || !safeScheme || hasShellChars) {
      return {
        ...draft,
        action: 'escalate',
        url: undefined,
        requiresApproval: true,
        autoApproveEligible: false,
        riskLevel: 'high',
        blockedBySafety: true,
        safetyReason: 'Unsafe URL scheme or shell characters blocked by launch_url policy.',
        reasoning: `Safety Policy Blocked launch_url("${rawUrl}"): only clean https://, http://, ms-settings:, and mailto: URIs are permitted.`,
        confidence: 1.0,
      };
    }
  }
  if (draft.action === 'launch_app') {
    const allowedApps = new Set([
      'outlook',
      'microsoft outlook',
      'teams',
      'microsoft teams',
      'ms-teams',
      'slack',
      'chrome',
      'google chrome',
      'edge',
      'msedge',
      'microsoft edge',
      'wireguard',
      'notepad',
      'calc',
      'calculator',
      'taskmgr',
      'task manager',
      'control',
      'control panel',
      'devmgmt',
      'devmgmt.msc',
      'device manager',
      'services',
      'services.msc',
      'ncpa',
      'ncpa.cpl',
      'eventvwr',
      'eventvwr.msc',
      'cleanmgr',
    ]);
    const normalizedApp = (draft.appName || draft.targetName || '').trim().toLowerCase();
    if (!normalizedApp || !allowedApps.has(normalizedApp)) {
      return {
        ...draft,
        action: 'escalate',
        appName: undefined,
        requiresApproval: true,
        autoApproveEligible: false,
        riskLevel: 'high',
        blockedBySafety: true,
        safetyReason: `Unallowlisted executable "${normalizedApp || 'unknown'}" blocked by launch_app policy.`,
        reasoning: `Safety Policy Blocked launch_app("${normalizedApp}"): arbitrary shells and unapproved binaries are forbidden.`,
        confidence: 1.0,
      };
    }
  }

  // 2. Check dangerous hotkeys (top-level and inside chainedActions)
  const checkDangerousChord = (mods: string[], keyName: string): string | null => {
    const ml = mods.map((m) => m.toLowerCase());
    const kl = keyName.toLowerCase();
    if (
      (ml.includes('alt') && kl === 'f4') ||
      (ml.includes('shift') && (kl === 'delete' || kl === 'del')) ||
      (ml.includes('ctrl') && ml.includes('alt') && (kl === 'delete' || kl === 'del'))
    ) {
      return [...ml, kl].join('+');
    }
    return null;
  };

  if (draft.action === 'hotkey' || draft.action === 'key') {
    const bad = checkDangerousChord(draft.modifiers || [], draft.key || '');
    if (bad) {
      return {
        ...draft,
        requiresApproval: true,
        autoApproveEligible: false,
        riskLevel: 'high',
        safetyReason: `System-level shortcut (${bad}) requires explicit human confirmation.`,
      };
    }
  }
  if (Array.isArray(draft.chainedActions)) {
    for (const sub of draft.chainedActions) {
      if (sub.type === 'hotkey' || sub.type === 'key') {
        const subMods = sub.keys && sub.keys.length > 1 ? sub.keys.slice(0, -1) : sub.modifiers || [];
        const subKey = sub.keys && sub.keys.length > 0 ? sub.keys[sub.keys.length - 1] : sub.key || '';
        const bad = checkDangerousChord(subMods, subKey);
        if (bad) {
          return {
            ...draft,
            requiresApproval: true,
            autoApproveEligible: false,
            riskLevel: 'high',
            safetyReason: `Batch contains system-level shortcut (${bad}) requiring explicit human confirmation.`,
          };
        }
      }
    }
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
  if (
    draft.action === 'type' ||
    draft.action === 'paste_text' ||
    draft.action === 'ui_set_value' ||
    draft.action === 'ui_select' ||
    (draft.action === 'window_action' && draft.windowOp === 'close') ||
    draft.action === 'drag' ||
    draft.action === 'run_playbook' ||
    draft.action === 'batch'
  ) {
    return {
      ...draft,
      requiresApproval: true,
      autoApproveEligible: false,
      riskLevel: 'medium',
      safetyReason:
        draft.action === 'type' || draft.action === 'paste_text' || draft.action === 'ui_set_value'
          ? 'Text entry onto remote machine requires review.'
          : draft.action === 'ui_select'
          ? `Selecting dropdown option "${draft.optionValue || ''}" modifies application state.`
          : draft.action === 'window_action'
          ? `Closing window "${draft.windowTitle || ''}" may discard unsaved work.`
          : draft.action === 'batch'
          ? `Atomic ${draft.chainedActions?.length || 1}-step action batch modifies remote desktop state.`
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
    [
      'scroll',
      'wait',
      'wait_for_ui',
      'wait_for_screen_stable',
      'launch_url',
      'launch_app',
      'focus_window',
      'window_action',
      'ui_read_value',
      'ui_expand_tree',
      'ui_scroll_into_view',
      'ui_click_tray',
      'read_clipboard',
      'preflight_check',
      'hover',
      'ui_invoke',
      'ui_toggle',
      'click',
      'double_click',
      'right_click',
      'key',
      'hotkey',
    ].includes(draft.action);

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
    params.stepHistory.some(
      (s) => s.action === 'run_playbook' && (s.playbookId === id || (s.targetLabel || s.reasoning || '').includes(id))
    ) || params.previousSteps.some((s) => s.includes(id));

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

  // Computer-Use 6.0: Multi-Step Built-in Enterprise GUI Workflows (works with zero Vision LLM keys!)
  const guiWf = planBuiltinGuiWorkflow(params.goal, params.platform, params.stepHistory);
  if (guiWf) {
    return guiWf;
  }

  // Computer-Use 4.0: Atomic Deep OS Control Panel Batch Openers (zero Vision LLM required)
  const deepBatch = planBuiltinDeepOsBatch(params.goal, params.platform, params.stepHistory);
  if (deepBatch) {
    return deepBatch;
  }

  return assessComputerUseRisk({
    action: 'escalate',
    confidence: 0.65,
    reasoning:
      'Built-in FixDesk AI handled deterministic OS workflows. Connect a Vision LLM (OpenAI GPT-4o, Anthropic Claude, Google Gemini, or local Ollama Qwen2.5-VL / Llama-Vision) in Settings -> AI Engine to enable pixel-grounded GUI clicking on arbitrary desktop apps.',
    providerUsed: 'builtin',
  });
}

const DEEP_OS_PANEL_TARGETS: Array<{
  keywords: string[];
  winCmd: string;
  macQuery: string;
  label: string;
  outcome: string;
}> = [
  { keywords: ['device manager', 'devmgmt', 'driver'], winCmd: 'devmgmt.msc', macQuery: 'System Information', label: 'Device Manager (devmgmt.msc)', outcome: 'Opens OS hardware and driver manager directly.' },
  { keywords: ['services', 'services.msc', 'service manager'], winCmd: 'services.msc', macQuery: 'Activity Monitor', label: 'Windows Services Manager (services.msc)', outcome: 'Opens Services console to inspect or restart background services.' },
  { keywords: ['network adapter', 'network connections', 'ncpa', 'ethernet adapter'], winCmd: 'ncpa.cpl', macQuery: 'Network', label: 'Network Adapters (ncpa.cpl)', outcome: 'Opens Network Connections control panel directly.' },
  { keywords: ['credential manager', 'stored credential', 'windows credentials'], winCmd: 'control /name Microsoft.CredentialManager', macQuery: 'Keychain Access', label: 'Credential Manager', outcome: 'Opens OS Credential Manager to clear stale cached credentials.' },
  { keywords: ['outlook safe mode', 'outlook /safe', 'safe mode outlook'], winCmd: 'outlook.exe /safe', macQuery: 'Microsoft Outlook', label: 'Microsoft Outlook (Safe Mode)', outcome: 'Launches Outlook with add-ins disabled to isolate crashes.' },
  { keywords: ['event viewer', 'eventvwr', 'crash log', 'system log'], winCmd: 'eventvwr.msc', macQuery: 'Console', label: 'Event Viewer (eventvwr.msc)', outcome: 'Opens Event Viewer to inspect Windows application and system errors.' },
  { keywords: ['disk cleanup', 'cleanmgr', 'free up disk'], winCmd: 'cleanmgr', macQuery: 'Disk Utility', label: 'Disk Cleanup Utility (cleanmgr)', outcome: 'Opens Disk Cleanup to safely reclaim temporary disk space.' },
  { keywords: ['proxy setting', 'corporate proxy', 'internet proxy'], winCmd: 'ms-settings:network-proxy', macQuery: 'Network', label: 'Proxy Settings', outcome: 'Opens OS Network Proxy configuration pane.' },
  { keywords: ['vpn setting', 'configure vpn', 'add vpn'], winCmd: 'ms-settings:network-vpn', macQuery: 'VPN', label: 'VPN Settings', outcome: 'Opens OS VPN configuration pane directly.' },
  { keywords: ['windows update', 'check for updates'], winCmd: 'ms-settings:windowsupdate', macQuery: 'Software Update', label: 'OS Update Settings', outcome: 'Opens OS Update pane to inspect pending security patches.' },
  { keywords: ['printer', 'printers & scanners', 'add printer'], winCmd: 'ms-settings:printers', macQuery: 'Printers & Scanners', label: 'Printers & Scanners', outcome: 'Opens OS Printers & Scanners management pane.' },
  { keywords: ['sound control', 'sound panel', 'mmsys', 'audio device'], winCmd: 'mmsys.cpl', macQuery: 'Sound', label: 'Classic Sound Control Panel (mmsys.cpl)', outcome: 'Opens Playback & Recording audio device properties.' },
  { keywords: ['bluetooth'], winCmd: 'ms-settings:bluetooth', macQuery: 'Bluetooth', label: 'Bluetooth & Devices', outcome: 'Opens Bluetooth pairing and device settings.' },
  { keywords: ['display setting', 'monitor layout', 'resolution'], winCmd: 'ms-settings:display', macQuery: 'Displays', label: 'Display & Monitor Settings', outcome: 'Opens multi-monitor arrangement and scaling settings.' },
  { keywords: ['default app', 'file association'], winCmd: 'ms-settings:defaultapps', macQuery: 'System Settings', label: 'Default Apps Settings', outcome: 'Opens default browser, PDF, and mail handler associations.' },
];

export function planBuiltinGuiWorkflow(
  goal: string,
  platform: string,
  stepHistory: ComputerUseStepHistoryEntry[]
): ComputerUseProposal | null {
  const g = goal.toLowerCase();
  const isMac = platform === 'darwin';
  const stepCount = stepHistory.length;

  // 1. Outlook Work Offline multi-step workflow (Alt -> S -> W shortcut sequence or safe mode)
  if (g.includes('outlook') && (g.includes('work offline') || g.includes('offline mode'))) {
    if (stepCount === 0) {
      return assessComputerUseRisk({
        action: 'focus_window',
        windowTitle: 'Outlook',
        targetName: 'Outlook',
        targetLabel: 'Focus Microsoft Outlook Window',
        expectedOutcome: 'Brings Microsoft Outlook to foreground before toggling Work Offline.',
        confidence: 0.94,
        reasoning: 'Multi-step Outlook Work Offline workflow Step 1/3: bring Outlook to the foreground.',
        providerUsed: 'builtin-gui-workflow',
      });
    }
    if (stepCount === 1) {
      return assessComputerUseRisk({
        action: 'batch',
        chainedActions: isMac
          ? [{ type: 'hotkey', keys: ['meta', 'shift', 'k'] }]
          : [
              { type: 'hotkey', keys: ['alt', 's'] },
              { type: 'wait', durationMs: 250 },
              { type: 'key', key: 'w' },
            ],
        targetLabel: 'Toggle Outlook Work Offline (Send/Receive -> Work Offline)',
        expectedOutcome: 'Switches Outlook from Work Offline back to Connected.',
        confidence: 0.92,
        reasoning: 'Multi-step Outlook Work Offline workflow Step 2/3: toggle Work Offline via native Outlook ribbon shortcut.',
        providerUsed: 'builtin-gui-workflow',
      });
    }
    if (stepCount === 2) {
      return assessComputerUseRisk({
        action: 'key',
        key: 'F9',
        targetLabel: 'Outlook Send/Receive All Folders (F9)',
        expectedOutcome: 'Forces immediate inbox sync to verify Connected mail flow.',
        confidence: 0.93,
        reasoning: 'Multi-step Outlook Work Offline workflow Step 3/3: press F9 to trigger Send/Receive All Folders.',
        providerUsed: 'builtin-gui-workflow',
      });
    }
  }

  // 2. WireGuard / Corporate VPN full disconnect -> wait -> reconnect cycle
  if ((g.includes('wireguard') || g.includes('vpn')) && g.includes('reconnect')) {
    if (stepCount === 0) {
      return assessComputerUseRisk({
        action: 'focus_window',
        windowTitle: g.includes('wireguard') ? 'WireGuard' : 'VPN',
        targetName: g.includes('wireguard') ? 'WireGuard' : 'VPN',
        targetLabel: 'Focus Corporate VPN Client',
        expectedOutcome: 'Brings VPN client window to foreground.',
        confidence: 0.93,
        reasoning: 'Multi-step VPN Reconnect workflow Step 1/3: bring VPN client window to front.',
        providerUsed: 'builtin-gui-workflow',
      });
    }
    if (stepCount === 1) {
      return assessComputerUseRisk({
        action: 'wait',
        waitMs: 1500,
        targetLabel: 'Wait for VPN Tunnel Tear-Down (1.5s)',
        expectedOutcome: 'Allows corporate VPN adapter routes to settle cleanly before reconnecting.',
        confidence: 0.91,
        reasoning: 'Multi-step VPN Reconnect workflow Step 2/3: brief settle pause before tunnel reactivation.',
        providerUsed: 'builtin-gui-workflow',
      });
    }
    if (stepCount === 2) {
      return assessComputerUseRisk({
        action: 'run_playbook',
        playbookId: 'pb-dns-repair',
        targetLabel: 'Flush DNS & Validate VPN Routing',
        expectedOutcome: 'Flushes stale DNS cache after VPN tunnel reconnect.',
        confidence: 0.94,
        reasoning: 'Multi-step VPN Reconnect workflow Step 3/3: run DNS flush to clear stale pre-VPN resolvers.',
        providerUsed: 'builtin-gui-workflow',
      });
    }
  }

  return null;
}

export function planBuiltinDeepOsBatch(
  goal: string,
  platform: string,
  stepHistory: ComputerUseStepHistoryEntry[]
): ComputerUseProposal | null {
  const g = goal.toLowerCase();
  const isMac = platform === 'darwin';
  const isLinux = platform === 'linux';
  if (isLinux) return null;

  for (const target of DEEP_OS_PANEL_TARGETS) {
    if (!target.keywords.some((kw) => g.includes(kw))) continue;
    const alreadyLaunched = stepHistory.some(
      (s) =>
        (s.targetLabel || '').toLowerCase().includes(target.label.toLowerCase()) ||
        (s.text || '').toLowerCase().includes(target.winCmd.toLowerCase())
    );
    if (alreadyLaunched) continue;

    const commandText = isMac ? target.macQuery : target.winCmd;
    const chainedActions: ComputerUseMicroAction[] = isMac
      ? [
          { type: 'hotkey', keys: ['meta', 'Space'] },
          { type: 'wait', durationMs: 320 },
          { type: 'type', text: commandText, pressEnter: true },
        ]
      : [
          { type: 'hotkey', keys: ['meta', 'r'] },
          { type: 'wait', durationMs: 350 },
          { type: 'type', text: commandText, replaceExisting: true, pressEnter: true },
        ];

    return assessComputerUseRisk({
      action: 'batch',
      chainedActions,
      text: commandText,
      targetLabel: target.label,
      expectedOutcome: target.outcome,
      confidence: 0.94,
      reasoning: `Atomic 3-step OS batch (${isMac ? 'Cmd+Space' : 'Win+R'} -> wait -> "${commandText}" + Enter) opens ${target.label} directly without fragile menu navigation.`,
      alternativeShortcut: isMac ? `Cmd+Space -> ${commandText}` : `Win+R -> ${commandText}`,
      providerUsed: 'builtin-os-batch',
    });
  }
  return null;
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
  id?: number;
  name: string;
  controlType: string;
  x: number;
  y: number;
  width: number;
  height: number;
  isEnabled?: boolean;
  focused?: boolean;
  value?: string | null;
  toggleState?: 'on' | 'off' | 'indeterminate' | string | null;
}

export interface IndexedUiElement extends UiTreeElement {
  id: number;
  cx: number;
  cy: number;
}

export function indexUiTreeForSoM(uiTree: UiTreeElement[] | undefined): IndexedUiElement[] {
  if (!Array.isArray(uiTree)) return [];
  const indexed: IndexedUiElement[] = [];
  for (const el of uiTree) {
    if (!el || !el.name || el.width <= 0 || el.height <= 0) continue;
    const id = typeof el.id === 'number' && el.id > 0 ? el.id : indexed.length + 1;
    indexed.push({
      ...el,
      id,
      cx: Number(clamp01(el.x + el.width / 2).toFixed(4)),
      cy: Number(clamp01(el.y + el.height / 2).toFixed(4)),
    });
    if (indexed.length >= 90) break;
  }
  return indexed;
}

export function resolveSoMElementId(
  indexed: IndexedUiElement[],
  elementId: number | undefined
): IndexedUiElement | null {
  if (typeof elementId !== 'number' || !Number.isFinite(elementId)) return null;
  const found = indexed.find((e) => e.id === Math.round(elementId));
  if (!found || found.isEnabled === false) return null;
  return found;
}

export function snapToNearestUiElement(
  indexed: IndexedUiElement[],
  x: number,
  y: number,
  maxDist = 0.032
): IndexedUiElement | null {
  let best: IndexedUiElement | null = null;
  let bestScore = Infinity;
  for (const el of indexed) {
    if (el.isEnabled === false) continue;
    const ct = (el.controlType || '').toLowerCase();
    if (!INTERACTIVE_CONTROL_TYPES.has(ct)) continue;
    const inside =
      x >= el.x - 0.008 &&
      x <= el.x + el.width + 0.008 &&
      y >= el.y - 0.008 &&
      y <= el.y + el.height + 0.008;
    const dist = Math.hypot(x - el.cx, y - el.cy);
    if (!inside && dist > maxDist) continue;
    // Prefer smaller containing controls over huge outer list containers
    const areaPenalty = el.width * el.height * 0.25;
    const score = (inside ? dist * 0.5 : dist) + areaPenalty;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best;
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
  disconnect: [
    'disconnect', 'stop', 'turn off', 'off', 'disable', 'deactivate', 'sign out', 'logout', 'leave',
    'deconnecter', 'desconectar', 'trennen', 'arreter', 'detener', 'desactivar', 'desativar',
  ],
  connect: [
    'connect', 'start', 'turn on', 'enable', 'activate', 'join', 'reconnect',
    'connecter', 'conectar', 'verbinden', 'activer', 'activar', 'ativar', 'demarrer', 'iniciar',
  ],
  login: [
    'login', 'sign in', 'log in', 'authenticate', 'next', 'continue',
    'connexion', 'suivant', 'siguiente', 'weiter', 'continuar', 'entrar', 'iniciar sesion',
  ],
  search: ['search', 'find', 'filter', 'query', 'address', 'rechercher', 'buscar', 'suchen', 'pesquisar'],
  settings: ['settings', 'preferences', 'options', 'configure', 'properties', 'parametres', 'configuracion', 'einstellungen', 'configuracoes'],
  save: ['save', 'apply', 'ok', 'confirm', 'submit', 'done', 'enregistrer', 'appliquer', 'guardar', 'aplicar', 'speichern', 'salvar'],
  close: ['close', 'dismiss', 'cancel', 'exit', 'fermer', 'annuler', 'cerrar', 'cancelar', 'schliessen', 'abbrechen', 'fechar'],
  restart: ['restart', 'reboot', 'reload', 'refresh', 'reset', 'redemarrer', 'reiniciar', 'neustarten', 'actualiser', 'actualizar'],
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

export function extractGoalParameters(goal: string): Record<string, string> {
  const out: Record<string, string> = {};
  const quoted = goal.match(/["']([^"']+)["']/);
  if (quoted?.[1]) out.value = quoted[1];
  const email = goal.match(/\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/);
  if (email?.[1]) out.email = email[1];
  const host = goal.match(/\b((?:[a-z0-9-]+\.)+[a-z]{2,})(?::\d+)?\b/i);
  if (host?.[1] && !email?.[1]?.endsWith(host[1])) {
    out.host = host[1];
    out.server = host[1];
  } else if (out.value && /\./.test(out.value) && !/@/.test(out.value)) {
    out.host = out.value;
    out.server = out.value;
  }
  return out;
}

export function applyRecipeTemplate(raw: string | undefined, params: Record<string, string>): string | undefined {
  if (!raw) return raw;
  return raw.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key) => {
    const k = String(key).toLowerCase();
    return params[k] ?? params.value ?? match;
  });
}

export function parameterizeStepText(raw: string | undefined): string | undefined {
  if (!raw) return raw;
  if (/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(raw.trim())) {
    return '{{email}}';
  }
  if (/^(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?$/i.test(raw.trim()) && !/\.(msc|cpl|exe)$/i.test(raw.trim())) {
    return '{{host}}';
  }
  return raw;
}

export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

export function normalizeUiText(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function fuzzyTokenMatchesText(token: string, targetText: string): boolean {
  const t = normalizeUiText(token);
  const haystack = normalizeUiText(targetText);
  if (haystack.includes(t)) return true;
  if (t.length < 4) return false;
  const words = haystack.split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
  const maxEdits = t.length >= 7 ? 2 : 1;
  for (const w of words) {
    if (Math.abs(w.length - t.length) > maxEdits) continue;
    if (levenshteinDistance(t, w) <= maxEdits) return true;
  }
  return false;
}

const SECURITY_BLOCKING_MODAL_RE =
  /\b(user account control|windows security|windows protected your pc|enter network credentials|smartscreen|do you want to allow this app)\b/i;

const BENIGN_DISMISS_BUTTON_RE =
  /^(remind me later|not now|maybe later|skip for now|no thanks|accept all cookies|accept cookies|dismiss|got it)$/i;

export function detectBlockingPopup(
  goal: string,
  windowTitle: string | undefined,
  indexedUiTree: IndexedUiElement[],
  displayBounds?: DisplayBoundsBox
): ComputerUseProposal | null {
  const goalLower = goal.toLowerCase();
  const titleText = (windowTitle || '').trim();
  const allText = `${titleText} ${indexedUiTree.map((e) => e.name).join(' ')}`;

  // 1. Unexpected Security / UAC / Credential Modal -> immediate safe human escalation
  if (SECURITY_BLOCKING_MODAL_RE.test(allText) && !/\b(uac|credential|smartscreen|security)\b/i.test(goalLower)) {
    return assessComputerUseRisk({
      action: 'escalate',
      windowTitle: titleText || undefined,
      targetLabel: titleText || 'Security / UAC Prompt Detected',
      expectedOutcome: 'Halts automation so a human IT technician can review the security/elevation prompt.',
      confidence: 0.99,
      reasoning: `Unexpected security/UAC/credential prompt detected ("${titleText || 'Elevation Dialog'}"). Escalating to human IT technician per zero-trust policy.`,
      providerUsed: 'cu8-popup-interceptor',
    });
  }

  // 2. Benign nuisance modal ("Remind me later", "Not now", "Accept all cookies") -> auto-dismiss
  if (!/\b(remind|cookie|update|skip|dismiss)\b/i.test(goalLower)) {
    const dismissBtn = indexedUiTree.find(
      (el) =>
        el.isEnabled !== false &&
        INTERACTIVE_CONTROL_TYPES.has((el.controlType || '').toLowerCase()) &&
        BENIGN_DISMISS_BUTTON_RE.test(el.name.trim())
    );
    if (dismissBtn) {
      return assessComputerUseRisk({
        action: 'click',
        x: dismissBtn.cx,
        y: dismissBtn.cy,
        displayBounds,
        elementId: dismissBtn.id,
        snappedElement: dismissBtn.name,
        targetName: dismissBtn.name,
        controlType: dismissBtn.controlType,
        windowTitle: titleText || undefined,
        targetLabel: `[#${dismissBtn.id}] ${dismissBtn.name} (Auto-Dismiss Nuisance Popup)`,
        expectedOutcome: `Dismisses blocking popup via "${dismissBtn.name}" so the workflow can resume.`,
        confidence: 0.95,
        reasoning: `Detected benign blocking popup button "${dismissBtn.name}". Dismissing obstacle automatically before continuing goal.`,
        providerUsed: 'cu8-popup-interceptor',
      });
    }
  }

  return null;
}

export function resolveRelativeAnchorTarget(
  goal: string,
  indexedUiTree: IndexedUiElement[],
  ocrBlocks: OcrTextBlock[],
  displayBounds?: DisplayBoundsBox,
  windowTitle?: string
): ComputerUseProposal | null {
  const m = goal.match(
    /(?:click|toggle|press|select|enable|disable|check|uncheck)\s+(?:the\s+)?(.+?)\s+(next to|beside|to the right of|right of|left of|below|under|above)\s+(?:the\s+)?(.+)$/i
  );
  if (!m) return null;
  const targetPhrase = m[1].trim().toLowerCase();
  const relation = m[2].trim().toLowerCase();
  const anchorPhrase = m[3].replace(/[.?!]+$/, '').trim().toLowerCase();
  if (!targetPhrase || !anchorPhrase) return null;

  const anchorUia = indexedUiTree.find((el) => fuzzyTokenMatchesText(anchorPhrase, el.name) || el.name.toLowerCase().includes(anchorPhrase));
  const anchorOcr = !anchorUia
    ? ocrBlocks.find((b) => fuzzyTokenMatchesText(anchorPhrase, b.text) || b.text.toLowerCase().includes(anchorPhrase))
    : undefined;
  if (!anchorUia && !anchorOcr) return null;

  const ax = anchorUia ? anchorUia.cx : clamp01(anchorOcr!.x + anchorOcr!.width / 2);
  const ay = anchorUia ? anchorUia.cy : clamp01(anchorOcr!.y + anchorOcr!.height / 2);
  const anchorName = anchorUia ? anchorUia.name : anchorOcr!.text;

  const targetWords = targetPhrase.split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
  const candidates = indexedUiTree
    .filter((el) => {
      if (el.isEnabled === false) return false;
      if (anchorUia && el.id === anchorUia.id) return false;
      const ct = (el.controlType || '').toLowerCase();
      if (!INTERACTIVE_CONTROL_TYPES.has(ct)) return false;
      const combined = `${el.name} ${ct}`.toLowerCase();
      return targetWords.some((tw) => fuzzyTokenMatchesText(tw, combined));
    })
    .map((el) => {
      const dx = el.cx - ax;
      const dy = el.cy - ay;
      let validDir = false;
      let score = Infinity;
      if (relation === 'next to' || relation === 'beside') {
        validDir = Math.abs(dy) <= 0.06;
        score = Math.abs(dy) * 6 + Math.abs(dx);
      } else if (relation === 'right of' || relation === 'to the right of') {
        validDir = dx > 0 && Math.abs(dy) <= 0.06;
        score = Math.abs(dy) * 6 + dx;
      } else if (relation === 'left of') {
        validDir = dx < 0 && Math.abs(dy) <= 0.06;
        score = Math.abs(dy) * 6 + Math.abs(dx);
      } else if (relation === 'below' || relation === 'under') {
        validDir = dy > 0 && Math.abs(dx) <= 0.16;
        score = Math.abs(dx) * 4 + dy;
      } else if (relation === 'above') {
        validDir = dy < 0 && Math.abs(dx) <= 0.16;
        score = Math.abs(dx) * 4 + Math.abs(dy);
      }
      return { el, validDir, score };
    })
    .filter((c) => c.validDir)
    .sort((a, b) => a.score - b.score);

  const winner = candidates[0]?.el;
  if (!winner) return null;

  return assessComputerUseRisk({
    action: 'click',
    x: winner.cx,
    y: winner.cy,
    displayBounds,
    elementId: winner.id,
    snappedElement: winner.name,
    targetName: winner.name,
    controlType: winner.controlType,
    windowTitle,
    targetLabel: `[#${winner.id}] ${winner.name} (${relation} "${anchorName}")`,
    expectedOutcome: `Clicks "${winner.name}" spatially aligned ${relation} "${anchorName}".`,
    confidence: 0.97,
    reasoning: `Disambiguated repeated control "${winner.name}" using spatial anchor "${anchorName}" (${relation}) at (${winner.cx}, ${winner.cy}).`,
    providerUsed: 'cu8-spatial-anchor',
  });
}

export function checkIdempotentAlreadySatisfied(
  goal: string,
  indexedUiTree: IndexedUiElement[],
  windowTitle?: string
): ComputerUseProposal | null {
  if (!indexedUiTree.length) return null;
  const g = goal.trim();
  const gLower = g.toLowerCase();

  // 1. Idempotent Toggle / CheckBox verification (never accidentally flip an already-ON switch to OFF)
  const wantsOff = /\b(disable|turn\s+off|switch\s+off|deactivate|uncheck)\b/i.test(gLower);
  const wantsOn = !wantsOff && /\b(enable|turn\s+on|switch\s+on|activate|check)\b/i.test(gLower);
  if (wantsOn || wantsOff) {
    const desired = wantsOn ? 'on' : 'off';
    const targetWords = gLower
      .replace(/\b(enable|disable|turn\s+on|turn\s+off|switch\s+on|switch\s+off|activate|deactivate|check|uncheck|toggle|the|button|switch|checkbox|option|setting)\b/gi, ' ')
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3);
    if (targetWords.length > 0) {
      const toggleCandidates = indexedUiTree
        .filter((el) => {
          const ct = (el.controlType || '').toLowerCase();
          if (ct !== 'checkbox' && ct !== 'toggleswitch') return false;
          const st = (el.toggleState || el.value || '').toString().trim().toLowerCase();
          return st === 'on' || st === 'off' || st === 'checked' || st === 'unchecked' || st === 'true' || st === 'false';
        })
        .map((el) => {
          const hits = targetWords.filter((w) => fuzzyTokenMatchesText(w, el.name)).length;
          return { el, score: hits / targetWords.length };
        })
        .filter((x) => x.score >= 0.5)
        .sort((a, b) => b.score - a.score);

      const bestToggle = toggleCandidates[0]?.el;
      if (bestToggle) {
        const rawState = (bestToggle.toggleState || bestToggle.value || '').toString().trim().toLowerCase();
        const normalizedState =
          rawState === 'on' || rawState === 'checked' || rawState === 'true'
            ? 'on'
            : rawState === 'off' || rawState === 'unchecked' || rawState === 'false'
            ? 'off'
            : null;
        if (normalizedState === desired) {
          return assessComputerUseRisk({
            action: 'done',
            windowTitle,
            elementId: bestToggle.id,
            snappedElement: bestToggle.name,
            targetName: bestToggle.name,
            controlType: bestToggle.controlType,
            targetLabel: `[#${bestToggle.id}] ${bestToggle.name} (Already ${desired.toUpperCase()})`,
            expectedOutcome: `No action needed: "${bestToggle.name}" is already ${desired.toUpperCase()}.`,
            confidence: 0.98,
            reasoning: `Idempotent UIA state check confirmed "${bestToggle.name}" already has toggleState="${normalizedState}". Skipping click to avoid accidentally flipping it to "${desired === 'on' ? 'off' : 'on'}".`,
            providerUsed: 'cu9-idempotent-state-check',
          });
        }
      }
    }
  }

  // 2. Idempotent Edit / ComboBox value check (skip redundant re-typing when field already has exact target value)
  const valMatch = g.match(/(?:type|enter|set|change|write)\s+["']([^"']+)["']\s+(?:in|into|for|on)\s+(?:the\s+)?(.+)$/i);
  if (valMatch?.[1] && valMatch?.[2]) {
    const wantedValue = valMatch[1].trim();
    const fieldTokens = valMatch[2]
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3 && !['the', 'field', 'box', 'input', 'textbox', 'text'].includes(w));
    if (fieldTokens.length > 0) {
      const matchedField = indexedUiTree.find((el) => {
        const ct = (el.controlType || '').toLowerCase();
        if (ct !== 'edit' && ct !== 'combobox') return false;
        if (!el.value) return false;
        const hits = fieldTokens.filter((w) => fuzzyTokenMatchesText(w, el.name)).length;
        return hits / fieldTokens.length >= 0.5;
      });
      if (matchedField && matchedField.value?.trim().toLowerCase() === wantedValue.toLowerCase()) {
        return assessComputerUseRisk({
          action: 'done',
          windowTitle,
          elementId: matchedField.id,
          snappedElement: matchedField.name,
          targetName: matchedField.name,
          controlType: matchedField.controlType,
          targetLabel: `[#${matchedField.id}] ${matchedField.name} (Already "${wantedValue}")`,
          expectedOutcome: `No action needed: "${matchedField.name}" already contains "${wantedValue}".`,
          confidence: 0.97,
          reasoning: `Idempotent UIA value check confirmed "${matchedField.name}" already equals "${matchedField.value}". Skipping redundant input.`,
          providerUsed: 'cu9-idempotent-state-check',
        });
      }
    }
  }

  return null;
}

export function planWindowLifecycleAction(
  goal: string,
  openWindows: OpenDesktopWindow[],
  currentWindowTitle?: string
): ComputerUseProposal | null {
  const m = goal.trim().match(/^(maximize|minimize|restore|close)\s+(?:the\s+)?(.+?)(?:\s+window)?$/i);
  if (!m?.[1] || !m?.[2]) return null;
  const op = m[1].toLowerCase() as 'maximize' | 'minimize' | 'restore' | 'close';
  const rawTarget = m[2].replace(/[.?!]+$/, '').trim();
  if (!rawTarget) return null;
  // Let keyboard-first Escape handle generic dialog/popup/modal dismissal
  if (op === 'close' && /^(this\s+)?(popup|dialog|modal|menu|alert|banner)$/i.test(rawTarget)) {
    return null;
  }
  const matchedWin = openWindows.find(
    (w) =>
      w.title.toLowerCase().includes(rawTarget.toLowerCase()) ||
      w.processName.toLowerCase().includes(rawTarget.toLowerCase()) ||
      fuzzyTokenMatchesText(rawTarget, w.title)
  );
  const resolvedTitle = matchedWin?.title || rawTarget;
  return assessComputerUseRisk({
    action: 'window_action',
    windowOp: op,
    windowTitle: resolvedTitle,
    targetName: resolvedTitle,
    targetLabel: `${op.charAt(0).toUpperCase() + op.slice(1)} Window: ${resolvedTitle}`,
    expectedOutcome: `Executes native OS ${op} on "${resolvedTitle}"${currentWindowTitle ? ` (currently "${currentWindowTitle}")` : ''}.`,
    confidence: 0.96,
    reasoning: `Uses native Rust Win32/macOS window_action (${op}) on "${resolvedTitle}" instead of hunting for tiny window chrome buttons.`,
    providerUsed: 'cu9-window-lifecycle',
  });
}

export function planUiReadValueAction(
  goal: string,
  indexedUiTree: IndexedUiElement[],
  windowTitle?: string
): ComputerUseProposal | null {
  if (!indexedUiTree.length) return null;
  const m = goal.trim().match(/^(?:read|get|extract|inspect)\s+(?:the\s+)?(?:current\s+)?(.+?)(?:\s+(?:value|status|state|field|text))?$/i);
  if (!m?.[1]) return null;
  const targetTokens = m[1]
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 2 && !['the', 'from', 'value', 'field', 'current', 'text'].includes(w));
  if (targetTokens.length === 0) return null;

  const scored = indexedUiTree
    .map((el) => {
      const hits = targetTokens.filter((w) => fuzzyTokenMatchesText(w, el.name)).length;
      return { el, score: hits / targetTokens.length };
    })
    .filter((x) => x.score >= 0.5)
    .sort((a, b) => b.score - a.score);

  const winner = scored[0]?.el;
  if (!winner) return null;
  const capturedVal = winner.value ?? winner.toggleState ?? undefined;
  return assessComputerUseRisk({
    action: 'ui_read_value',
    targetName: winner.name,
    controlType: winner.controlType,
    readValue: capturedVal ? String(capturedVal) : undefined,
    elementId: winner.id,
    snappedElement: winner.name,
    windowTitle,
    targetLabel: `[#${winner.id}] Read ${winner.name}${capturedVal ? ` ("${capturedVal}")` : ''}`,
    expectedOutcome: `Reads structured UIA ValuePattern/ToggleState from "${winner.name}".`,
    confidence: 0.96,
    reasoning: `Extracts live control value from "${winner.name}" via native ui_read_value without OCR noise.${capturedVal ? ` Snapshot value: "${capturedVal}".` : ''}`,
    providerUsed: 'cu9-ui-read-value',
  });
}

export function planMultiFieldFormBatch(
  goal: string,
  indexedUiTree: IndexedUiElement[],
  displayBounds?: DisplayBoundsBox,
  windowTitle?: string
): ComputerUseProposal | null {
  if (!indexedUiTree.length) return null;
  const trimmed = goal.trim();
  // Match 2+ assignments like: Host with "vpn.acme.com" and Port with "51820"
  const pairRegex = /([a-zA-Z][a-zA-Z0-9 _-]{1,30}?)\s+(?:with|to|=|as)?\s*["']([^"']+)["']/gi;
  const pairs: Array<{ fieldPhrase: string; value: string }> = [];
  let match: RegExpExecArray | null;
  while ((match = pairRegex.exec(trimmed)) !== null) {
    const cleanedField = match[1]
      .replace(/^(?:fill|enter|set|type|put|input|update|change|and|then|,|\s)+/i, '')
      .replace(/\b(?:field|box|input|textbox|with|to|as)$/i, '')
      .trim();
    const val = match[2];
    if (cleanedField.length >= 2 && val.length > 0) {
      pairs.push({ fieldPhrase: cleanedField, value: val });
    }
  }
  if (pairs.length < 2) return null;

  const editableControls = indexedUiTree.filter((el) => {
    if (el.isEnabled === false) return false;
    const ct = (el.controlType || '').toLowerCase();
    return ct === 'edit' || ct === 'combobox';
  });
  if (editableControls.length < 2) return null;

  const chainedActions: ComputerUseMicroAction[] = [];
  const matchedLabels: string[] = [];
  const usedIds = new Set<number>();

  for (const pair of pairs) {
    const tokens = pair.fieldPhrase
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 2);
    if (!tokens.length) continue;

    const best = editableControls
      .filter((el) => !usedIds.has(el.id))
      .map((el) => {
        const hits = tokens.filter((t) => fuzzyTokenMatchesText(t, el.name)).length;
        return { el, score: hits / tokens.length };
      })
      .filter((x) => x.score >= 0.5)
      .sort((a, b) => b.score - a.score)[0]?.el;

    if (!best) return null;
    usedIds.add(best.id);
    const prefersPaste = pair.value.length >= 24 || /:\/\/|\\|[^\x20-\x7E]/.test(pair.value);
    chainedActions.push({
      type: prefersPaste ? 'paste_text' : 'type',
      x: best.cx,
      y: best.cy,
      text: pair.value,
      replaceExisting: true,
      targetName: best.name,
    });
    matchedLabels.push(`${best.name}="${pair.value}"`);
  }

  if (chainedActions.length < 2) return null;

  // Optional trailing submit button ("then click Save" / "and press Apply")
  const submitMatch = trimmed.match(/(?:then|and)\s+(?:click|press|hit|tap)\s+(?:the\s+)?["']?([a-zA-Z0-9 _-]+?)["']?(?:\s+button)?[.?!]*$/i);
  if (submitMatch?.[1]) {
    const btnTokens = submitMatch[1]
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 2);
    const btn = indexedUiTree.find((el) => {
      if (el.isEnabled === false || usedIds.has(el.id)) return false;
      const ct = (el.controlType || '').toLowerCase();
      if (ct !== 'button' && ct !== 'menuitem' && ct !== 'hyperlink') return false;
      const hits = btnTokens.filter((t) => fuzzyTokenMatchesText(t, el.name)).length;
      return btnTokens.length > 0 && hits / btnTokens.length >= 0.5;
    });
    if (btn) {
      chainedActions.push({
        type: 'click',
        x: btn.cx,
        y: btn.cy,
        targetName: btn.name,
      });
      matchedLabels.push(`Click "${btn.name}"`);
    }
  }

  return assessComputerUseRisk({
    action: 'batch',
    chainedActions,
    displayBounds,
    windowTitle,
    targetLabel: `Atomic Form Fill (${matchedLabels.join(' -> ')})`,
    expectedOutcome: `Fills ${pairs.length} form field(s) cleanly in a single atomic batch${chainedActions.length > pairs.length ? ' and submits the form' : ''}.`,
    confidence: 0.96,
    reasoning: `Resolved ${pairs.length} editable UIA fields in one atomic Computer-Use 9.0 form batch: ${matchedLabels.join(', ')}.`,
    providerUsed: 'cu9-form-batcher',
  });
}

export function resolveDropdownSelectTarget(
  goal: string,
  indexedUiTree: IndexedUiElement[],
  displayBounds?: DisplayBoundsBox,
  windowTitle?: string
): ComputerUseProposal | null {
  if (!indexedUiTree.length) return null;
  const m = goal.trim().match(
    /^(?:select|choose|pick|set)\s+["']([^"']+)["']\s+(?:from|in|under|on)\s+(?:the\s+)?(.+?)(?:\s+(?:dropdown|combobox|combo\s*box|menu|list|selector|picker))?[.?!]*$/i
  );
  if (!m?.[1] || !m?.[2]) return null;
  const optionValue = m[1].trim();
  const targetTokens = m[2]
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 2 && !['the', 'dropdown', 'combobox', 'menu', 'list'].includes(w));
  if (!optionValue || targetTokens.length === 0) return null;

  const candidates = indexedUiTree
    .filter((el) => {
      if (el.isEnabled === false) return false;
      const ct = (el.controlType || '').toLowerCase();
      return ct === 'combobox' || ct === 'listbox' || ct === 'button' || ct === 'menuitem' || ct === 'splitbutton';
    })
    .map((el) => {
      const ct = (el.controlType || '').toLowerCase();
      const hits = targetTokens.filter((t) => fuzzyTokenMatchesText(t, el.name)).length;
      const base = hits / targetTokens.length;
      const comboBoost = ct === 'combobox' || ct === 'listbox' ? 1.4 : 0.9;
      return { el, score: base * comboBoost };
    })
    .filter((x) => x.score >= 0.5)
    .sort((a, b) => b.score - a.score);

  const winner = candidates[0]?.el;
  if (!winner) return null;

  return assessComputerUseRisk({
    action: 'ui_select',
    targetName: winner.name,
    optionValue,
    controlType: winner.controlType,
    x: winner.cx,
    y: winner.cy,
    displayBounds,
    elementId: winner.id,
    snappedElement: winner.name,
    windowTitle,
    targetLabel: `[#${winner.id}] ${winner.name} -> "${optionValue}" (Native ui_select)`,
    expectedOutcome: `Expands "${winner.name}" via UIA ExpandCollapsePattern and selects "${optionValue}".`,
    confidence: 0.97,
    reasoning: `Uses native Rust ui_select primitive on ComboBox "${winner.name}" to choose "${optionValue}" reliably without brittle popup coordinates.`,
    providerUsed: 'cu9-dropdown-select',
  });
}

export function planFileDialogAction(
  goal: string,
  indexedUiTree: IndexedUiElement[],
  displayBounds?: DisplayBoundsBox,
  windowTitle?: string
): ComputerUseProposal | null {
  if (!indexedUiTree.length) return null;
  const titleLooksLikeDialog = /\b(open|save\s+as|select\s+file|choose\s+file|attach|browse|export)\b/i.test(
    windowTitle || ''
  );
  const fileNameBox = indexedUiTree.find((el) => {
    if (el.isEnabled === false) return false;
    const ct = (el.controlType || '').toLowerCase();
    if (ct !== 'edit' && ct !== 'combobox') return false;
    return /^(file\s*name:?|filename|save\s*as:?|path)$/i.test(el.name.trim());
  });
  if (!fileNameBox && !titleLooksLikeDialog) return null;
  if (!fileNameBox) return null;

  const winPath = goal.match(/([A-Za-z]:\\[^\s"']+)/);
  const unixPath = !winPath ? goal.match(/((?:\/[A-Za-z0-9._-]+){2,})/) : null;
  const quotedFile = !winPath && !unixPath ? goal.match(/["']([^"']+\.[a-zA-Z0-9]{1,6})["']/) : null;
  const targetPath = (winPath?.[1] || unixPath?.[1] || quotedFile?.[1] || '').trim();
  if (!targetPath) return null;

  const sensitivePath = /(\\windows\\system32\\config|\/etc\/shadow|\.ssh\/id_rsa|\\sam\b)/i.test(targetPath);
  const chainedActions: ComputerUseMicroAction[] = [
    {
      type: 'paste_text',
      x: fileNameBox.cx,
      y: fileNameBox.cy,
      text: targetPath,
      replaceExisting: true,
      pressEnter: true,
      targetName: fileNameBox.name,
    },
  ];

  return assessComputerUseRisk({
    action: 'batch',
    chainedActions,
    text: targetPath,
    displayBounds,
    windowTitle,
    elementId: fileNameBox.id,
    snappedElement: fileNameBox.name,
    targetLabel: `File Dialog Auto-Navigate -> "${targetPath}"${sensitivePath ? ' (sensitive system credential path)' : ''}`,
    expectedOutcome: `Pastes full path "${targetPath}" directly into "${fileNameBox.name}" and submits with Enter (bypassing folder-tree browsing).`,
    confidence: 0.97,
    reasoning: `Detected native OS File Dialog ("${windowTitle || 'File Dialog'}") with "${fileNameBox.name}" field. Injecting exact path "${targetPath}" directly via paste_text + Enter.`,
    providerUsed: 'cu10-file-dialog',
  });
}

export function planDirectLaunchAction(
  goal: string,
  openWindows: OpenDesktopWindow[],
  stepHistory: ComputerUseStepHistoryEntry[]
): ComputerUseProposal | null {
  const g = goal.trim();

  // 1. Wait for screen to stabilize (anti-animation / splash-screen guard)
  if (
    /^wait\s+(?:for|until)\s+(?:the\s+)?(?:screen|page|ui|app|loading|animation)\s+(?:to\s+)?(?:stabilize|settle|stop\s+loading|finish\s+loading|load)[.?!]*$/i.test(
      g
    ) &&
    !stepHistory.some((s) => s.action === 'wait_for_screen_stable')
  ) {
    return assessComputerUseRisk({
      action: 'wait_for_screen_stable',
      waitMs: 4000,
      targetLabel: 'Wait for Screen to Stabilize (max 4s)',
      expectedOutcome: 'Polls UI signature every 250ms until two consecutive snapshots match.',
      confidence: 0.96,
      reasoning: 'Uses native wait_for_screen_stable primitive to avoid clicking mid-animation or during app splash screens.',
      providerUsed: 'cu10-screen-stable',
    });
  }

  // 2. Direct deep-link URL launch (https://, http://, ms-settings:, mailto:, or blocked schemes for safety test)
  const urlMatch = g.match(
    /^(?:open|navigate\s+to|go\s+to|launch|visit)\s+["']?((?:https?:\/\/|ms-settings:|mailto:|javascript:|file:\/\/|data:)[^\s"']+)["']?[.?!]*$/i
  );
  if (urlMatch?.[1] && !stepHistory.some((s) => s.action === 'launch_url')) {
    const rawUrl = urlMatch[1].trim();
    return assessComputerUseRisk({
      action: 'launch_url',
      url: rawUrl,
      targetLabel: `Launch URL: ${rawUrl}`,
      expectedOutcome: `Opens "${rawUrl}" directly via native OS protocol handler without browser bar clicking.`,
      confidence: 0.97,
      reasoning: `Launches "${rawUrl}" directly via zero-click Rust launch_url primitive.`,
      providerUsed: 'cu10-direct-launch',
    });
  }

  // 3. Direct enterprise application launch (only if not already running in openWindows)
  const appMatch = g.match(
    /^(?:launch|start|open)\s+(?:the\s+)?(microsoft\s+outlook|outlook|microsoft\s+teams|teams|slack|google\s+chrome|chrome|microsoft\s+edge|edge|wireguard|notepad|calculator|calc|cmd\.exe|cmd|powershell\.exe|powershell)(?:\s+app)?[.?!]*$/i
  );
  if (appMatch?.[1] && !stepHistory.some((s) => s.action === 'launch_app')) {
    const appName = appMatch[1].trim();
    const alreadyOpen = openWindows.some(
      (w) =>
        w.title.toLowerCase().includes(appName.toLowerCase()) ||
        w.processName.toLowerCase().includes(appName.toLowerCase().replace(/^microsoft\s+/, ''))
    );
    if (!alreadyOpen) {
      return assessComputerUseRisk({
        action: 'launch_app',
        appName,
        targetName: appName,
        targetLabel: `Launch App: ${appName}`,
        expectedOutcome: `Launches "${appName}" directly via native Rust allowlisted app launcher.`,
        confidence: 0.96,
        reasoning: `Target application "${appName}" is not currently open. Launching directly via safe Rust launch_app primitive.`,
        providerUsed: 'cu10-direct-launch',
      });
    }
  }

  return null;
}

export function planContextMenuAction(
  goal: string,
  indexedUiTree: IndexedUiElement[],
  displayBounds?: DisplayBoundsBox,
  windowTitle?: string,
  stepHistory: ComputerUseStepHistoryEntry[] = [],
  preferNativeInvoke?: boolean
): ComputerUseProposal | null {
  if (!indexedUiTree.length) return null;
  const m = goal.trim().match(
    /^right[\s-]?click\s+(?:on\s+)?(?:the\s+)?(.+?)\s+(?:and|then|,)\s+(?:select|click|choose|press)\s+(?:the\s+)?["']?(.+?)["']?[.?!]*$/i
  );
  if (!m?.[1] || !m?.[2]) return null;
  const targetPhrase = m[1].trim();
  const menuPhrase = m[2].trim();

  const didRightClick = stepHistory.some((s) => s.action === 'right_click');
  const didMenuClick = stepHistory.some(
    (s) =>
      (s.action === 'click' || s.action === 'ui_invoke') &&
      (s.targetLabel || '').toLowerCase().includes(menuPhrase.toLowerCase())
  );

  if (didRightClick && didMenuClick) {
    return assessComputerUseRisk({
      action: 'done',
      windowTitle,
      targetLabel: `Context Menu Action "${menuPhrase}" Complete`,
      expectedOutcome: `Completed right-click "${targetPhrase}" -> "${menuPhrase}".`,
      confidence: 0.96,
      reasoning: `Both stages of right-click context menu workflow ("${targetPhrase}" -> "${menuPhrase}") have been executed.`,
      providerUsed: 'cu10-context-menu',
    });
  }

  if (!didRightClick) {
    const tokens = targetPhrase
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 2);
    const bestTarget = indexedUiTree
      .filter((el) => el.isEnabled !== false)
      .map((el) => {
        const hits = tokens.filter((t) => fuzzyTokenMatchesText(t, el.name)).length;
        return { el, score: tokens.length ? hits / tokens.length : 0 };
      })
      .filter((x) => x.score >= 0.5)
      .sort((a, b) => b.score - a.score)[0]?.el;
    if (!bestTarget) return null;

    return assessComputerUseRisk({
      action: 'right_click',
      x: bestTarget.cx,
      y: bestTarget.cy,
      displayBounds,
      elementId: bestTarget.id,
      snappedElement: bestTarget.name,
      targetName: bestTarget.name,
      controlType: bestTarget.controlType,
      windowTitle,
      targetLabel: `[#${bestTarget.id}] Right-Click "${bestTarget.name}" (Step 1/2 -> "${menuPhrase}")`,
      expectedOutcome: `Opens context menu for "${bestTarget.name}" so "${menuPhrase}" can be selected.`,
      confidence: 0.96,
      reasoning: `Context-menu workflow Step 1/2: right-clicking "${bestTarget.name}" at (${bestTarget.cx}, ${bestTarget.cy}) to reveal "${menuPhrase}".`,
      providerUsed: 'cu10-context-menu',
    });
  }

  // Step 2: Select the context menu item from the newly opened MenuItem tree
  const menuTokens = menuPhrase
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 2);
  const bestItem = indexedUiTree
    .filter((el) => el.isEnabled !== false)
    .map((el) => {
      const ct = (el.controlType || '').toLowerCase();
      const hits = menuTokens.filter((t) => fuzzyTokenMatchesText(t, el.name)).length;
      const base = menuTokens.length ? hits / menuTokens.length : 0;
      const menuBoost = ct === 'menuitem' ? 1.5 : 0.9;
      return { el, score: base * menuBoost };
    })
    .filter((x) => x.score >= 0.5)
    .sort((a, b) => b.score - a.score)[0]?.el;
  if (!bestItem) return null;

  return assessComputerUseRisk({
    action: preferNativeInvoke ? 'ui_invoke' : 'click',
    x: bestItem.cx,
    y: bestItem.cy,
    displayBounds,
    elementId: bestItem.id,
    snappedElement: bestItem.name,
    targetName: bestItem.name,
    controlType: bestItem.controlType,
    windowTitle,
    targetLabel: `[#${bestItem.id}] Context Menu -> "${bestItem.name}" (Step 2/2)`,
    expectedOutcome: `Executes context menu item "${bestItem.name}" on "${targetPhrase}".`,
    confidence: 0.97,
    reasoning: `Context-menu workflow Step 2/2: selecting "${bestItem.name}" (${bestItem.controlType}) from active context menu.`,
    providerUsed: 'cu10-context-menu',
  });
}

export function planTreeOrTabNavigation(
  goal: string,
  indexedUiTree: IndexedUiElement[],
  displayBounds?: DisplayBoundsBox,
  windowTitle?: string,
  preferNativeInvoke?: boolean
): ComputerUseProposal | null {
  if (!indexedUiTree.length) return null;
  const g = goal.trim();

  // 1. Hierarchical Tree Path ("Expand Network adapters > Intel Wi-Fi 6" or "Navigate Windows Logs > Application")
  if (g.includes('>')) {
    const cleaned = g
      .replace(/^(?:expand|navigate|open|go\s+to|select|click)\s+(?:to\s+)?(?:the\s+)?/i, '')
      .replace(/\s+in\s+[a-zA-Z0-9 _-]+$/i, '')
      .trim();
    const segments = cleaned
      .split(/\s*>\s*/)
      .map((s) => s.replace(/[.?!]+$/, '').trim())
      .filter((s) => s.length >= 2);
    if (segments.length >= 2) {
      const leafPhrase = segments[segments.length - 1];
      const leafTokens = leafPhrase.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
      const leafMatch = indexedUiTree.find((el) => {
        if (el.isEnabled === false) return false;
        const hits = leafTokens.filter((t) => fuzzyTokenMatchesText(t, el.name)).length;
        return leafTokens.length > 0 && hits / leafTokens.length >= 0.6;
      });
      if (leafMatch) {
        return assessComputerUseRisk({
          action: preferNativeInvoke ? 'ui_invoke' : 'click',
          x: leafMatch.cx,
          y: leafMatch.cy,
          displayBounds,
          elementId: leafMatch.id,
          snappedElement: leafMatch.name,
          targetName: leafMatch.name,
          controlType: leafMatch.controlType,
          windowTitle,
          targetLabel: `[#${leafMatch.id}] Tree Leaf "${leafMatch.name}"`,
          expectedOutcome: `Selects leaf tree item "${leafMatch.name}" in path "${segments.join(' > ')}".`,
          confidence: 0.96,
          reasoning: `Leaf node "${leafMatch.name}" is already visible in UIA tree; selecting it directly.`,
          providerUsed: 'cu11-tree-navigator',
        });
      }

      // Leaf not visible yet -> expand the deepest visible ancestor TreeItem
      for (let idx = segments.length - 2; idx >= 0; idx--) {
        const parentPhrase = segments[idx];
        const parentTokens = parentPhrase.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
        const parentMatch = indexedUiTree
          .filter((el) => el.isEnabled !== false)
          .map((el) => {
            const ct = (el.controlType || '').toLowerCase();
            const hits = parentTokens.filter((t) => fuzzyTokenMatchesText(t, el.name)).length;
            const base = parentTokens.length ? hits / parentTokens.length : 0;
            const treeBoost = ct === 'treeitem' ? 1.5 : 0.9;
            return { el, score: base * treeBoost };
          })
          .filter((x) => x.score >= 0.6)
          .sort((a, b) => b.score - a.score)[0]?.el;
        if (parentMatch) {
          return assessComputerUseRisk({
            action: 'ui_expand_tree',
            targetName: parentMatch.name,
            controlType: parentMatch.controlType,
            x: parentMatch.cx,
            y: parentMatch.cy,
            displayBounds,
            elementId: parentMatch.id,
            snappedElement: parentMatch.name,
            windowTitle,
            targetLabel: `[#${parentMatch.id}] Expand Tree "${parentMatch.name}" -> "${leafPhrase}"`,
            expectedOutcome: `Expands collapsed tree branch "${parentMatch.name}" via UIA ExpandCollapsePattern to reveal "${leafPhrase}".`,
            confidence: 0.97,
            reasoning: `Leaf "${leafPhrase}" is not yet visible. Expanding parent tree node "${parentMatch.name}" natively via ui_expand_tree.`,
            providerUsed: 'cu11-tree-navigator',
          });
        }
      }
    }
  }

  // 2. Tab-Strip Navigation ("Switch to Security tab" / "Open Details tab")
  const tabMatch = g.match(/^(?:switch\s+to|open|select|click|go\s+to)\s+(?:the\s+)?["']?([a-zA-Z0-9 _&/-]+?)["']?\s+tab[.?!]*$/i);
  if (tabMatch?.[1]) {
    const tabTokens = tabMatch[1].toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
    const tabEl = indexedUiTree
      .filter((el) => el.isEnabled !== false && (el.controlType || '').toLowerCase() === 'tabitem')
      .map((el) => {
        const hits = tabTokens.filter((t) => fuzzyTokenMatchesText(t, el.name)).length;
        return { el, score: tabTokens.length ? hits / tabTokens.length : 0 };
      })
      .filter((x) => x.score >= 0.5)
      .sort((a, b) => b.score - a.score)[0]?.el;
    if (tabEl) {
      return assessComputerUseRisk({
        action: preferNativeInvoke ? 'ui_invoke' : 'click',
        x: tabEl.cx,
        y: tabEl.cy,
        displayBounds,
        elementId: tabEl.id,
        snappedElement: tabEl.name,
        targetName: tabEl.name,
        controlType: tabEl.controlType,
        windowTitle,
        targetLabel: `[#${tabEl.id}] Tab "${tabEl.name}"`,
        expectedOutcome: `Switches active panel to the "${tabEl.name}" tab.`,
        confidence: 0.97,
        reasoning: `Grounded TabItem "${tabEl.name}" in live UIA strip at (${tabEl.cx}, ${tabEl.cy}).`,
        providerUsed: 'cu11-tab-navigator',
      });
    }
  }

  return null;
}

export function planDragOrSliderAction(
  goal: string,
  indexedUiTree: IndexedUiElement[],
  ocrBlocks: OcrTextBlock[],
  displayBounds?: DisplayBoundsBox,
  windowTitle?: string
): ComputerUseProposal | null {
  const g = goal.trim();

  // 1. Precision Slider Control ("Set Speaker Volume slider to 75%")
  const sliderMatch = g.match(/^(?:set|move|adjust|drag)\s+(?:the\s+)?(.+?)\s+slider\s+to\s+(\d{1,3})\s*%?[.?!]*$/i);
  if (sliderMatch?.[1] && sliderMatch?.[2] && indexedUiTree.length > 0) {
    const pct = Math.max(0, Math.min(100, Number(sliderMatch[2])));
    const tokens = sliderMatch[1].toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
    const slider = indexedUiTree
      .filter((el) => el.isEnabled !== false && (el.controlType || '').toLowerCase() === 'slider')
      .map((el) => {
        const hits = tokens.filter((t) => fuzzyTokenMatchesText(t, el.name)).length;
        return { el, score: tokens.length ? hits / tokens.length : 0 };
      })
      .filter((x) => x.score >= 0.5)
      .sort((a, b) => b.score - a.score)[0]?.el;
    if (slider) {
      const targetX = Number(clamp01(slider.x + (pct / 100) * slider.width).toFixed(4));
      return assessComputerUseRisk({
        action: 'click',
        x: targetX,
        y: slider.cy,
        displayBounds,
        elementId: slider.id,
        snappedElement: slider.name,
        targetName: slider.name,
        controlType: slider.controlType,
        windowTitle,
        targetLabel: `[#${slider.id}] Set "${slider.name}" Slider -> ${pct}%`,
        expectedOutcome: `Moves "${slider.name}" slider thumb precisely to ${pct}% (${targetX}, ${slider.cy}).`,
        confidence: 0.96,
        reasoning: `Computed exact track coordinate (${targetX}, ${slider.cy}) for ${pct}% on Slider "${slider.name}" (x=${slider.x}, w=${slider.width}).`,
        providerUsed: 'cu11-slider-control',
      });
    }
  }

  // 2. Semantic Drag-and-Drop ("Drag vpn.log onto Support Folder")
  const dragMatch = g.match(/^drag\s+(?:the\s+)?["']?(.+?)["']?\s+(?:to|onto|into)\s+(?:the\s+)?["']?(.+?)["']?[.?!]*$/i);
  if (dragMatch?.[1] && dragMatch?.[2]) {
    const findPoint = (phrase: string): { x: number; y: number; name: string } | null => {
      const toks = phrase.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
      if (!toks.length) return null;
      const uia = indexedUiTree
        .filter((el) => el.isEnabled !== false)
        .map((el) => ({ el, score: toks.filter((t) => fuzzyTokenMatchesText(t, el.name)).length / toks.length }))
        .filter((x) => x.score >= 0.5)
        .sort((a, b) => b.score - a.score)[0]?.el;
      if (uia) return { x: uia.cx, y: uia.cy, name: uia.name };
      const ocr = ocrBlocks.find((b) => toks.every((t) => fuzzyTokenMatchesText(t, b.text)));
      if (ocr) return { x: Number(clamp01(ocr.x + ocr.width / 2).toFixed(4)), y: Number(clamp01(ocr.y + ocr.height / 2).toFixed(4)), name: ocr.text };
      return null;
    };
    const src = findPoint(dragMatch[1].trim());
    const dst = findPoint(dragMatch[2].trim());
    if (src && dst && Math.hypot(src.x - dst.x, src.y - dst.y) > 0.01) {
      return assessComputerUseRisk({
        action: 'drag',
        fromX: src.x,
        fromY: src.y,
        x: dst.x,
        y: dst.y,
        displayBounds,
        windowTitle,
        targetLabel: `Drag "${src.name}" -> "${dst.name}"`,
        expectedOutcome: `Drags "${src.name}" smoothly from (${src.x}, ${src.y}) onto "${dst.name}" (${dst.x}, ${dst.y}).`,
        confidence: 0.96,
        reasoning: `Semantically grounded both drag source "${src.name}" and drop target "${dst.name}" in live screen tree.`,
        providerUsed: 'cu11-semantic-drag',
      });
    }
  }

  return null;
}

export function planHoverAction(
  goal: string,
  indexedUiTree: IndexedUiElement[],
  ocrBlocks: OcrTextBlock[],
  displayBounds?: DisplayBoundsBox,
  windowTitle?: string
): ComputerUseProposal | null {
  const m = goal.trim().match(/^hover\s+(?:over\s+)?(?:the\s+)?["']?(.+?)["']?[.?!]*$/i);
  if (!m?.[1]) return null;
  const tokens = m[1].toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
  if (!tokens.length) return null;

  const uia = indexedUiTree
    .filter((el) => el.isEnabled !== false)
    .map((el) => ({ el, score: tokens.filter((t) => fuzzyTokenMatchesText(t, el.name)).length / tokens.length }))
    .filter((x) => x.score >= 0.5)
    .sort((a, b) => b.score - a.score)[0]?.el;
  if (uia) {
    return assessComputerUseRisk({
      action: 'hover',
      x: uia.cx,
      y: uia.cy,
      waitMs: 450,
      displayBounds,
      elementId: uia.id,
      snappedElement: uia.name,
      targetName: uia.name,
      controlType: uia.controlType,
      windowTitle,
      targetLabel: `[#${uia.id}] Hover "${uia.name}"`,
      expectedOutcome: `Hovers cursor over "${uia.name}" for 450ms to reveal hidden flyout menus or row actions.`,
      confidence: 0.96,
      reasoning: `Grounded hover target "${uia.name}" at (${uia.cx}, ${uia.cy}) via native UIA.`,
      providerUsed: 'cu11-hover-reveal',
    });
  }
  const ocr = ocrBlocks.find((b) => tokens.every((t) => fuzzyTokenMatchesText(t, b.text)));
  if (ocr) {
    const cx = Number(clamp01(ocr.x + ocr.width / 2).toFixed(4));
    const cy = Number(clamp01(ocr.y + ocr.height / 2).toFixed(4));
    return assessComputerUseRisk({
      action: 'hover',
      x: cx,
      y: cy,
      waitMs: 450,
      displayBounds,
      windowTitle,
      targetLabel: `Hover "${ocr.text}" (OCR)`,
      expectedOutcome: `Hovers cursor over "${ocr.text}" to reveal flyout menu or tooltip.`,
      confidence: 0.9,
      reasoning: `Grounded hover target "${ocr.text}" at (${cx}, ${cy}) via native OCR.`,
      providerUsed: 'cu11-hover-reveal',
    });
  }
  return null;
}

export function planClipboardExtractAction(
  goal: string,
  platform: string,
  stepHistory: ComputerUseStepHistoryEntry[]
): ComputerUseProposal | null {
  const g = goal.trim();
  if (stepHistory.some((s) => s.action === 'read_clipboard')) return null;
  if (/^(?:read|get|inspect|extract)\s+(?:the\s+)?clipboard(?:\s+(?:contents|text|value))?[.?!]*$/i.test(g)) {
    return assessComputerUseRisk({
      action: 'read_clipboard',
      targetLabel: 'Read OS Clipboard (PII-Redacted)',
      expectedOutcome: 'Reads current clipboard text via native Rust read_clipboard with automatic PII redaction.',
      confidence: 0.97,
      reasoning: 'Extracts clipboard text directly via native read_clipboard primitive without screen OCR.',
      providerUsed: 'cu11-clipboard-read',
    });
  }
  if (/^copy\s+(?:and\s+read\s+)?(?:the\s+)?(?:selected\s+text|error\s+message|dialog\s+text|output)[.?!]*$/i.test(g)) {
    const mod = platform === 'darwin' ? 'meta' : 'ctrl';
    return assessComputerUseRisk({
      action: 'batch',
      chainedActions: [
        { type: 'hotkey', keys: [mod, 'c'] },
        { type: 'wait', durationMs: 120 },
        { type: 'read_clipboard' },
      ],
      targetLabel: `Copy (${mod === 'meta' ? 'Cmd+C' : 'Ctrl+C'}) & Read Clipboard`,
      expectedOutcome: 'Copies active selection/dialog text to clipboard and reads it back cleanly.',
      confidence: 0.95,
      reasoning: 'Atomic copy-and-read batch captures selectable dialog/terminal text when UIA ValuePattern is unavailable.',
      providerUsed: 'cu11-clipboard-read',
    });
  }
  return null;
}

export function planKeyboardShortcutOrTrayAction(
  goal: string,
  platform: string,
  stepHistory: ComputerUseStepHistoryEntry[]
): ComputerUseProposal | null {
  const g = goal.trim();
  const isMac = platform === 'darwin';
  const primaryMod: 'meta' | 'ctrl' = isMac ? 'meta' : 'ctrl';

  // 1. System Tray Icon Invocation ("Open OneDrive in system tray", "Click WireGuard tray icon")
  const trayMatch = g.match(
    /^(?:click|open|select|activate)\s+(?:the\s+)?["']?(.+?)["']?\s+(?:in\s+(?:the\s+)?system\s*tray|tray\s+icon|notification\s+icon)[.?!]*$/i
  );
  if (trayMatch?.[1] && !stepHistory.some((s) => s.action === 'ui_click_tray')) {
    const iconName = trayMatch[1].trim();
    return assessComputerUseRisk({
      action: 'ui_click_tray',
      targetName: iconName,
      targetLabel: `System Tray -> "${iconName}"`,
      expectedOutcome: `Invokes "${iconName}" directly from Shell_TrayWnd / NotifyIconOverflowWindow via UIA.`,
      confidence: 0.96,
      reasoning: `Uses native Rust ui_click_tray primitive to activate "${iconName}" without guessing tray pixel coordinates.`,
      providerUsed: 'cu12-system-tray',
    });
  }

  // 2. Direct UIA Scroll-Into-View ("Scroll to Print Spooler", "Scroll into view Proxy Settings")
  const scrollToMatch = g.match(/^scroll\s+(?:into\s+view\s+|to\s+)(?:the\s+)?["']?(.+?)["']?[.?!]*$/i);
  if (scrollToMatch?.[1] && !stepHistory.some((s) => s.action === 'ui_scroll_into_view')) {
    const itemName = scrollToMatch[1].trim();
    return assessComputerUseRisk({
      action: 'ui_scroll_into_view',
      targetName: itemName,
      targetLabel: `Scroll Into View: "${itemName}"`,
      expectedOutcome: `Scrolls "${itemName}" cleanly into the visible viewport via UIA ScrollItemPattern.`,
      confidence: 0.96,
      reasoning: `Uses deterministic UIA ScrollItemPattern (ui_scroll_into_view) for "${itemName}" instead of blind wheel ticks.`,
      providerUsed: 'cu12-scroll-into-view',
    });
  }

  // 3. Atomic In-Page Find ("Find on page 'ERR_CERT'" / "Search page for 'timeout'")
  const findMatch = g.match(/^(?:find|search)\s+(?:on\s+)?(?:the\s+)?page\s+(?:for\s+)?["']([^"']+)["'][.?!]*$/i);
  if (findMatch?.[1] && stepHistory.length === 0) {
    const query = findMatch[1].trim();
    return assessComputerUseRisk({
      action: 'batch',
      chainedActions: [
        { type: 'hotkey', keys: [primaryMod, 'f'] },
        { type: 'wait', durationMs: 150 },
        { type: 'type', text: query, replaceExisting: true, pressEnter: true },
      ],
      text: query,
      targetLabel: `Find on Page (${isMac ? 'Cmd+F' : 'Ctrl+F'} -> "${query}")`,
      expectedOutcome: `Opens browser/app find bar and highlights "${query}".`,
      confidence: 0.97,
      reasoning: `Cross-platform in-page search batch (${isMac ? 'Cmd+F' : 'Ctrl+F'} -> type "${query}" + Enter).`,
      providerUsed: 'cu12-shortcut-engine',
    });
  }

  // 4. Atomic Select All + Copy + Read Clipboard ("Select all and copy")
  if (/^select\s+all\s+and\s+copy(?:\s+text)?[.?!]*$/i.test(g) && stepHistory.length === 0) {
    return assessComputerUseRisk({
      action: 'batch',
      chainedActions: [
        { type: 'hotkey', keys: [primaryMod, 'a'] },
        { type: 'wait', durationMs: 80 },
        { type: 'hotkey', keys: [primaryMod, 'c'] },
        { type: 'wait', durationMs: 120 },
        { type: 'read_clipboard' },
      ],
      targetLabel: `Select All & Copy (${isMac ? 'Cmd+A -> Cmd+C' : 'Ctrl+A -> Ctrl+C'} -> Read)`,
      expectedOutcome: 'Selects all visible document/dialog text, copies to clipboard, and reads it back safely.',
      confidence: 0.96,
      reasoning: 'Atomic cross-platform Select-All + Copy + Read-Clipboard extraction batch.',
      providerUsed: 'cu12-shortcut-engine',
    });
  }

  // 5. Common Browser/App Navigation Shortcuts (Refresh, New Tab, Next Tab)
  if (/^(?:refresh|reload)\s+(?:the\s+)?(?:page|window|tab|view)[.?!]*$/i.test(g) && stepHistory.length === 0) {
    return assessComputerUseRisk({
      action: isMac ? 'hotkey' : 'key',
      modifiers: isMac ? ['meta'] : undefined,
      key: isMac ? 'r' : 'F5',
      targetLabel: isMac ? 'Reload Page (Cmd+R)' : 'Reload Page (F5)',
      expectedOutcome: 'Refreshes the active page or view immediately.',
      confidence: 0.96,
      reasoning: `Native OS reload shortcut (${isMac ? 'Cmd+R' : 'F5'}).`,
      providerUsed: 'cu12-shortcut-engine',
    });
  }
  if (/^open\s+(?:a\s+)?new\s+(?:browser\s+)?tab[.?!]*$/i.test(g) && stepHistory.length === 0) {
    return assessComputerUseRisk({
      action: 'hotkey',
      modifiers: [primaryMod],
      key: 't',
      targetLabel: `New Tab (${isMac ? 'Cmd+T' : 'Ctrl+T'})`,
      expectedOutcome: 'Opens a new browser tab.',
      confidence: 0.96,
      reasoning: `Cross-platform new tab shortcut (${isMac ? 'Cmd+T' : 'Ctrl+T'}).`,
      providerUsed: 'cu12-shortcut-engine',
    });
  }
  if (/^(?:switch\s+to\s+)?next\s+tab[.?!]*$/i.test(g) && stepHistory.length === 0) {
    return assessComputerUseRisk({
      action: 'hotkey',
      modifiers: ['ctrl'],
      key: 'Tab',
      targetLabel: 'Next Tab (Ctrl+Tab)',
      expectedOutcome: 'Cycles focus to the next tab.',
      confidence: 0.96,
      reasoning: 'Standard Ctrl+Tab tab switcher.',
      providerUsed: 'cu12-shortcut-engine',
    });
  }

  // 6. Explicit Chord Parsing ("Press Ctrl+Shift+T", "Press Alt+F4")
  const chordMatch = g.match(/^press\s+((?:(?:ctrl|control|shift|alt|cmd|meta|win)\s*\+\s*)+[a-z0-9]+|f(?:1[0-2]|[1-9])|escape|enter|tab)[.?!]*$/i);
  if (chordMatch?.[1] && stepHistory.length === 0) {
    const parts = chordMatch[1]
      .split('+')
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length === 1) {
      return assessComputerUseRisk({
        action: 'key',
        key: parts[0],
        targetLabel: `Press Key: ${parts[0]}`,
        expectedOutcome: `Presses keyboard key ${parts[0]}.`,
        confidence: 0.96,
        reasoning: `Direct keyboard key press "${parts[0]}".`,
        providerUsed: 'cu12-shortcut-engine',
      });
    }
    const rawMods = parts.slice(0, -1).map((m) => {
      const l = m.toLowerCase();
      if (l === 'control') return 'ctrl';
      if (l === 'cmd' || l === 'win') return 'meta';
      return l;
    }) as Array<'ctrl' | 'shift' | 'alt' | 'meta'>;
    const finalKey = parts[parts.length - 1];
    return assessComputerUseRisk({
      action: 'hotkey',
      modifiers: rawMods,
      key: finalKey,
      targetLabel: `Press Shortcut: ${parts.join('+')}`,
      expectedOutcome: `Sends keyboard chord ${parts.join('+')}.`,
      confidence: 0.96,
      reasoning: `Direct parsed keyboard shortcut ${parts.join('+')} (evaluated by safety policy).`,
      providerUsed: 'cu12-shortcut-engine',
    });
  }

  return null;
}

export function assessDesktopPreflight(
  preflight: DesktopPreflightState | undefined,
  goal: string
): ComputerUseProposal | null {
  if (!preflight) return null;
  if (preflight.sessionLocked) {
    return assessComputerUseRisk({
      action: 'escalate',
      targetLabel: 'Workstation Locked (Pre-Flight Guard)',
      expectedOutcome: 'Halts GUI input while Windows/macOS lock screen is active and recommends headless playbook or user unlock.',
      confidence: 0.99,
      reasoning:
        preflight.warning ||
        `Pre-flight probe detected locked workstation session for goal "${goal.slice(0, 60)}". Halting synthetic GUI clicks; unlock session or run a headless OS playbook.`,
      providerUsed: 'cu13-preflight-guard',
    });
  }
  if (preflight.uipiBlocked) {
    return assessComputerUseRisk({
      action: 'escalate',
      targetLabel: `UIPI Elevation Mismatch (${preflight.foregroundProcess || 'Elevated Window'})`,
      expectedOutcome: 'Halts non-elevated GUI input against an Administrator window to prevent silent click drops.',
      confidence: 0.99,
      reasoning:
        preflight.warning ||
        `Pre-flight probe detected elevated foreground window "${preflight.foregroundProcess || 'Admin App'}" while agent is non-elevated (Windows UIPI blocks synthetic input). Switch to LocalSystem service elevation or headless OS playbook.`,
      providerUsed: 'cu13-preflight-guard',
    });
  }
  return null;
}

export function planTableRowAction(
  goal: string,
  indexedUiTree: IndexedUiElement[],
  ocrBlocks: OcrTextBlock[],
  displayBounds?: DisplayBoundsBox,
  windowTitle?: string,
  preferNativeInvoke?: boolean
): ComputerUseProposal | null {
  if (!indexedUiTree.length) return null;
  const m = goal.trim().match(
    /^(?:click|press|tap|select|hit)\s+(?:the\s+)?["']?(.+?)["']?\s+(?:for|on|of|in)\s+(?:the\s+)?["']?(.+?)["']?(?:\s+(?:row|entry|item|extension|service|process|adapter))?[.?!]*$/i
  );
  if (!m?.[1] || !m?.[2]) return null;
  const actionPhrase = m[1].trim();
  const rowPhrase = m[2].trim();
  if (!actionPhrase || !rowPhrase) return null;
  // Avoid intercepting dropdown phrasing handled by resolveDropdownSelectTarget
  if (/\b(dropdown|combobox|menu|list|selector)\b/i.test(goal)) return null;

  const rowTokens = normalizeUiText(rowPhrase).split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
  if (!rowTokens.length) return null;

  const anchorUia = indexedUiTree
    .map((el) => ({ el, score: rowTokens.filter((t) => fuzzyTokenMatchesText(t, el.name)).length / rowTokens.length }))
    .filter((x) => x.score >= 0.6)
    .sort((a, b) => b.score - a.score)[0]?.el;
  const anchorOcr = !anchorUia
    ? ocrBlocks.find((b) => rowTokens.every((t) => fuzzyTokenMatchesText(t, b.text)))
    : undefined;
  if (!anchorUia && !anchorOcr) return null;

  const ay = anchorUia ? anchorUia.cy : clamp01(anchorOcr!.y + anchorOcr!.height / 2);
  const anchorName = anchorUia ? anchorUia.name : anchorOcr!.text;
  const actionTokens = normalizeUiText(actionPhrase).split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
  if (!actionTokens.length) return null;

  const expandedActionSets = actionTokens.map((w) => {
    for (const group of Object.values(UI_SYNONYMS)) {
      if (group.includes(w)) return group;
    }
    return [w];
  });

  const rowCandidates = indexedUiTree
    .filter((el) => {
      if (el.isEnabled === false) return false;
      if (anchorUia && el.id === anchorUia.id) return false;
      if (Math.abs(el.cy - ay) > 0.045) return false;
      const ct = (el.controlType || '').toLowerCase();
      return INTERACTIVE_CONTROL_TYPES.has(ct);
    })
    .map((el) => {
      const hits = expandedActionSets.filter((syns) => syns.some((s) => fuzzyTokenMatchesText(s, el.name))).length;
      const score = hits / expandedActionSets.length;
      return { el, score, dy: Math.abs(el.cy - ay) };
    })
    .filter((c) => c.score >= 0.5)
    .sort((a, b) => b.score - a.score || a.dy - b.dy);

  const winner = rowCandidates[0]?.el;
  if (!winner) return null;

  return assessComputerUseRisk({
    action: preferNativeInvoke ? 'ui_invoke' : 'click',
    x: winner.cx,
    y: winner.cy,
    displayBounds,
    elementId: winner.id,
    snappedElement: winner.name,
    targetName: winner.name,
    controlType: winner.controlType,
    windowTitle,
    targetLabel: `[#${winner.id}] ${winner.name} (Row: "${anchorName}")`,
    expectedOutcome: `Activates "${winner.name}" strictly inside the "${anchorName}" table row.`,
    confidence: 0.97,
    reasoning: `Matched row anchor "${anchorName}" (y=${ay.toFixed(3)}) and selected aligned "${winner.name}" button at (${winner.cx}, ${winner.cy}).`,
    providerUsed: 'cu13-table-row-matcher',
  });
}

export function resolvePlaybookFallbackForGuiFailure(
  goal: string,
  stepHistory: ComputerUseStepHistoryEntry[],
  stuckWarning?: string
): ComputerUseProposal | null {
  const g = normalizeUiText(goal);
  const alreadyRan = (id: string) =>
    stepHistory.some(
      (s) =>
        s.action === 'run_playbook' &&
        (s.playbookId === id || (s.targetLabel || '').toLowerCase().includes(id))
    );

  const rules: Array<{ match: RegExp; id: string; label: string; outcome: string }> = [
    { match: /\b(print|spooler|printer|queue)\b/i, id: 'pb-printer-spooler', label: 'Printer Spooler & Queue Repair Playbook', outcome: 'Diagnoses and repairs print spooler service headlessly after stuck GUI clicks.' },
    { match: /\b(dns|resolve|name resolution|nslookup)\b/i, id: 'pb-dns-repair', label: 'DNS Flush & Connectivity Repair Playbook', outcome: 'Flushes DNS cache and verifies resolution headlessly after stuck GUI clicks.' },
    { match: /\b(vpn|wireguard|wifi|wi-fi|ethernet|network|internet)\b/i, id: 'pb-net-diag', label: 'Network & DNS Diagnostic Playbook', outcome: 'Captures routing, adapter, and DNS health headlessly after stuck GUI clicks.' },
    { match: /\b(cpu|memory|ram|slow|freeze|lag|disk|performance)\b/i, id: 'pb-sys-health', label: 'System Health & Process Snapshot Playbook', outcome: 'Captures top CPU/RAM processes headlessly after stuck GUI clicks.' },
    { match: /\b(update|patch|hotfix|windows update)\b/i, id: 'pb-patch-audit', label: 'OS Build & Patch Inventory Audit', outcome: 'Audits pending OS updates headlessly after stuck GUI clicks.' },
    { match: /\b(software|installed app|inventory|program)\b/i, id: 'pb-software-inventory', label: 'Installed Software & Services Audit', outcome: 'Enumerates installed applications and services headlessly after stuck GUI clicks.' },
  ];

  for (const r of rules) {
    if (r.match.test(g) && !alreadyRan(r.id)) {
      return assessComputerUseRisk({
        action: 'run_playbook',
        playbookId: r.id,
        targetLabel: `${r.label} (Stuck-GUI Auto-Bridge)`,
        expectedOutcome: r.outcome,
        confidence: 0.94,
        stuckWarning,
        reasoning: `GUI interaction hit a stuck loop (${stuckWarning || 'repeated no-effect steps'}). Pivoting automatically to deterministic OS playbook "${r.id}" to resolve the ticket reliably.`,
        providerUsed: 'cu13-stuck-playbook-bridge',
      });
    }
  }
  return null;
}

export function getComputerUseCapabilitiesManifest() {
  const rustPrimitives = [
    'move',
    'hover',
    'click',
    'double_click',
    'right_click',
    'drag',
    'mouse_down',
    'mouse_up',
    'scroll',
    'hotkey',
    'key',
    'type',
    'paste_text',
    'read_clipboard',
    'preflight_check',
    'batch',
    'focus_window',
    'window_action',
    'launch_url',
    'launch_app',
    'ui_invoke',
    'ui_toggle',
    'ui_set_value',
    'ui_select',
    'ui_read_value',
    'ui_expand_tree',
    'ui_scroll_into_view',
    'ui_click_tray',
    'wait_for_ui',
    'wait_for_screen_stable',
    'wait',
  ];
  return {
    version: '13.0',
    benchmarkScenarios: 48,
    rustPrimitivesCount: rustPrimitives.length,
    rustPrimitives,
    planningStages: [
      'Stage 0.05: Desktop Pre-Flight Guard (Locked Session & Windows UIPI Elevation Mismatch Protection)',
      'Stage 0: Parameterized Organization Recipe Auto-Replay ({{host}}, {{email}}, {{value}})',
      'Stage 0.1: Blocking Popup & UAC Escalation Guard + 2-Stage Context Menu + Native File Dialog Auto-Nav + Atomic Multi-Field Form Auto-Batcher',
      'Stage 0.2: Compound Multi-Clause Goal Sequencer',
      'Stage 0.29: Direct Safe URL/App Launcher & Anti-Animation wait_for_screen_stable',
      'Stage 0.3: Conditional wait_for_ui Synchronization',
      'Stage 0.35: Idempotent Toggle & Edit Value State Check',
      'Stage 0.4: Native Window Lifecycle (maximize/minimize/restore/close)',
      'Stage 0.42: Native Redacted Clipboard Read & Copy-Extract',
      'Stage 0.43: System Tray Invocation, UIA Scroll-Into-View & Cross-Platform Keyboard Shortcuts',
      'Stage 0.45: Structured UIA Value Read-Back',
      'Stage 0.5: Multi-Window Awareness & Background Window Auto-Focus',
      'Stage 0.75: Keyboard-First Dialog Dismissal (Escape) & Focused Toggle (Space)',
      'Stage 0.83: Hierarchical Tree-View Expansion, Tab-Strip Nav, Semantic Drag/Slider & Hover-to-Reveal',
      'Stage 0.85: Native Dropdown / ComboBox Selection (ui_select)',
      'Stage 0.88: Multi-Column Table Row Action Matcher ("Click End task for Chrome")',
      'Stage 0.9: Spatial Relative-Anchor Disambiguation (next to / below / right of)',
      'Stage 1-3: Cross-Lingual (EN/FR/ES/DE/PT) Fuzzy UIA + WinRT OCR + SoM/Magnetic-Snap Vision LLM + Stuck-GUI Playbook Bridge',
    ],
    safetyGuarantees: [
      'Hard-blocks destructive shell commands (single and inside batches)',
      'Hard-blocks unsafe URL schemes (javascript:, file://) and unallowlisted launch_app shells',
      'Mandatory high-risk human confirmation for passwords, credentials, UAC prompts, and Alt+F4 / Shift+Del',
      'Automatic PII scrubbing before external Vision LLM prompts and secret redaction on clipboard reads',
      'Deterministic post-condition verification (UIA diff, localized ROI diff, structured text/window assertions)',
    ],
  };
}

export function splitCompoundGoal(goal: string): string[] {
  const trimmed = goal.trim();
  if (!trimmed) return [];
  // Protect quoted substrings while splitting on natural multi-step connectors
  const quotes: string[] = [];
  const masked = trimmed.replace(/["'][^"']+["']/g, (m) => {
    quotes.push(m);
    return `__Q${quotes.length - 1}__`;
  });
  const parts = masked
    .split(/\s*(?:,\s*then\b|\band\s+then\b|\bafter\s+that\b|\bthen\b|->|;)\s*/i)
    .map((p) => p.replace(/__Q(\d+)__/g, (_m, idx) => quotes[Number(idx)] || '').trim())
    .filter((p) => p.length >= 3);
  return parts.length >= 2 ? parts.slice(0, 6) : [trimmed];
}

export function computeRollbackAction(
  lastStep: {
    action: string;
    targetLabel?: string;
    targetName?: string;
    controlType?: string;
    scrollDeltaY?: number;
  },
  platform = 'win32'
): {
  type: string;
  modifiers?: Array<'ctrl' | 'shift' | 'alt' | 'meta'>;
  key?: string;
  targetName?: string;
  controlType?: string;
  deltaY?: number;
  summary: string;
} {
  const isMac = platform === 'darwin';
  if (lastStep.action === 'type' || lastStep.action === 'paste_text' || lastStep.action === 'ui_set_value') {
    return {
      type: 'hotkey',
      modifiers: [isMac ? 'meta' : 'ctrl'],
      key: 'z',
      summary: `Undo text entry (${isMac ? 'Cmd+Z' : 'Ctrl+Z'})`,
    };
  }
  if (lastStep.action === 'ui_toggle' && (lastStep.targetName || lastStep.targetLabel)) {
    const cleanName = (lastStep.targetName || lastStep.targetLabel || '')
      .replace(/^\[#\d+\]\s*/i, '')
      .replace(/\s*\([^)]*\)\s*$/g, '')
      .trim();
    return {
      type: 'ui_toggle',
      targetName: cleanName,
      controlType: lastStep.controlType,
      summary: `Re-toggle "${cleanName}" back to previous state`,
    };
  }
  if (lastStep.action === 'scroll') {
    return {
      type: 'scroll',
      deltaY: -(lastStep.scrollDeltaY || 5),
      summary: 'Scroll back to previous viewport position',
    };
  }
  return {
    type: 'key',
    key: 'Escape',
    summary: 'Dismiss dialog or cancel last UI action (Escape)',
  };
}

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
    lastLocalDiffPct?: number;
    screenResolution?: { width: number; height: number };
    displayBounds?: DisplayBoundsBox;
    preflight?: DesktopPreflightState;
    uiTree?: UiTreeElement[];
    ocrBlocks?: OcrTextBlock[];
    openWindows?: OpenDesktopWindow[];
    failedTargets?: FailedTargetRef[];
    preferNativeInvoke?: boolean;
    windowTitle?: string;
    savedRecipes?: SavedRecipeMatchInput[];
  }
): Promise<ComputerUseProposal> {
  const config = normalizeAiConfig(configOrKey);
  const stepHistory = Array.isArray(params.stepHistory) ? params.stepHistory : [];
  const previousSteps = Array.isArray(params.previousSteps) ? params.previousSteps : [];
  const stuck = detectStuckTrajectory(stepHistory);
  const indexedUiTree = indexUiTreeForSoM(params.uiTree);
  const ocrBlocks = Array.isArray(params.ocrBlocks) ? params.ocrBlocks : [];
  const openWindows = Array.isArray(params.openWindows) ? params.openWindows : [];
  const failedTargets = Array.isArray(params.failedTargets) ? params.failedTargets : [];
  const displayBounds = params.displayBounds;

  // Computer-Use 13.0 — Stage 0.05: Desktop Pre-Flight Guard (Locked Workstation / UIPI Elevation Block)
  const preflightHalt = assessDesktopPreflight(params.preflight, params.goal);
  if (preflightHalt) {
    return preflightHalt;
  }

  // Computer-Use 13.0 — Stuck-GUI to Deterministic Playbook Self-Healing Bridge
  if (stuck.isStuck) {
    const playbookBridge = resolvePlaybookFallbackForGuiFailure(params.goal, stepHistory, stuck.warning);
    if (playbookBridge) {
      return playbookBridge;
    }
  }

  // Computer-Use 10.0 — Stage 0.1: Safety-first Blocking Popup, Context-Menu, File Dialog & Multi-Field Form Auto-Batcher
  if (indexedUiTree.length > 0 && !stuck.isStuck) {
    const prePopup = detectBlockingPopup(params.goal, params.windowTitle, indexedUiTree, displayBounds);
    if (prePopup) {
      return prePopup;
    }
    const ctxAction = planContextMenuAction(
      params.goal,
      indexedUiTree,
      displayBounds,
      params.windowTitle,
      stepHistory,
      params.preferNativeInvoke
    );
    if (ctxAction) {
      return ctxAction;
    }
    if (stepHistory.length === 0) {
      const fileDialog = planFileDialogAction(params.goal, indexedUiTree, displayBounds, params.windowTitle);
      if (fileDialog) {
        return fileDialog;
      }
      const formBatch = planMultiFieldFormBatch(params.goal, indexedUiTree, displayBounds, params.windowTitle);
      if (formBatch) {
        return formBatch;
      }
    }
  }

  // Computer-Use 7.0: Compound Multi-Clause Goal Sequencer ("Type X into Box, then click Connect")
  const clauses = splitCompoundGoal(params.goal);
  const isCompound = clauses.length >= 2;
  const nonScrollNonFocusSteps = stepHistory.filter(
    (s) => !['scroll', 'focus_window', 'wait'].includes(s.action)
  ).length;
  if (isCompound && nonScrollNonFocusSteps >= clauses.length && !stuck.isStuck) {
    return assessComputerUseRisk({
      action: 'done',
      windowTitle: params.windowTitle,
      clauseIndex: clauses.length,
      totalClauses: clauses.length,
      targetLabel: 'Compound Goal Complete',
      expectedOutcome: `All ${clauses.length} sequential clauses completed.`,
      confidence: 0.95,
      reasoning: `Completed all ${clauses.length} ordered clauses of compound goal: ${clauses.map((c, i) => `${i + 1}) ${c}`).join(' -> ')}.`,
      providerUsed: 'cu7-compound-sequencer',
    });
  }
  const activeGoal = isCompound ? clauses[Math.min(nonScrollNonFocusSteps, clauses.length - 1)] : params.goal;
  const clauseMeta = isCompound
    ? { clauseIndex: Math.min(nonScrollNonFocusSteps + 1, clauses.length), totalClauses: clauses.length }
    : {};
  const goalParams = extractGoalParameters(activeGoal);

  const isTargetBlacklisted = (cx: number, cy: number, label: string) =>
    failedTargets.some(
      (ft) =>
        (typeof ft.x === 'number' && typeof ft.y === 'number' && Math.hypot(ft.x - cx, ft.y - cy) < 0.02) ||
        (ft.targetName && label.toLowerCase().includes(ft.targetName.toLowerCase()))
    );

  // Computer-Use 5.0 — Stage 0: Parameterized Organization Recipe Auto-Replay ({{host}}, {{email}}, {{value}})
  if (Array.isArray(params.savedRecipes) && params.savedRecipes.length > 0 && !stuck.isStuck) {
    const goalLower = params.goal.toLowerCase();
    const matchedRecipe = params.savedRecipes.find((r) => {
      if (r.platform && r.platform !== params.platform) return false;
      const patternTokens = r.goalPattern
        .toLowerCase()
        .replace(/\{\{[^}]+\}\}/g, ' ')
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
          'focus_window',
          'ui_invoke',
          'ui_toggle',
          'ui_set_value',
        ];
        const act: ComputerUseActionType = validRecActions.includes(recStep.type as any)
          ? (recStep.type as ComputerUseActionType)
          : 'click';
        const resolvedText = applyRecipeTemplate(recStep.text, goalParams);
        const resolvedLabel = applyRecipeTemplate(recStep.label, goalParams);
        return assessComputerUseRisk({
          action: act,
          x: typeof recStep.x === 'number' ? clamp01(recStep.x) : undefined,
          y: typeof recStep.y === 'number' ? clamp01(recStep.y) : undefined,
          text: resolvedText,
          key: recStep.key,
          windowTitle: params.windowTitle,
          targetLabel: `${resolvedLabel || `Step ${nextStepIdx + 1}`} (Recipe: ${matchedRecipe.name})`,
          expectedOutcome: `Replays verified step ${nextStepIdx + 1}/${matchedRecipe.steps.length} from org recipe "${matchedRecipe.name}".`,
          confidence: 0.96,
          reasoning: `Matched saved organization Computer-Use recipe "${matchedRecipe.name}" (${matchedRecipe.id}), executing step ${nextStepIdx + 1} of ${matchedRecipe.steps.length}${resolvedText !== recStep.text ? ` with substituted parameter "${resolvedText}"` : ''}.`,
          providerUsed: `org-recipe:${matchedRecipe.id}`,
        });
      } else {
        return assessComputerUseRisk({
          action: 'done',
          windowTitle: params.windowTitle,
          targetLabel: matchedRecipe.name,
          expectedOutcome: 'All recorded recipe steps have been completed.',
          confidence: 0.95,
          reasoning: `Completed all ${matchedRecipe.steps.length} step(s) from organization recipe "${matchedRecipe.name}".`,
          providerUsed: `org-recipe:${matchedRecipe.id}`,
        });
      }
    }
  }

  // Computer-Use 8.0 — Stage 0.25: Blocking Popup & Security Modal Interceptor
  if (indexedUiTree.length > 0 || params.windowTitle) {
    const popupAction = detectBlockingPopup(activeGoal, params.windowTitle, indexedUiTree, displayBounds);
    if (popupAction) {
      return { ...popupAction, ...clauseMeta };
    }
  }

  // Computer-Use 10.0 — Stage 0.29: Direct Deep-Link URL / Safe App Launch / Screen-Stable Sync (runs before generic wait_for_ui)
  if (!stuck.isStuck) {
    const directLaunch = planDirectLaunchAction(activeGoal, openWindows, stepHistory);
    if (directLaunch) {
      return { ...directLaunch, ...clauseMeta };
    }
  }

  // Computer-Use 8.0 — Stage 0.3: Explicit Conditional Wait-for-UI ("wait for Device Manager to open")
  const waitMatch = activeGoal.match(/^wait\s+(?:for|until)\s+["']?([^"']+?)["']?(?:\s+(?:to\s+(?:open|appear|load)|window))?$/i);
  if (waitMatch?.[1] && !stepHistory.some((s) => s.action === 'wait_for_ui')) {
    const waitTarget = waitMatch[1].trim();
    return assessComputerUseRisk({
      action: 'wait_for_ui',
      targetName: waitTarget,
      windowTitle: waitTarget,
      waitMs: 5000,
      ...clauseMeta,
      targetLabel: `Wait for UI: "${waitTarget}" (up to 5s)`,
      expectedOutcome: `Polls live OS UIA tree every 350ms until "${waitTarget}" renders.`,
      confidence: 0.96,
      reasoning: `Uses conditional wait_for_ui synchronization for "${waitTarget}" instead of a fixed blind sleep.`,
      providerUsed: 'cu8-wait-for-ui',
    });
  }

  // Computer-Use 9.0 — Stage 0.35: Idempotent Toggle & Value State Check (never flip already-ON switch to OFF)
  if (indexedUiTree.length > 0 && !stuck.isStuck) {
    const alreadyDone = checkIdempotentAlreadySatisfied(activeGoal, indexedUiTree, params.windowTitle);
    if (alreadyDone) {
      return { ...alreadyDone, ...clauseMeta };
    }
  }

  // Computer-Use 9.0 — Stage 0.4: Native Window Lifecycle Action ("Maximize Outlook", "Restore Chrome")
  if (!stuck.isStuck && !stepHistory.some((s) => s.action === 'window_action')) {
    const winLifecycle = planWindowLifecycleAction(activeGoal, openWindows, params.windowTitle);
    if (winLifecycle) {
      return { ...winLifecycle, ...clauseMeta };
    }
  }

  // Computer-Use 11.0 — Stage 0.42: Native Clipboard Read & Copy-Extract
  if (!stuck.isStuck) {
    const clipAct = planClipboardExtractAction(activeGoal, params.platform, stepHistory);
    if (clipAct) {
      return { ...clipAct, ...clauseMeta };
    }
    // Computer-Use 12.0 — Stage 0.43: System Tray Invocation, UIA Scroll-Into-View & Cross-Platform Shortcuts
    const shortcutOrTray = planKeyboardShortcutOrTrayAction(activeGoal, params.platform, stepHistory);
    if (shortcutOrTray) {
      return { ...shortcutOrTray, ...clauseMeta };
    }
  }

  // Computer-Use 9.0 — Stage 0.45: Structured UIA Value Read-Back ("Read IPv4 Address")
  if (indexedUiTree.length > 0 && !stuck.isStuck && !stepHistory.some((s) => s.action === 'ui_read_value')) {
    const readValAction = planUiReadValueAction(activeGoal, indexedUiTree, params.windowTitle);
    if (readValAction) {
      return { ...readValAction, ...clauseMeta };
    }
  }

  // Computer-Use 5.0 — Stage 0.5: Multi-Window Awareness & Background Window Auto-Focus
  if (openWindows.length > 0 && !stuck.isStuck) {
    const goalLower = params.goal.toLowerCase();
    const bgMatch = openWindows.find((w) => {
      if (w.isForeground) return false;
      const tokens = `${w.title} ${w.processName}`
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(
          (t) =>
            t.length >= 4 &&
            !['microsoft', 'windows', 'application', 'window', 'client', 'desktop', 'untitled'].includes(t)
        );
      return tokens.some((tok) => goalLower.includes(tok));
    });
    if (bgMatch) {
      const alreadyFocused = stepHistory.some(
        (s) => s.action === 'focus_window' && (s.targetLabel || '').toLowerCase().includes(bgMatch.title.toLowerCase())
      );
      if (!alreadyFocused) {
        return assessComputerUseRisk({
          action: 'focus_window',
          windowTitle: bgMatch.title,
          targetName: bgMatch.title,
          targetLabel: `Focus Window: ${bgMatch.title}`,
          expectedOutcome: `Brings "${bgMatch.title}" (${bgMatch.processName}) to foreground so OS UIA controls become directly inspectable.`,
          confidence: 0.97,
          reasoning: `Target application "${bgMatch.title}" is running in the background (not foreground). Bringing it to front via Win32/macOS focus_window before interacting.`,
          providerUsed: 'os-window-manager',
        });
      }
    }
  }

  // Computer-Use 6.0 — Stage 0.75: Keyboard-First Dialog Shortcuts (100% DPI/resolution-immune!)
  if (/\b(dismiss|cancel|close)\s+(this\s+)?(popup|dialog|modal|window|menu)\b/i.test(activeGoal) && (stepHistory.length === 0 || isCompound)) {
    return assessComputerUseRisk({
      action: 'key',
      key: 'Escape',
      windowTitle: params.windowTitle,
      ...clauseMeta,
      targetLabel: 'Dismiss Dialog (Escape)',
      expectedOutcome: 'Closes the active popup/modal dialog cleanly using Escape.',
      confidence: 0.95,
      reasoning: 'Keyboard-first dialog dismissal via Escape works across all resolutions and DPI scales without coordinate guessing.',
      providerUsed: 'os-keyboard-first',
    });
  }

  // Shared lexical tokenization for Stage-1 UIA and Stage-1.5 OCR grounding
  const typeQuoteMatch = activeGoal.match(/(?:type|enter|write|set|change|replace)\s+["']([^"']+)["']/i);
  const wantsType = Boolean(typeQuoteMatch);
  const textToType = typeQuoteMatch?.[1];
  const cleanGoalForMatch = wantsType
    ? activeGoal.replace(/(?:type|enter|write|set|change|replace)\s+["'][^"']+["']/i, '')
    : activeGoal;
  const rawWords = cleanGoalForMatch
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(
      (w) =>
        w.length >= 3 &&
        !['click', 'the', 'button', 'open', 'turn', 'mode', 'into', 'field', 'box', 'type', 'enter', 'press', 'with'].includes(w)
    );
  const expandedSets = rawWords.map((w) => {
    for (const group of Object.values(UI_SYNONYMS)) {
      if (group.includes(w)) return group;
    }
    return [w];
  });

  // Computer-Use 11.0 — Stage 0.83: Tree-View Expansion, Tab-Strip, Semantic Drag/Slider & Hover-to-Reveal
  if ((indexedUiTree.length > 0 || ocrBlocks.length > 0) && !stuck.isStuck) {
    const treeOrTab = planTreeOrTabNavigation(
      activeGoal,
      indexedUiTree,
      displayBounds,
      params.windowTitle,
      params.preferNativeInvoke
    );
    if (treeOrTab) {
      return { ...treeOrTab, ...clauseMeta };
    }
    const dragOrSlider = planDragOrSliderAction(
      activeGoal,
      indexedUiTree,
      ocrBlocks,
      displayBounds,
      params.windowTitle
    );
    if (dragOrSlider) {
      return { ...dragOrSlider, ...clauseMeta };
    }
    const hoverAct = planHoverAction(
      activeGoal,
      indexedUiTree,
      ocrBlocks,
      displayBounds,
      params.windowTitle
    );
    if (hoverAct) {
      return { ...hoverAct, ...clauseMeta };
    }
  }

  // Computer-Use 9.0 — Stage 0.85: Native Dropdown / ComboBox Selector ("Select 'High Performance' from Power Plan dropdown")
  if (indexedUiTree.length > 0 && !stuck.isStuck) {
    const dropdownAction = resolveDropdownSelectTarget(activeGoal, indexedUiTree, displayBounds, params.windowTitle);
    if (dropdownAction) {
      const alreadySelected = stepHistory.some(
        (s) =>
          s.action === 'ui_select' &&
          (s.targetLabel || '').toLowerCase().includes((dropdownAction.targetName || '').toLowerCase())
      );
      if (!alreadySelected) {
        return { ...dropdownAction, ...clauseMeta };
      }
    }
  }

  // Computer-Use 13.0 — Stage 0.88: Multi-Column Table Row Action Matcher ("Click End task for Google Chrome")
  if (indexedUiTree.length > 0 && !stuck.isStuck) {
    const tableRowAction = planTableRowAction(
      activeGoal,
      indexedUiTree,
      ocrBlocks,
      displayBounds,
      params.windowTitle,
      params.preferNativeInvoke
    );
    if (tableRowAction) {
      const alreadyHitRow = stepHistory.some(
        (s) =>
          typeof s.x === 'number' &&
          typeof s.y === 'number' &&
          typeof tableRowAction.x === 'number' &&
          typeof tableRowAction.y === 'number' &&
          Math.hypot(s.x - tableRowAction.x, s.y - tableRowAction.y) < 0.02
      );
      if (!alreadyHitRow) {
        return { ...tableRowAction, ...clauseMeta };
      }
    }
  }

  // Computer-Use 8.0 — Stage 0.9: Spatial Relative-Anchor Disambiguation ("Click Toggle next to Bluetooth")
  if (indexedUiTree.length > 0) {
    const relTarget = resolveRelativeAnchorTarget(
      activeGoal,
      indexedUiTree,
      ocrBlocks,
      displayBounds,
      params.windowTitle
    );
    if (relTarget) {
      const alreadyHitRel = stepHistory.some(
        (s) =>
          typeof s.x === 'number' &&
          typeof s.y === 'number' &&
          typeof relTarget.x === 'number' &&
          typeof relTarget.y === 'number' &&
          Math.hypot(s.x - relTarget.x, s.y - relTarget.y) < 0.02
      );
      if (!alreadyHitRel) {
        return { ...relTarget, ...clauseMeta };
      }
    }
  }

  // Computer-Use 5.0 — Stage 1: Native OS UI Automation (UIA) Grounding + Fuzzy Typo Tolerance + Native Invoke Pattern + Self-Healing Ladder
  if (indexedUiTree.length > 0 && expandedSets.length > 0) {
    const scored = indexedUiTree
      .map((el) => {
        if (el.isEnabled === false) return { el, score: 0 };
        if (isTargetBlacklisted(el.cx, el.cy, el.name)) return { el, score: 0 };
        const elName = (el.name || '').toLowerCase();
        const ctLower = (el.controlType || '').toLowerCase();
        if (!elName) return { el, score: 0 };
        const hits = expandedSets.filter((syns) => syns.some((s) => fuzzyTokenMatchesText(s, elName))).length;
        if (hits === 0) return { el, score: 0 };
        const baseScore = hits / Math.max(1, expandedSets.length);
        const interactiveBoost = INTERACTIVE_CONTROL_TYPES.has(ctLower) ? 1.5 : 0.85;
        const editBoost = wantsType && (ctLower === 'edit' || ctLower === 'combobox') ? 1.4 : 1.0;
        const focusBoost = wantsType && el.focused ? 1.15 : 1.0;
        return { el, score: baseScore * interactiveBoost * editBoost * focusBoost };
      })
      .sort((a, b) => b.score - a.score);

    const best = scored[0];
    if (best && best.score >= 0.55) {
      const cx = best.el.cx;
      const cy = best.el.cy;
      const ctLower = (best.el.controlType || '').toLowerCase();
      const isToggleCtrl = ctLower === 'checkbox' || ctLower === 'toggleswitch';
      const nativeMode: 'ui_invoke' | 'ui_toggle' | 'ui_set_value' = wantsType
        ? 'ui_set_value'
        : isToggleCtrl
        ? 'ui_toggle'
        : 'ui_invoke';

      const prevSameTarget = stepHistory.filter(
        (s) =>
          (typeof s.x === 'number' && typeof s.y === 'number' && Math.hypot(s.x - cx, s.y - cy) < 0.02) ||
          (s.targetLabel && s.targetLabel.toLowerCase().includes(best.el.name.toLowerCase()))
      );
      const alreadyTargeted = prevSameTarget.some((s) =>
        ['type', 'ui_set_value', 'click', 'ui_invoke', 'ui_toggle'].includes(s.action)
      );
      const alreadyDoubleClicked = prevSameTarget.some((s) => s.action === 'double_click');
      const alreadyNativeInvoked = prevSameTarget.some((s) => ['ui_invoke', 'ui_toggle'].includes(s.action));
      const lastHitHadNoEffect =
        prevSameTarget.length >= 1 &&
        typeof prevSameTarget[prevSameTarget.length - 1].screenDiffPct === 'number' &&
        prevSameTarget[prevSameTarget.length - 1].screenDiffPct! < 1.0 &&
        (typeof prevSameTarget[prevSameTarget.length - 1].localDiffPct !== 'number' ||
          prevSameTarget[prevSameTarget.length - 1].localDiffPct! < 1.5);

      if (!alreadyTargeted) {
        if (wantsType && textToType) {
          const hasExistingValue = typeof best.el.value === 'string' && best.el.value.trim().length > 0;
          const replaceExisting =
            hasExistingValue || /\b(replace|overwrite|change|clear|set)\b/i.test(params.goal);
          const prefersPaste =
            textToType.length >= 24 || /:\/\/|\\|[^\x20-\x7E]/.test(textToType);
          const useNative = Boolean(
            params.preferNativeInvoke &&
              params.platform === 'win32' &&
              !prefersPaste &&
              !/\band\s+(?:press\s+)?enter\b/i.test(params.goal)
          );
          const chosenAction: ComputerUseActionType = useNative
            ? 'ui_set_value'
            : prefersPaste
            ? 'paste_text'
            : 'type';
          return assessComputerUseRisk({
            action: chosenAction,
            x: cx,
            y: cy,
            displayBounds,
            ...clauseMeta,
            text: textToType,
            replaceExisting,
            pressEnter: /\band\s+(?:press\s+)?enter\b|\bsubmit\b/i.test(activeGoal),
            elementId: best.el.id,
            snappedElement: best.el.name,
            targetName: best.el.name,
            controlType: best.el.controlType,
            nativeInvokeSpec: { mode: 'ui_set_value', targetName: best.el.name, controlType: best.el.controlType },
            windowTitle: params.windowTitle,
            targetLabel: `[#${best.el.id}] ${best.el.name} (${best.el.controlType} via OS UIA Tree)`,
            expectedOutcome: `Sets "${best.el.name}" input box${replaceExisting ? ' (clearing stale text)' : ''} to "${textToType}".`,
            confidence: 0.98,
            reasoning: `Matched native OS Accessibility input [#${best.el.id}] "${best.el.name}" (${best.el.controlType}) at exact center (${cx}, ${cy})${
              chosenAction === 'paste_text'
                ? ' using fast clipboard paste_text for URL/long/Unicode string'
                : useNative
                ? ' using direct ValuePattern.SetValue'
                : replaceExisting
                ? ' with Ctrl+A/Backspace clear-before-type'
                : ''
            }.`,
            providerUsed: useNative ? 'os-uia-native' : 'os-uia-tree',
          });
        }
        // Keyboard-first Space toggle when target CheckBox/ToggleSwitch already has keyboard focus!
        if (isToggleCtrl && best.el.focused && !params.preferNativeInvoke) {
          return assessComputerUseRisk({
            action: 'key',
            key: 'Space',
            x: cx,
            y: cy,
            elementId: best.el.id,
            snappedElement: best.el.name,
            targetName: best.el.name,
            controlType: best.el.controlType,
            windowTitle: params.windowTitle,
            targetLabel: `[#${best.el.id}] ${best.el.name} (Focused Toggle via Space)`,
            expectedOutcome: `Toggles already-focused "${best.el.name}" control via Space key.`,
            confidence: 0.98,
            reasoning: `Target toggle [#${best.el.id}] "${best.el.name}" already has keyboard focus; sending Space is 100% DPI-immune.`,
            providerUsed: 'os-keyboard-first',
          });
        }
        const useNative = Boolean(params.preferNativeInvoke && params.platform === 'win32');
        return assessComputerUseRisk({
          action: useNative ? nativeMode : 'click',
          x: cx,
          y: cy,
          displayBounds,
          ...clauseMeta,
          elementId: best.el.id,
          snappedElement: best.el.name,
          targetName: best.el.name,
          controlType: best.el.controlType,
          nativeInvokeSpec: { mode: nativeMode, targetName: best.el.name, controlType: best.el.controlType },
          windowTitle: params.windowTitle,
          targetLabel: `[#${best.el.id}] ${best.el.name} (${best.el.controlType} via OS UIA Tree)`,
          expectedOutcome: `Activates native OS control "${best.el.name}" ${useNative ? 'directly via OS Accessibility Pattern API (DPI/occlusion immune)' : 'via exact Accessibility bounding box'}.`,
          confidence: useNative ? 0.99 : 0.98,
          reasoning: `Matched enabled native OS Accessibility element [#${best.el.id}] "${best.el.name}" (${best.el.controlType}) at (${cx}, ${cy})${useNative ? ` using direct ${nativeMode}` : ''}.`,
          providerUsed: useNative ? 'os-uia-native' : 'os-uia-tree',
        });
      } else if (!wantsType && lastHitHadNoEffect && !alreadyDoubleClicked) {
        // Self-Healing Ladder Step 1: pixel click had < 1% change -> try double_click
        return assessComputerUseRisk({
          action: 'double_click',
          x: cx,
          y: cy,
          elementId: best.el.id,
          snappedElement: best.el.name,
          targetName: best.el.name,
          controlType: best.el.controlType,
          nativeInvokeSpec: { mode: nativeMode, targetName: best.el.name, controlType: best.el.controlType },
          windowTitle: params.windowTitle,
          recoveryStrategy: 'Single click produced < 1% change; escalating to double_click on the same UIA element.',
          targetLabel: `[#${best.el.id}] ${best.el.name} (Adaptive Double-Click Recovery)`,
          expectedOutcome: `Opens or activates "${best.el.name}" via double-click recovery.`,
          confidence: 0.9,
          reasoning: `Previous single click on [#${best.el.id}] "${best.el.name}" had < 1% visual change. Retrying with double_click to open list item / desktop shortcut.`,
          providerUsed: 'os-uia-tree',
        });
      } else if (!wantsType && lastHitHadNoEffect && alreadyDoubleClicked && !alreadyNativeInvoked && params.platform === 'win32') {
        // Self-Healing Ladder Step 2: pixel click & double_click missed (e.g. DPI scaling / toast overlap) -> direct OS UIA InvokePattern!
        return assessComputerUseRisk({
          action: nativeMode,
          x: cx,
          y: cy,
          elementId: best.el.id,
          snappedElement: best.el.name,
          targetName: best.el.name,
          controlType: best.el.controlType,
          windowTitle: params.windowTitle,
          recoveryStrategy: `Pixel click & double_click had no effect; switching to DPI-immune native OS ${nativeMode}.`,
          targetLabel: `[#${best.el.id}] ${best.el.name} (Native OS ${nativeMode} Recovery)`,
          expectedOutcome: `Invokes "${best.el.name}" directly through Windows UI Automation pattern API bypassing pointer coordinates.`,
          confidence: 0.94,
          reasoning: `Pointer clicks on "${best.el.name}" produced < 1% change (possible DPI scaling mismatch or overlay). Executing direct OS Accessibility ${nativeMode}.`,
          providerUsed: 'os-uia-native',
        });
      }
    }
  }

  // Computer-Use 5.0 — Stage 1.5: Native OS OCR Text-Box Grounding (works on Citrix, RDP, Canvas, & legacy apps with 0 UIA!)
  if (ocrBlocks.length > 0 && expandedSets.length > 0) {
    const ocrScored = ocrBlocks
      .map((blk) => {
        const cx = Number(clamp01(blk.x + blk.width / 2).toFixed(4));
        const cy = Number(clamp01(blk.y + blk.height / 2).toFixed(4));
        if (!blk.text || blk.width <= 0 || blk.height <= 0 || isTargetBlacklisted(cx, cy, blk.text)) {
          return { blk, cx, cy, score: 0 };
        }
        const txtLower = blk.text.toLowerCase();
        const hits = expandedSets.filter((syns) => syns.some((s) => fuzzyTokenMatchesText(s, txtLower))).length;
        if (hits === 0) return { blk, cx, cy, score: 0 };
        const baseScore = hits / Math.max(1, expandedSets.length);
        // Prefer compact button-like labels over long sentences
        const compactness = blk.text.length <= 32 ? 1.2 : 0.9;
        return { blk, cx, cy, score: baseScore * compactness };
      })
      .sort((a, b) => b.score - a.score);

    const bestOcr = ocrScored[0];
    if (bestOcr && bestOcr.score >= 0.55) {
      const targetX = wantsType
        ? Number(clamp01(bestOcr.blk.x + bestOcr.blk.width + 0.08).toFixed(4))
        : bestOcr.cx;
      const targetY = bestOcr.cy;
      const alreadyHit = stepHistory.some(
        (s) => typeof s.x === 'number' && typeof s.y === 'number' && Math.hypot(s.x - targetX, s.y - targetY) < 0.02
      );
      if (!alreadyHit) {
        if (wantsType && textToType) {
          return assessComputerUseRisk({
            action: 'type',
            x: targetX,
            y: targetY,
            text: textToType,
            replaceExisting: true,
            pressEnter: /\band\s+(?:press\s+)?enter\b|\bsubmit\b/i.test(params.goal),
            windowTitle: params.windowTitle,
            targetLabel: `${bestOcr.blk.text} (Input adjacent to OS OCR label)`,
            expectedOutcome: `Clicks input beside OCR label "${bestOcr.blk.text}" and types "${textToType}".`,
            confidence: 0.91,
            reasoning: `UIA unavailable; located label "${bestOcr.blk.text}" via native OS OCR and targeted adjacent input at (${targetX}, ${targetY}).`,
            providerUsed: 'os-ocr-tree',
          });
        }
        return assessComputerUseRisk({
          action: 'click',
          x: targetX,
          y: targetY,
          windowTitle: params.windowTitle,
          targetLabel: `${bestOcr.blk.text} (via OS OCR)`,
          expectedOutcome: `Clicks visible on-screen text "${bestOcr.blk.text}" located by native OS OCR.`,
          confidence: 0.93,
          reasoning: `UIA did not expose this control (e.g. Citrix/RDP/Canvas/legacy UI); grounded exact text "${bestOcr.blk.text}" via native OS OCR at (${targetX}, ${targetY}).`,
          providerUsed: 'os-ocr-tree',
        });
      }
    }
  }

  // Computer-Use 7.0 — Stage 1.75: Smart Scroll-to-Find (automatically scrolls below the fold in scrollable panes when target isn't visible yet)
  const scrollableWinRe = /\b(settings|chrome|edge|firefox|preferences|control panel|services|device manager|outlook|teams|slack)\b/i;
  const looksLikeUiTargetGoal =
    /\b(click|toggle|select|find|press|enable|disable|check|uncheck|reset|scroll)\b/i.test(activeGoal) &&
    !wantsType;
  const hasScrollableContext =
    indexedUiTree.length >= 6 ||
    ocrBlocks.length >= 6 ||
    scrollableWinRe.test(params.windowTitle || '');
  if (looksLikeUiTargetGoal && hasScrollableContext && !stuck.isStuck) {
    const scrollSteps = stepHistory.filter((s) => s.action === 'scroll');
    const lastScrollHitBottom =
      scrollSteps.length > 0 &&
      typeof scrollSteps[scrollSteps.length - 1].screenDiffPct === 'number' &&
      scrollSteps[scrollSteps.length - 1].screenDiffPct! < 0.8;
    if (scrollSteps.length < 3 && !lastScrollHitBottom) {
      return assessComputerUseRisk({
        action: 'scroll',
        x: 0.5,
        y: 0.5,
        displayBounds,
        ...clauseMeta,
        scrollDeltaY: 5,
        windowTitle: params.windowTitle,
        targetLabel: `Scroll down to find "${activeGoal.slice(0, 48)}" (${scrollSteps.length + 1}/3)`,
        expectedOutcome: 'Reveals below-the-fold UI controls so UIA/OCR can ground the target.',
        confidence: 0.84,
        reasoning: `Target for "${activeGoal}" is not visible in the current viewport (${indexedUiTree.length} UIA / ${ocrBlocks.length} OCR controls scanned). Scrolling down (probe ${scrollSteps.length + 1}/3) to reveal below-the-fold controls.`,
        providerUsed: 'cu7-scroll-to-find',
      });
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

    const somUiSummary =
      indexedUiTree.length > 0
        ? indexedUiTree
            .slice(0, 50)
            .map(
              (el) =>
                `[${el.id}] ${el.controlType} "${el.name}" center=(${el.cx.toFixed(3)}, ${el.cy.toFixed(3)})${
                  el.isEnabled === false ? ' [DISABLED]' : ''
                }${el.focused ? ' [FOCUSED]' : ''}${el.value ? ` val="${el.value}"` : ''}`
            )
            .join('\n')
        : 'Unavailable (use 10x10 visual grid).';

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
                    ? ` -> global=${s.screenDiffPct.toFixed(1)}%${
                        typeof s.localDiffPct === 'number' ? `, localROI=${s.localDiffPct.toFixed(1)}%` : ''
                      }`
                    : ''
                }${s.decision ? ` [${s.decision}]` : ''}`
            )
            .join('\n')
        : previousSteps.slice(-6).join('\n') || 'None yet.';

    const systemPrompt = `You are FixDesk AI Computer-Use 4.0, an expert enterprise IT support operator controlling an endpoint on OS "${params.platform}".
Your job is to propose EXACTLY ONE safest, highest-precision next action (or small atomic "batch" sequence) to achieve the technician's goal.

CORE OPERATING PRINCIPLES:
1. PLAYBOOK FIRST: If an available deterministic OS playbook directly solves or diagnoses the issue (DNS, VPN/Network, Printer Spooler, System Health, Patch Audit, Software Inventory), choose "run_playbook" instead of clicking menus.
2. SET-OF-MARK (SoM) HYBRID GROUNDING: The screenshot has numbered green tags [1], [2], ... matching the LIVE OS ACCESSIBILITY ELEMENTS list below. Whenever your target control appears in that list (and is NOT [DISABLED]), return its integer "elementId" so FixDesk clicks its exact OS bounding-box center with 100% precision.
3. ATOMIC BATCHING & SHORTCUTS: Prefer OS shortcuts (Win+I, Win+R, Ctrl+Shift+Esc, Cmd+Space) or a compact "batch" of 2-4 micro-actions (e.g. Win+R -> wait 350ms -> type "ncpa.cpl" + Enter) over slow single-step menu hunting.
4. CLEAR BEFORE TYPING: When replacing text in an Edit box that already has a value, set "replaceExisting": true so FixDesk sends Ctrl+A + Backspace before typing.
5. ZOOM REFINEMENT: If the target control is NOT in the UIA list and is small (< 24px icon, tray icon, dense link) or confidence < 0.82, set "needsZoomRefine": true.
6. SELF-CORRECTION: Look at global AND localROI screen change percentages. If a previous click had < 1% localROI change, try double_click, Tab+Enter, or check for an elevated UAC window.
7. ZERO DESTRUCTIVE ACTIONS: Never propose deleting user files, formatting disks, destructive registry edits, or typing passwords/secrets. Escalate if UAC or credential entry is required.
8. COMPLETION: If the screenshot or UIA tree clearly confirms the goal is already achieved, return action "done".`;

    const userPrompt = `GOAL: ${scrubPII(params.goal)}
ACTIVE WINDOW: ${params.windowTitle ? scrubPII(params.windowTitle) : 'unknown'}
SCREEN RESOLUTION: ${
      params.screenResolution
        ? `${params.screenResolution.width}x${params.screenResolution.height}`
        : 'unknown'
    }
LAST ACTION VISUAL CHANGE: ${
      typeof params.lastScreenDiffPct === 'number'
        ? `global=${params.lastScreenDiffPct.toFixed(1)}%${
            typeof params.lastLocalDiffPct === 'number' ? `, localROI=${params.lastLocalDiffPct.toFixed(1)}%` : ''
          }`
        : 'N/A (first step)'
    }
${stuck.warning ? `STUCK-LOOP WARNING: ${stuck.warning}\nRECOVERY HINT: ${stuck.recoveryStrategy || ''}\n` : ''}
LIVE OS ACCESSIBILITY ELEMENTS (SET-OF-MARK):
${somUiSummary}

RECENT TRAJECTORY:
${recentHistorySummary}

AVAILABLE DETERMINISTIC PLAYBOOKS:
${playbooksSummary}

Return ONLY valid JSON matching this schema:
{
  "action": "run_playbook" | "batch" | "click" | "double_click" | "right_click" | "drag" | "type" | "key" | "hotkey" | "scroll" | "wait" | "done" | "escalate",
  "elementId": 1,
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
  "replaceExisting": false,
  "key": "required if action=key or hotkey (e.g. 'Enter', 'Escape', 'i', 'r')",
  "modifiers": ["ctrl", "shift"],
  "chainedActions": [{"type": "hotkey", "keys": ["meta", "r"]}, {"type": "wait", "durationMs": 350}, {"type": "type", "text": "ncpa.cpl", "pressEnter": true}],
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
      'batch',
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

    let x = typeof parsed.x === 'number' ? Number(clamp01(parsed.x).toFixed(4)) : undefined;
    let y = typeof parsed.y === 'number' ? Number(clamp01(parsed.y).toFixed(4)) : undefined;
    const fromX =
      typeof parsed.fromX === 'number' ? Number(clamp01(parsed.fromX).toFixed(4)) : undefined;
    const fromY =
      typeof parsed.fromY === 'number' ? Number(clamp01(parsed.fromY).toFixed(4)) : undefined;
    let confidence =
      typeof parsed.confidence === 'number' ? Number(clamp01(parsed.confidence).toFixed(2)) : 0.78;

    const spatialAction = ['click', 'double_click', 'right_click', 'type'].includes(action);
    let resolvedElementId: number | undefined;
    let snappedElement: string | undefined;

    // Computer-Use 4.0: Resolve Set-of-Mark elementId OR apply Magnetic UIA Snap to raw Vision coordinates
    if (spatialAction && indexedUiTree.length > 0) {
      const somMatch = resolveSoMElementId(indexedUiTree, parsed.elementId);
      if (somMatch) {
        x = somMatch.cx;
        y = somMatch.cy;
        resolvedElementId = somMatch.id;
        snappedElement = somMatch.name;
        confidence = Math.max(confidence, 0.96);
      } else if (typeof x === 'number' && typeof y === 'number') {
        const magnetic = snapToNearestUiElement(indexedUiTree, x, y);
        if (magnetic) {
          x = magnetic.cx;
          y = magnetic.cy;
          resolvedElementId = magnetic.id;
          snappedElement = magnetic.name;
          confidence = Math.max(confidence, 0.93);
        }
      }
    }

    const needsZoomRefine =
      spatialAction &&
      !snappedElement &&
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

    const chainedActions: ComputerUseMicroAction[] | undefined =
      action === 'batch' && Array.isArray(parsed.chainedActions)
        ? parsed.chainedActions.slice(0, 8).map((sub: any) => ({
            type: sub.type,
            x: typeof sub.x === 'number' ? Number(clamp01(sub.x).toFixed(4)) : undefined,
            y: typeof sub.y === 'number' ? Number(clamp01(sub.y).toFixed(4)) : undefined,
            text: typeof sub.text === 'string' ? sub.text : undefined,
            pressEnter: typeof sub.pressEnter === 'boolean' ? sub.pressEnter : undefined,
            replaceExisting: typeof sub.replaceExisting === 'boolean' ? sub.replaceExisting : undefined,
            key: typeof sub.key === 'string' ? sub.key : undefined,
            modifiers: Array.isArray(sub.modifiers) ? sub.modifiers : undefined,
            keys: Array.isArray(sub.keys) ? sub.keys : undefined,
            durationMs: typeof sub.durationMs === 'number' ? Math.max(50, Math.min(3000, sub.durationMs)) : undefined,
          }))
        : undefined;

    return assessComputerUseRisk({
      action,
      targetLabel:
        snappedElement
          ? `[#${resolvedElementId}] ${snappedElement}`
          : typeof parsed.targetLabel === 'string'
          ? parsed.targetLabel.slice(0, 120)
          : undefined,
      reasoning:
        typeof parsed.reasoning === 'string' && parsed.reasoning.trim()
          ? `${parsed.reasoning.trim()}${snappedElement ? ` [UIA-grounded to #${resolvedElementId} "${snappedElement}"]` : ''}`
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
      replaceExisting: typeof parsed.replaceExisting === 'boolean' ? parsed.replaceExisting : undefined,
      key: typeof parsed.key === 'string' ? parsed.key : undefined,
      modifiers: validModifiers && validModifiers.length > 0 ? validModifiers : undefined,
      chainedActions,
      elementId: resolvedElementId,
      snappedElement,
      windowTitle: params.windowTitle,
      recoveryStrategy: stuck.recoveryStrategy,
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
      providerUsed: snappedElement ? `${config.provider}:${config.model}+som-uia` : `${config.provider}:${config.model}`,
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

const ERROR_DIALOG_RE =
  /\b(access is denied|access denied|user account control|error|failed|unable to connect|cannot open|permission denied|not responding|invalid password|elevation required)\b/i;

/**
 * Computer-Use 4.0 — Post-Action Outcome Verifier.
 * Compares before/after OS Accessibility trees + active window titles + localized ROI pixel diffs
 * (and optional Vision LLM before/after frames) to confirm whether an action succeeded, triggered
 * an unexpected error/UAC dialog, or had no effect.
 */
export async function verifyComputerUseOutcome(
  configOrKey: AiProviderConfig | string | null,
  params: {
    goal: string;
    executedAction: string;
    targetLabel?: string;
    expectedOutcome?: string;
    typedText?: string;
    beforeWindowTitle?: string;
    afterWindowTitle?: string;
    beforeUiTree?: UiTreeElement[];
    afterUiTree?: UiTreeElement[];
    afterOcrBlocks?: OcrTextBlock[];
    expectedTextPresent?: string;
    expectedTextAbsent?: string;
    expectedWindowTitle?: string;
    screenDiffPct?: number;
    localDiffPct?: number;
    beforeScreenshotBase64?: string;
    afterScreenshotBase64?: string;
  }
): Promise<ComputerUseVerifyResult> {
  const beforeTree = Array.isArray(params.beforeUiTree) ? params.beforeUiTree : [];
  const afterTree = Array.isArray(params.afterUiTree) ? params.afterUiTree : [];
  const afterOcr = Array.isArray(params.afterOcrBlocks) ? params.afterOcrBlocks : [];
  const beforeTitle = (params.beforeWindowTitle || '').trim();
  const afterTitle = (params.afterWindowTitle || '').trim();
  const windowChanged = Boolean(beforeTitle && afterTitle && beforeTitle !== afterTitle);

  const keyOf = (e: UiTreeElement) => `${(e.controlType || '').toLowerCase()}::${(e.name || '').trim().toLowerCase()}`;
  const beforeMap = new Map<string, UiTreeElement>();
  for (const el of beforeTree) beforeMap.set(keyOf(el), el);
  const afterMap = new Map<string, UiTreeElement>();
  for (const el of afterTree) afterMap.set(keyOf(el), el);

  const addedControls: string[] = [];
  const removedControls: string[] = [];
  const valueChangedControls: Array<{ name: string; beforeVal: string; afterVal: string }> = [];

  for (const [k, el] of afterMap.entries()) {
    if (!beforeMap.has(k)) {
      addedControls.push(el.name);
    } else {
      const prev = beforeMap.get(k)!;
      if ((prev.value || '') !== (el.value || '')) {
        valueChangedControls.push({
          name: el.name,
          beforeVal: String(prev.value ?? ''),
          afterVal: String(el.value ?? ''),
        });
      }
    }
  }
  for (const [k, el] of beforeMap.entries()) {
    if (!afterMap.has(k)) removedControls.push(el.name);
  }

  // 1. Check newly surfaced error / UAC / access-denied indicators
  const newErrorIndicators = [
    ...addedControls.filter((c) => ERROR_DIALOG_RE.test(c)),
    ...(windowChanged && ERROR_DIALOG_RE.test(afterTitle) ? [afterTitle] : []),
  ];
  if (newErrorIndicators.length > 0) {
    return {
      verified: false,
      status: 'uac_or_error',
      confidence: 0.94,
      summary: `Action surfaced an error or elevation dialog: ${newErrorIndicators.slice(0, 3).join(', ')}.`,
      nextHint: 'Review the error/UAC dialog manually or run an elevated LocalSystem remediation playbook.',
      windowChanged,
      addedControls: addedControls.slice(0, 8),
      removedControls: removedControls.slice(0, 8),
      errorIndicators: newErrorIndicators.slice(0, 5),
      verifiedBy: 'uia-diff',
    };
  }

  // 1b. Computer-Use 11.0 Structured Post-Condition Assertions (expectedTextPresent / expectedTextAbsent / expectedWindowTitle)
  const hasExplicitAssertions = Boolean(
    params.expectedTextPresent || params.expectedTextAbsent || params.expectedWindowTitle
  );
  if (hasExplicitAssertions) {
    const afterCorpus = [
      afterTitle,
      ...afterTree.map((e) => `${e.name || ''} ${e.value || ''} ${e.toggleState || ''}`),
      ...afterOcr.map((b) => b.text || ''),
    ]
      .join(' ')
      .toLowerCase();
    const failures: string[] = [];
    const passedChecks: string[] = [];
    if (params.expectedWindowTitle) {
      if (afterTitle.toLowerCase().includes(params.expectedWindowTitle.toLowerCase())) {
        passedChecks.push(`window="${params.expectedWindowTitle}"`);
      } else {
        failures.push(`window title "${afterTitle || 'unknown'}" does not match "${params.expectedWindowTitle}"`);
      }
    }
    if (params.expectedTextPresent) {
      if (afterCorpus.includes(params.expectedTextPresent.toLowerCase())) {
        passedChecks.push(`present="${params.expectedTextPresent}"`);
      } else {
        failures.push(`expected text "${params.expectedTextPresent}" not found on screen`);
      }
    }
    if (params.expectedTextAbsent) {
      if (!afterCorpus.includes(params.expectedTextAbsent.toLowerCase())) {
        passedChecks.push(`absent="${params.expectedTextAbsent}"`);
      } else {
        failures.push(`text "${params.expectedTextAbsent}" is still present on screen`);
      }
    }
    if (failures.length === 0) {
      return {
        verified: true,
        status: 'achieved',
        confidence: 0.98,
        summary: `All structured post-conditions satisfied (${passedChecks.join(', ')}).`,
        windowChanged,
        addedControls: addedControls.slice(0, 8),
        removedControls: removedControls.slice(0, 8),
        verifiedBy: 'uia-diff',
      };
    }
    return {
      verified: false,
      status: addedControls.length > 0 || windowChanged ? 'progressed' : 'no_effect',
      confidence: 0.91,
      summary: `Post-condition not yet met: ${failures.join('; ')}.`,
      nextHint: 'Continue workflow or wait_for_ui until expected state renders.',
      windowChanged,
      addedControls: addedControls.slice(0, 8),
      removedControls: removedControls.slice(0, 8),
      verifiedBy: 'uia-diff',
    };
  }

  // 2. Deterministic UIA state verification (toggle flipped, typed value applied, targeted button dismissed, or window changed)
  if (beforeTree.length > 0 || afterTree.length > 0) {
    const cleanTarget = (params.targetLabel || '')
      .replace(/^\[#\d+\]\s*/i, '')
      .replace(/\s*\([^)]*\)\s*$/g, '')
      .trim()
      .toLowerCase();

    if (params.typedText && valueChangedControls.some((c) => c.afterVal.toLowerCase().includes(params.typedText!.toLowerCase()))) {
      const matched = valueChangedControls.find((c) => c.afterVal.toLowerCase().includes(params.typedText!.toLowerCase()))!;
      return {
        verified: true,
        status: 'achieved',
        confidence: 0.97,
        summary: `Verified "${matched.name}" value updated to "${matched.afterVal}".`,
        windowChanged,
        addedControls: addedControls.slice(0, 8),
        removedControls: removedControls.slice(0, 8),
        verifiedBy: 'uia-diff',
      };
    }

    if (valueChangedControls.length > 0) {
      const first = valueChangedControls[0];
      return {
        verified: true,
        status: 'achieved',
        confidence: 0.95,
        summary: `Verified control "${first.name}" changed state (${first.beforeVal || 'empty'} -> ${first.afterVal || 'empty'}).`,
        windowChanged,
        addedControls: addedControls.slice(0, 8),
        removedControls: removedControls.slice(0, 8),
        verifiedBy: 'uia-diff',
      };
    }

    if (cleanTarget && removedControls.some((r) => r.toLowerCase().includes(cleanTarget))) {
      return {
        verified: true,
        status: 'achieved',
        confidence: 0.93,
        summary: `Verified target control "${cleanTarget}" activated and dismissed/transitioned.`,
        windowChanged,
        addedControls: addedControls.slice(0, 8),
        removedControls: removedControls.slice(0, 8),
        verifiedBy: 'uia-diff',
      };
    }

    if (windowChanged || addedControls.length >= 2) {
      return {
        verified: true,
        status: 'progressed',
        confidence: 0.9,
        summary: windowChanged
          ? `Active window transitioned from "${beforeTitle}" to "${afterTitle}".`
          : `UI progressed: ${addedControls.length} new control(s) appeared (${addedControls.slice(0, 3).join(', ')}).`,
        windowChanged,
        addedControls: addedControls.slice(0, 8),
        removedControls: removedControls.slice(0, 8),
        verifiedBy: 'uia-diff',
      };
    }
  }

  // 3. Localized ROI + Global visual verification
  const globalDiff = typeof params.screenDiffPct === 'number' ? params.screenDiffPct : 0;
  const localDiff = typeof params.localDiffPct === 'number' ? params.localDiffPct : 0;
  if (localDiff >= 2.2 || globalDiff >= 1.5) {
    return {
      verified: true,
      status: 'progressed',
      confidence: localDiff >= 5 ? 0.88 : 0.8,
      summary: `Visual state updated (global ${globalDiff.toFixed(1)}%, local target ROI ${localDiff.toFixed(1)}%).`,
      windowChanged,
      verifiedBy: 'roi-visual',
    };
  }

  // 4. Optional Vision LLM semantic verification when external provider + screenshots are present
  const config = normalizeAiConfig(configOrKey);
  if (isExternalProviderReady(config) && params.afterScreenshotBase64) {
    try {
      const images: string[] = [];
      if (params.beforeScreenshotBase64) images.push(params.beforeScreenshotBase64);
      images.push(params.afterScreenshotBase64);
      const raw = await invokeExternalLlm(config, {
        systemPrompt:
          'Compare the before and after desktop screenshots to verify if the executed IT support action achieved its expected outcome. Return ONLY JSON: {"verified":true,"status":"achieved"|"progressed"|"no_effect"|"unexpected_dialog"|"uac_or_error","confidence":0.9,"summary":"...","nextHint":"..."}',
        userPrompt: `GOAL: ${scrubPII(params.goal)}\nACTION: ${params.executedAction}\nTARGET: ${scrubPII(params.targetLabel || '')}\nEXPECTED: ${scrubPII(params.expectedOutcome || '')}`,
        jsonMode: true,
        imagesBase64: images,
        timeoutMs: 18_000,
      });
      const parsed = parseJsonLoose(raw);
      return {
        verified: Boolean(parsed.verified),
        status: ['achieved', 'progressed', 'no_effect', 'unexpected_dialog', 'uac_or_error'].includes(parsed.status)
          ? parsed.status
          : 'progressed',
        confidence: Number(clamp01(typeof parsed.confidence === 'number' ? parsed.confidence : 0.82).toFixed(2)),
        summary: String(parsed.summary || 'Vision LLM verified post-action screen state.'),
        nextHint: typeof parsed.nextHint === 'string' ? parsed.nextHint : undefined,
        windowChanged,
        verifiedBy: 'vision-llm',
      };
    } catch {
      // Fall through to deterministic no_effect
    }
  }

  return {
    verified: false,
    status: 'no_effect',
    confidence: 0.78,
    summary: `No measurable UIA or visual change detected (global ${globalDiff.toFixed(1)}%, local ROI ${localDiff.toFixed(1)}%).`,
    nextHint:
      params.executedAction === 'click'
        ? 'Try double_click, 2.5x Zoom Refine, or check if an elevated UAC window is blocking input.'
        : 'Try an OS keyboard shortcut or deterministic remediation playbook.',
    windowChanged,
    addedControls: addedControls.slice(0, 5),
    removedControls: removedControls.slice(0, 5),
    verifiedBy: beforeTree.length > 0 || afterTree.length > 0 ? 'uia-diff' : 'roi-visual',
  };
}

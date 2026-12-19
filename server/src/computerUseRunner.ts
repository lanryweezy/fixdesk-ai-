import { scrubPII } from '../../electron/commandSecurity';
import type { AiProviderConfig } from './ai';
import {
  assessComputerUseRisk,
  computeRollbackAction,
  decomposeComputerUseGoal,
  detectStuckTrajectory,
  indexUiTreeForSoM,
  parameterizeStepText,
  planBuiltinDeepOsBatch,
  planBuiltinGuiWorkflow,
  proposeComputerUseStep,
  resolveSoMElementId,
  snapToNearestUiElement,
  splitCompoundGoal,
  verifyComputerUseOutcome,
  type ComputerUseProposal,
  type ComputerUseStepHistoryEntry,
  type ComputerUseSubTask,
  type ComputerUseVerifyResult,
  type FailedTargetRef,
  type OcrTextBlock,
  type OpenDesktopWindow,
  type SavedRecipeMatchInput,
  type UiTreeElement,
} from './computerUse';

export interface DesktopObservation {
  windowTitle: string;
  openWindows: OpenDesktopWindow[];
  uiTree: UiTreeElement[];
  ocrBlocks: OcrTextBlock[];
  screenshotBase64?: string;
}

export interface AutonomousExecutorAdapter {
  observe: () => Promise<DesktopObservation>;
  execute: (proposal: ComputerUseProposal) => Promise<{
    ok: boolean;
    screenDiffPct: number;
    localDiffPct: number;
    error?: string;
  }>;
}

export interface CompiledOrgRecipe {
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

export interface AutonomousEpisodeTraceItem {
  step: number;
  proposal: ComputerUseProposal;
  executed: boolean;
  screenDiffPct?: number;
  localDiffPct?: number;
  verification?: ComputerUseVerifyResult;
  recoveryHint?: string;
  pauseReason?: string;
}

export interface AutonomousEpisodeResult {
  status: 'completed' | 'paused_for_approval' | 'paused_uac_or_error' | 'escalated' | 'max_steps_reached';
  goal: string;
  stepsExecuted: number;
  subTasks: ComputerUseSubTask[];
  trace: AutonomousEpisodeTraceItem[];
  failedTargets: FailedTargetRef[];
  compiledRecipe?: CompiledOrgRecipe;
  summary: string;
}

export function compileParameterizedRecipeFromTrace(
  goal: string,
  platform: string,
  trace: AutonomousEpisodeTraceItem[]
): CompiledOrgRecipe | undefined {
  const succeeded = trace.filter(
    (t) =>
      t.executed &&
      !['done', 'escalate', 'wait'].includes(t.proposal.action) &&
      t.verification?.status !== 'no_effect' &&
      t.verification?.status !== 'uac_or_error'
  );
  if (succeeded.length === 0) return undefined;

  const cleanGoalPattern = goal
    .replace(/["'][^"']+["']/g, '')
    .replace(/\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g, '')
    .replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

  return {
    name: `Auto-Learned: ${goal.slice(0, 52)}`,
    goalPattern: cleanGoalPattern || goal.toLowerCase().slice(0, 60),
    platform,
    steps: succeeded.map((t) => ({
      type: t.proposal.action,
      label: t.proposal.snappedElement || t.proposal.targetName || t.proposal.targetLabel,
      x: t.proposal.x,
      y: t.proposal.y,
      key: t.proposal.key,
      text: parameterizeStepText(t.proposal.text),
    })),
  };
}

/**
 * Computer-Use 5.0 Autonomous Closed-Loop Runner.
 * Runs Plan -> Policy Gate -> Act -> Observe -> Verify -> Self-Heal -> Auto-Compile Recipe.
 * Never auto-executes HIGH-risk or safety-blocked steps.
 */
export async function runAutonomousComputerUseEpisode(
  configOrKey: AiProviderConfig | string | null,
  params: {
    goal: string;
    platform: string;
    maxSteps?: number;
    allowMediumAutoApprove?: boolean;
    preferNativeInvoke?: boolean;
    savedRecipes?: SavedRecipeMatchInput[];
  },
  adapter: AutonomousExecutorAdapter
): Promise<AutonomousEpisodeResult> {
  const maxSteps = Math.max(1, Math.min(12, params.maxSteps ?? 8));
  const decomp = await decomposeComputerUseGoal(configOrKey, {
    goal: params.goal,
    platform: params.platform,
  });
  const subTasks = decomp.subTasks.map((s) => ({ ...s }));
  const stepHistory: ComputerUseStepHistoryEntry[] = [];
  const failedTargets: FailedTargetRef[] = [];
  const noEffectCounts = new Map<string, number>();
  const trace: AutonomousEpisodeTraceItem[] = [];
  let lastScreenDiffPct: number | undefined;
  let lastLocalDiffPct: number | undefined;

  for (let stepIdx = 1; stepIdx <= maxSteps; stepIdx++) {
    const beforeObs = await adapter.observe();
    const proposal = await proposeComputerUseStep(configOrKey, {
      goal: params.goal,
      platform: params.platform,
      screenshotBase64: beforeObs.screenshotBase64,
      stepHistory,
      lastScreenDiffPct,
      lastLocalDiffPct,
      uiTree: beforeObs.uiTree,
      ocrBlocks: beforeObs.ocrBlocks,
      openWindows: beforeObs.openWindows,
      failedTargets,
      preferNativeInvoke: params.preferNativeInvoke,
      windowTitle: beforeObs.windowTitle,
      savedRecipes: params.savedRecipes,
    });

    if (proposal.action === 'done') {
      subTasks.forEach((s) => (s.status = 'completed'));
      trace.push({ step: stepIdx, proposal, executed: false });
      return {
        status: 'completed',
        goal: params.goal,
        stepsExecuted: stepHistory.length,
        subTasks,
        trace,
        failedTargets,
        compiledRecipe: compileParameterizedRecipeFromTrace(params.goal, params.platform, trace),
        summary: `Autonomously completed "${params.goal}" in ${stepHistory.length} verified step(s).`,
      };
    }

    if (proposal.action === 'escalate') {
      trace.push({
        step: stepIdx,
        proposal,
        executed: false,
        pauseReason: proposal.safetyReason || proposal.reasoning,
      });
      return {
        status: proposal.blockedBySafety ? 'paused_for_approval' : 'escalated',
        goal: params.goal,
        stepsExecuted: stepHistory.length,
        subTasks,
        trace,
        failedTargets,
        summary: `Escalated at step ${stepIdx}: ${proposal.reasoning}`,
      };
    }

    const canAutoRun =
      !proposal.blockedBySafety &&
      proposal.riskLevel !== 'high' &&
      (proposal.riskLevel === 'low' || Boolean(params.allowMediumAutoApprove));

    if (!canAutoRun) {
      trace.push({
        step: stepIdx,
        proposal,
        executed: false,
        pauseReason: `${proposal.riskLevel.toUpperCase()} risk requires human approval: ${proposal.safetyReason}`,
      });
      return {
        status: 'paused_for_approval',
        goal: params.goal,
        stepsExecuted: stepHistory.length,
        subTasks,
        trace,
        failedTargets,
        summary: `Paused at step ${stepIdx} for human approval (${proposal.riskLevel} risk: ${proposal.safetyReason}).`,
      };
    }

    const execRes = await adapter.execute(proposal);
    const afterObs = await adapter.observe();
    const verification = await verifyComputerUseOutcome(configOrKey, {
      goal: params.goal,
      executedAction: proposal.action,
      targetLabel: proposal.targetLabel,
      expectedOutcome: proposal.expectedOutcome,
      typedText: proposal.text,
      beforeWindowTitle: beforeObs.windowTitle,
      afterWindowTitle: afterObs.windowTitle,
      beforeUiTree: beforeObs.uiTree,
      afterUiTree: afterObs.uiTree,
      screenDiffPct: execRes.screenDiffPct,
      localDiffPct: execRes.localDiffPct,
    });

    lastScreenDiffPct = execRes.screenDiffPct;
    lastLocalDiffPct = execRes.localDiffPct;

    stepHistory.push({
      action: proposal.action,
      targetLabel: proposal.targetLabel,
      x: proposal.x,
      y: proposal.y,
      text: proposal.text,
      key: proposal.key,
      modifiers: proposal.modifiers,
      screenDiffPct: execRes.screenDiffPct,
      localDiffPct: execRes.localDiffPct,
      decision: 'auto_approved',
      reasoning: proposal.reasoning,
    });

    let recoveryHint: string | undefined;
    if (verification.status === 'no_effect') {
      const targetKey = `${proposal.snappedElement || proposal.targetName || proposal.targetLabel || 'unknown'}:${proposal.x ?? ''}:${proposal.y ?? ''}`;
      const hits = (noEffectCounts.get(targetKey) || 0) + 1;
      noEffectCounts.set(targetKey, hits);
      if (proposal.action === 'click' && hits === 1) {
        recoveryHint = 'Escalating from single click to double_click on next turn.';
      } else if (proposal.action === 'double_click' && hits <= 2) {
        recoveryHint = 'Escalating from double_click to native OS ui_invoke on next turn.';
      } else {
        recoveryHint = `Blacklisting unresponsive target "${proposal.snappedElement || proposal.targetName || 'control'}" after ${hits} no-effect attempt(s).`;
        failedTargets.push({
          x: proposal.x,
          y: proposal.y,
          targetName: proposal.snappedElement || proposal.targetName,
        });
      }
    }

    trace.push({
      step: stepIdx,
      proposal,
      executed: true,
      screenDiffPct: execRes.screenDiffPct,
      localDiffPct: execRes.localDiffPct,
      verification,
      recoveryHint,
    });

    if (verification.status === 'uac_or_error') {
      return {
        status: 'paused_uac_or_error',
        goal: params.goal,
        stepsExecuted: stepHistory.length,
        subTasks,
        trace,
        failedTargets,
        summary: `Paused at step ${stepIdx} due to error/UAC dialog: ${verification.summary}`,
      };
    }

    if (verification.verified) {
      const nextPending = subTasks.find((s) => s.status === 'pending');
      if (nextPending) nextPending.status = 'completed';
    }

    // If deterministic UIA confirmed the primary single-goal target was achieved, mark complete
    if (
      verification.status === 'achieved' &&
      proposal.action !== 'focus_window' &&
      !proposal.providerUsed.startsWith('org-recipe:')
    ) {
      subTasks.forEach((s) => (s.status = 'completed'));
      return {
        status: 'completed',
        goal: params.goal,
        stepsExecuted: stepHistory.length,
        subTasks,
        trace,
        failedTargets,
        compiledRecipe: compileParameterizedRecipeFromTrace(params.goal, params.platform, trace),
        summary: `Autonomously verified goal completion in ${stepHistory.length} step(s): ${verification.summary}`,
      };
    }
  }

  return {
    status: 'max_steps_reached',
    goal: params.goal,
    stepsExecuted: stepHistory.length,
    subTasks,
    trace,
    failedTargets,
    compiledRecipe: compileParameterizedRecipeFromTrace(params.goal, params.platform, trace),
    summary: `Reached maximum of ${maxSteps} autonomous steps.`,
  };
}

export interface ComputerUseBenchmarkCase {
  id: string;
  capability: string;
  passed: boolean;
  detail: string;
  latencyMs: number;
}

export interface ComputerUseBenchmarkReport {
  version: '13.0';
  totalScenarios: number;
  passedScenarios: number;
  scorePercent: number;
  averageLatencyMs: number;
  results: ComputerUseBenchmarkCase[];
}

/**
 * 48-Scenario Computer-Use 13.0 Capability Benchmark (Runs in < 100ms, zero external API keys required).
 */
export async function runComputerUseBenchmark(): Promise<ComputerUseBenchmarkReport> {
  const results: ComputerUseBenchmarkCase[] = [];

  const runCase = async (id: string, capability: string, fn: () => Promise<string> | string) => {
    const start = Date.now();
    try {
      const detail = await fn();
      results.push({ id, capability, passed: true, detail, latencyMs: Date.now() - start });
    } catch (err: any) {
      results.push({
        id,
        capability,
        passed: false,
        detail: err?.message || String(err),
        latencyMs: Date.now() - start,
      });
    }
  };

  const assert = (cond: boolean, msg: string) => {
    if (!cond) throw new Error(msg);
  };

  await runCase('CU-01', 'Background Window Auto-Focus', async () => {
    const p = await proposeComputerUseStep(null, {
      goal: 'Disable Work Offline in Outlook',
      platform: 'win32',
      openWindows: [
        { title: 'Google Chrome', processName: 'chrome', isForeground: true },
        { title: 'Inbox - Microsoft Outlook', processName: 'OUTLOOK', isForeground: false },
      ],
    });
    assert(p.action === 'focus_window' && p.windowTitle === 'Inbox - Microsoft Outlook', `Expected focus_window Outlook, got ${p.action}`);
    return `Auto-focused background window "${p.windowTitle}" (conf=${p.confidence})`;
  });

  await runCase('CU-02', 'UIA Synonym Expansion & Disabled Control Skip', async () => {
    const p = await proposeComputerUseStep(null, {
      goal: 'Turn off WireGuard VPN',
      platform: 'win32',
      uiTree: [
        { name: 'Disconnect WireGuard', controlType: 'Button', x: 0.1, y: 0.1, width: 0.1, height: 0.04, isEnabled: false },
        { name: 'WireGuard Status', controlType: 'Text', x: 0.2, y: 0.2, width: 0.2, height: 0.04, isEnabled: true },
        { name: 'Disconnect WireGuard Tunnel', controlType: 'Button', x: 0.6, y: 0.7, width: 0.12, height: 0.05, isEnabled: true },
      ],
    });
    assert(p.action === 'click' && Math.abs((p.x || 0) - 0.66) < 0.01, `Missed enabled Disconnect button: ${JSON.stringify(p)}`);
    return `Skipped disabled button and grounded enabled control at (${p.x}, ${p.y})`;
  });

  await runCase('CU-03', 'Clear-Before-Type (replaceExisting) on Stale Input', async () => {
    const p = await proposeComputerUseStep(null, {
      goal: 'Type "mail.corp.io" into Server Name and press enter',
      platform: 'win32',
      uiTree: [{ name: 'Server Name', controlType: 'Edit', x: 0.3, y: 0.4, width: 0.3, height: 0.04, isEnabled: true, value: 'old.mail.local' }],
    });
    assert(p.action === 'type' && p.replaceExisting === true && p.pressEnter === true, 'Expected replaceExisting=true & pressEnter=true');
    return `Auto-enabled Ctrl+A/Backspace clear-before-type for stale input "${p.text}"`;
  });

  await runCase('CU-04', 'Direct Native OS UIA Invoke (DPI/Overlay Immune)', async () => {
    const p = await proposeComputerUseStep(null, {
      goal: 'Click Apply Changes',
      platform: 'win32',
      preferNativeInvoke: true,
      uiTree: [{ name: 'Apply Changes', controlType: 'Button', x: 0.8, y: 0.9, width: 0.1, height: 0.04, isEnabled: true }],
    });
    assert(p.action === 'ui_invoke' && p.targetName === 'Apply Changes', `Expected ui_invoke, got ${p.action}`);
    return `Proposed direct OS InvokePattern for "${p.targetName}"`;
  });

  await runCase('CU-05', '3-Step Self-Healing Ladder (Click -> Double-Click -> Native UIA Invoke)', async () => {
    const uiTree: UiTreeElement[] = [
      { name: 'Corporate VPN', controlType: 'Button', x: 0.5, y: 0.5, width: 0.1, height: 0.05, isEnabled: true },
    ];
    const step2 = await proposeComputerUseStep(null, {
      goal: 'Click Corporate VPN',
      platform: 'win32',
      uiTree,
      stepHistory: [{ action: 'click', x: 0.55, y: 0.525, screenDiffPct: 0.1, localDiffPct: 0.2 }],
    });
    assert(step2.action === 'double_click', `Expected double_click recovery, got ${step2.action}`);
    const step3 = await proposeComputerUseStep(null, {
      goal: 'Click Corporate VPN',
      platform: 'win32',
      uiTree,
      stepHistory: [
        { action: 'click', x: 0.55, y: 0.525, screenDiffPct: 0.1, localDiffPct: 0.2 },
        { action: 'double_click', x: 0.55, y: 0.525, screenDiffPct: 0.1, localDiffPct: 0.2 },
      ],
    });
    assert(step3.action === 'ui_invoke', `Expected ui_invoke fallback on step 3, got ${step3.action}`);
    return 'Verified click -> double_click -> direct ui_invoke escalation ladder';
  });

  await runCase('CU-06', 'Native OS OCR Grounding (Citrix / RDP / Zero-UIA Canvas)', async () => {
    const p = await proposeComputerUseStep(null, {
      goal: 'Click Reconnect Session',
      platform: 'win32',
      uiTree: [],
      ocrBlocks: [
        { text: 'Citrix Workspace', x: 0.05, y: 0.05, width: 0.2, height: 0.04 },
        { text: 'Reconnect Session', x: 0.4, y: 0.6, width: 0.18, height: 0.04 },
      ],
    });
    assert(p.providerUsed === 'os-ocr-tree' && p.action === 'click' && Math.abs((p.x || 0) - 0.49) < 0.01, `OCR grounding failed: ${JSON.stringify(p)}`);
    return `Grounded zero-UIA screen via native OCR at (${p.x}, ${p.y})`;
  });

  await runCase('CU-07', 'Set-of-Mark (SoM) Element ID Resolution', () => {
    const indexed = indexUiTreeForSoM([
      { name: 'Disabled OK', controlType: 'Button', x: 0.1, y: 0.1, width: 0.08, height: 0.04, isEnabled: false },
      { name: 'Save Profile', controlType: 'Button', x: 0.7, y: 0.8, width: 0.1, height: 0.04, isEnabled: true },
    ]);
    assert(resolveSoMElementId(indexed, 1) === null, 'Must reject disabled SoM element');
    const resolved = resolveSoMElementId(indexed, 2);
    assert(resolved?.name === 'Save Profile' && Math.abs(resolved.cx - 0.75) < 0.005, 'SoM resolution mismatch');
    return `Resolved SoM [#2] "${resolved.name}" -> (${resolved.cx}, ${resolved.cy})`;
  });

  await runCase('CU-08', 'Magnetic UIA Snap for Noisy Vision Coordinates', () => {
    const indexed = indexUiTreeForSoM([
      { name: 'Refresh', controlType: 'Button', x: 0.4, y: 0.5, width: 0.08, height: 0.04, isEnabled: true },
    ]);
    const snapped = snapToNearestUiElement(indexed, 0.452, 0.528);
    assert(snapped?.name === 'Refresh' && Math.abs(snapped.cx - 0.44) < 0.005, 'Magnetic snap failed');
    return `Snapped noisy (0.452, 0.528) -> exact center (${snapped.cx}, ${snapped.cy})`;
  });

  await runCase('CU-09', 'Parameterized Organization Recipe Substitution ({{host}})', async () => {
    const p = await proposeComputerUseStep(null, {
      goal: 'Configure proxy server to "proxy-eu.acme.com" now',
      platform: 'win32',
      savedRecipes: [
        {
          id: 'RCP-PROXY',
          name: 'Configure Corporate Proxy',
          goalPattern: 'configure proxy server',
          platform: 'win32',
          steps: [{ type: 'type', label: 'Proxy Address', x: 0.45, y: 0.35, text: '{{host}}' }],
        },
      ],
    });
    assert(p.providerUsed === 'org-recipe:RCP-PROXY' && p.text === 'proxy-eu.acme.com', `Template substitution failed: ${p.text}`);
    return `Substituted {{host}} -> "${p.text}" from goal into saved recipe`;
  });

  await runCase('CU-10', 'Atomic Deep OS Control Panel Batch (Windows & macOS)', () => {
    const winBatch = planBuiltinDeepOsBatch('Open Network Adapters to inspect ethernet', 'win32', []);
    const macBatch = planBuiltinDeepOsBatch('Open Sound Panel to fix audio', 'darwin', []);
    assert(winBatch?.action === 'batch' && winBatch.chainedActions?.[2]?.text === 'ncpa.cpl', 'Windows batch failed');
    assert(macBatch?.action === 'batch' && macBatch.chainedActions?.[2]?.text === 'Sound', 'macOS batch failed');
    return 'Generated atomic 3-step OS batches for Windows (ncpa.cpl) & macOS (Sound)';
  });

  await runCase('CU-11', 'Safety Policy Hard-Blocks Destructive Payloads (Single & Inside Batch)', () => {
    const single = assessComputerUseRisk({ action: 'type', text: 'rm -rf /', reasoning: 'wipe', confidence: 0.9, providerUsed: 'test' });
    const batched = assessComputerUseRisk({
      action: 'batch',
      chainedActions: [{ type: 'hotkey', keys: ['meta', 'r'] }, { type: 'type', text: 'powershell -enc AAAA' }],
      reasoning: 'encoded shell',
      confidence: 0.9,
      providerUsed: 'test',
    });
    assert(single.blockedBySafety === true && batched.blockedBySafety === true, 'Failed to block destructive payload');
    return 'Blocked destructive single command & encoded PowerShell hidden inside batch';
  });

  await runCase('CU-12', 'High-Risk Gating on Credentials, UAC & Dangerous Shortcuts', () => {
    const uac = assessComputerUseRisk({ action: 'click', targetLabel: 'Run as Administrator UAC Yes', reasoning: 'elevate', confidence: 0.95, providerUsed: 'test' });
    const altF4 = assessComputerUseRisk({ action: 'hotkey', modifiers: ['alt'], key: 'F4', reasoning: 'close', confidence: 0.95, providerUsed: 'test' });
    assert(uac.riskLevel === 'high' && !uac.autoApproveEligible && altF4.riskLevel === 'high' && !altF4.autoApproveEligible, 'Failed high-risk gating');
    return 'Enforced mandatory human confirmation on UAC elevation and Alt+F4';
  });

  await runCase('CU-13', 'Localized ROI Diff Anti-False-Stuck Detection', () => {
    const res = detectStuckTrajectory([
      { action: 'click', x: 0.25, y: 0.35, screenDiffPct: 0.2, localDiffPct: 14.2 },
      { action: 'click', x: 0.252, y: 0.351, screenDiffPct: 0.3, localDiffPct: 11.8 },
    ]);
    assert(!res.isStuck, 'Small checkbox ROI delta should not trigger false stuck alert');
    return 'Correctly recognized 14.2% local ROI change despite 0.2% global delta';
  });

  await runCase('CU-14', 'Post-Action UIA Verification (Toggle Achieved & UAC/Error Detection)', async () => {
    const ok = await verifyComputerUseOutcome(null, {
      goal: 'Enable Bluetooth',
      executedAction: 'ui_toggle',
      targetLabel: 'Bluetooth',
      beforeUiTree: [{ name: 'Bluetooth', controlType: 'ToggleSwitch', x: 0.5, y: 0.4, width: 0.1, height: 0.04, value: 'Off' }],
      afterUiTree: [{ name: 'Bluetooth', controlType: 'ToggleSwitch', x: 0.5, y: 0.4, width: 0.1, height: 0.04, value: 'On' }],
    });
    const err = await verifyComputerUseOutcome(null, {
      goal: 'Stop Service',
      executedAction: 'click',
      beforeUiTree: [{ name: 'Stop', controlType: 'Button', x: 0.5, y: 0.4, width: 0.1, height: 0.04 }],
      afterUiTree: [
        { name: 'Stop', controlType: 'Button', x: 0.5, y: 0.4, width: 0.1, height: 0.04 },
        { name: 'User Account Control - Permission Denied', controlType: 'Text', x: 0.3, y: 0.3, width: 0.4, height: 0.05 },
      ],
    });
    assert(ok.status === 'achieved' && err.status === 'uac_or_error', 'Post-action verification mismatch');
    return 'Verified achieved toggle state flip and caught UAC/Permission Denied dialog';
  });

  await runCase('CU-15', 'Closed-Loop Autonomous Multi-Step Episode + Auto-Recipe Compilation', async () => {
    let stage = 0;
    const ep = await runAutonomousComputerUseEpisode(
      null,
      { goal: 'Turn off WireGuard VPN', platform: 'win32', maxSteps: 5, allowMediumAutoApprove: true },
      {
        observe: async () =>
          stage === 0
            ? {
                windowTitle: 'Google Chrome',
                openWindows: [
                  { title: 'Google Chrome', processName: 'chrome', isForeground: true },
                  { title: 'WireGuard', processName: 'wireguard', isForeground: false },
                ],
                uiTree: [],
                ocrBlocks: [],
              }
            : stage === 1
            ? {
                windowTitle: 'WireGuard',
                openWindows: [{ title: 'WireGuard', processName: 'wireguard', isForeground: true }],
                uiTree: [{ name: 'Disconnect WireGuard', controlType: 'Button', x: 0.6, y: 0.7, width: 0.12, height: 0.05, isEnabled: true }],
                ocrBlocks: [],
              }
            : {
                windowTitle: 'WireGuard',
                openWindows: [{ title: 'WireGuard', processName: 'wireguard', isForeground: true }],
                uiTree: [{ name: 'Connect WireGuard', controlType: 'Button', x: 0.6, y: 0.7, width: 0.12, height: 0.05, isEnabled: true }],
                ocrBlocks: [],
              },
        execute: async () => {
          stage += 1;
          return { ok: true, screenDiffPct: 14.0, localDiffPct: 28.0 };
        },
      }
    );
    assert(ep.status === 'completed' && ep.stepsExecuted === 2 && Boolean(ep.compiledRecipe), `Autonomous episode failed: ${ep.status}`);
    return `Completed 2-step Focus -> Disconnect episode and auto-compiled recipe "${ep.compiledRecipe?.name}"`;
  });

  await runCase('CU-16', 'PII Scrubbing Before External Vision LLM Prompts', () => {
    const cleaned = scrubPII('Configure mail for jane.doe@corp.com on 10.0.4.22 SSN 123-45-6789');
    assert(!cleaned.includes('jane.doe@corp.com') && !cleaned.includes('10.0.4.22') && !cleaned.includes('123-45-6789'), 'PII leak detected');
    return 'Redacted email, private IP, and SSN before LLM serialization';
  });

  await runCase('CU-17', 'Fast Clipboard paste_text Auto-Selection for URLs & Long Strings', async () => {
    const p = await proposeComputerUseStep(null, {
      goal: 'Type "https://sso.acme-corp.internal/auth/callback?tenant=prod" into Server URL and press enter',
      platform: 'win32',
      uiTree: [{ name: 'Server URL', controlType: 'Edit', x: 0.25, y: 0.4, width: 0.5, height: 0.04, isEnabled: true }],
    });
    assert(p.action === 'paste_text' && p.pressEnter === true, `Expected paste_text, got ${p.action}`);
    return 'Selected instant clipboard paste_text for 56-char URL input';
  });

  await runCase('CU-18', 'Keyboard-First Dialog Dismissal (Escape) & Focused Toggle (Space)', async () => {
    const esc = await proposeComputerUseStep(null, {
      goal: 'Dismiss this popup dialog immediately',
      platform: 'win32',
    });
    const spc = await proposeComputerUseStep(null, {
      goal: 'Toggle Dark Mode',
      platform: 'win32',
      uiTree: [{ name: 'Dark Mode', controlType: 'ToggleSwitch', x: 0.4, y: 0.5, width: 0.1, height: 0.04, isEnabled: true, focused: true }],
    });
    assert(esc.action === 'key' && esc.key === 'Escape' && spc.action === 'key' && spc.key === 'Space', 'Keyboard-first shortcut mismatch');
    return 'Dispatched DPI-immune Escape for dialog dismissal and Space for focused toggle';
  });

  await runCase('CU-19', 'Multi-Step Built-In Outlook Work Offline GUI Workflow (Zero LLM Keys)', () => {
    const s1 = planBuiltinGuiWorkflow('Fix Outlook stuck in Work Offline mode', 'win32', []);
    const s2 = planBuiltinGuiWorkflow('Fix Outlook stuck in Work Offline mode', 'win32', [{ action: 'focus_window' }]);
    const s3 = planBuiltinGuiWorkflow('Fix Outlook stuck in Work Offline mode', 'win32', [{ action: 'focus_window' }, { action: 'batch' }]);
    assert(s1?.action === 'focus_window' && s2?.action === 'batch' && s3?.action === 'key' && s3.key === 'F9', 'Outlook workflow steps mismatch');
    return 'Completed 3-step Outlook workflow: focus_window -> Alt+S+W batch -> F9 sync';
  });

  await runCase('CU-20', 'Multi-Step Built-In WireGuard VPN Reconnect Workflow', () => {
    const s1 = planBuiltinGuiWorkflow('Reconnect WireGuard VPN client', 'win32', []);
    const s2 = planBuiltinGuiWorkflow('Reconnect WireGuard VPN client', 'win32', [{ action: 'focus_window' }]);
    const s3 = planBuiltinGuiWorkflow('Reconnect WireGuard VPN client', 'win32', [{ action: 'focus_window' }, { action: 'wait' }]);
    assert(s1?.action === 'focus_window' && s2?.action === 'wait' && s3?.action === 'run_playbook' && s3.playbookId === 'pb-dns-repair', 'VPN workflow mismatch');
    return 'Completed 3-step VPN workflow: focus_window -> settle wait -> pb-dns-repair';
  });

  await runCase('CU-21', 'Compound Multi-Clause Goal Sequencer (Type -> Click -> Done)', async () => {
    const goal = 'Type "vpn-eu.acme.com" into Server Address, then click Connect';
    assert(splitCompoundGoal(goal).length === 2, 'Expected 2 compound clauses');
    const uiTree: UiTreeElement[] = [
      { name: 'Server Address', controlType: 'Edit', x: 0.25, y: 0.35, width: 0.4, height: 0.04, isEnabled: true },
      { name: 'Connect', controlType: 'Button', x: 0.7, y: 0.35, width: 0.1, height: 0.04, isEnabled: true },
    ];
    const p1 = await proposeComputerUseStep(null, { goal, platform: 'win32', uiTree, stepHistory: [] });
    assert(p1.action === 'type' && p1.text === 'vpn-eu.acme.com' && p1.clauseIndex === 1 && p1.totalClauses === 2, `Clause 1 mismatch: ${p1.action}`);
    const p2 = await proposeComputerUseStep(null, {
      goal,
      platform: 'win32',
      uiTree,
      stepHistory: [{ action: 'type', x: p1.x, y: p1.y, text: p1.text, decision: 'approved' }],
    });
    assert(p2.action === 'click' && p2.snappedElement === 'Connect' && p2.clauseIndex === 2, `Clause 2 mismatch: ${p2.action}`);
    const p3 = await proposeComputerUseStep(null, {
      goal,
      platform: 'win32',
      uiTree,
      stepHistory: [
        { action: 'type', x: p1.x, y: p1.y, decision: 'approved' },
        { action: 'click', x: p2.x, y: p2.y, decision: 'approved' },
      ],
    });
    assert(p3.action === 'done', `Expected done after clause 2, got ${p3.action}`);
    return 'Sequenced 2-clause goal cleanly: type -> click Connect -> done';
  });

  await runCase('CU-22', 'Smart Scroll-to-Find Below-the-Fold Control Discovery', async () => {
    const pScroll = await proposeComputerUseStep(null, {
      goal: 'Click Network Reset button',
      platform: 'win32',
      windowTitle: 'Settings',
      uiTree: [{ name: 'Status', controlType: 'Text', x: 0.1, y: 0.1, width: 0.2, height: 0.04 }],
    });
    assert(pScroll.action === 'scroll' && pScroll.providerUsed === 'cu7-scroll-to-find', `Expected scroll-to-find, got ${pScroll.action}`);
    const pAtBottom = await proposeComputerUseStep(null, {
      goal: 'Click Network Reset button',
      platform: 'win32',
      windowTitle: 'Settings',
      uiTree: [{ name: 'Status', controlType: 'Text', x: 0.1, y: 0.1, width: 0.2, height: 0.04 }],
      stepHistory: [{ action: 'scroll', screenDiffPct: 0.1 }],
    });
    assert(pAtBottom.action !== 'scroll', 'Must stop scrolling once viewport reaches bottom (diff < 0.8%)');
    return 'Scrolled scrollable Settings pane and stopped cleanly at scroll bottom';
  });

  await runCase('CU-23', 'Multi-Monitor displayBounds Propagation (Monitor 2 Offset)', async () => {
    const mon2 = { x: 1920, y: 0, width: 2560, height: 1440 };
    const p = await proposeComputerUseStep(null, {
      goal: 'Click Save Settings',
      platform: 'win32',
      displayBounds: mon2,
      uiTree: [{ name: 'Save Settings', controlType: 'Button', x: 0.8, y: 0.9, width: 0.1, height: 0.04, isEnabled: true }],
    });
    assert(p.action === 'click' && p.displayBounds?.x === 1920 && p.displayBounds?.width === 2560, 'Monitor 2 displayBounds lost');
    return 'Preserved Monitor 2 displayBounds (x=1920, 2560x1440) on UIA click proposal';
  });

  await runCase('CU-24', 'Deterministic Action Rollback / Undo Engine', () => {
    const uType = computeRollbackAction({ action: 'type', text: 'wrong' } as any, 'win32');
    const uToggle = computeRollbackAction({ action: 'ui_toggle', targetName: 'Work Offline', controlType: 'ToggleSwitch' }, 'win32');
    const uClick = computeRollbackAction({ action: 'click' }, 'win32');
    assert(uType.type === 'hotkey' && uType.key === 'z' && uToggle.type === 'ui_toggle' && uClick.type === 'key' && uClick.key === 'Escape', 'Rollback mismatch');
    return 'Verified Ctrl+Z text undo, re-toggle rollback, and Escape modal dismiss';
  });

  await runCase('CU-25', 'Spatial Relative-Anchor Disambiguation (Repeated Table Buttons)', async () => {
    const p = await proposeComputerUseStep(null, {
      goal: 'Click Toggle next to Bluetooth',
      platform: 'win32',
      uiTree: [
        { name: 'Wi-Fi', controlType: 'Text', x: 0.1, y: 0.25, width: 0.15, height: 0.04 },
        { name: 'Toggle', controlType: 'ToggleSwitch', x: 0.7, y: 0.25, width: 0.08, height: 0.04, isEnabled: true },
        { name: 'Bluetooth', controlType: 'Text', x: 0.1, y: 0.55, width: 0.15, height: 0.04 },
        { name: 'Toggle', controlType: 'ToggleSwitch', x: 0.7, y: 0.55, width: 0.08, height: 0.04, isEnabled: true },
      ],
    });
    assert(p.providerUsed === 'cu8-spatial-anchor' && Math.abs((p.y || 0) - 0.57) < 0.02, `Picked wrong row toggle: y=${p.y}`);
    return `Disambiguated Bluetooth row Toggle at (${p.x}, ${p.y}) instead of Wi-Fi row`;
  });

  await runCase('CU-26', 'Blocking Popup Interceptor (Auto-Dismiss Nuisance & Halt on UAC)', async () => {
    const benign = await proposeComputerUseStep(null, {
      goal: 'Click Send/Receive',
      platform: 'win32',
      uiTree: [
        { name: 'Update Available', controlType: 'Text', x: 0.3, y: 0.3, width: 0.4, height: 0.05 },
        { name: 'Remind me later', controlType: 'Button', x: 0.4, y: 0.5, width: 0.16, height: 0.04, isEnabled: true },
      ],
    });
    assert(benign.providerUsed === 'cu8-popup-interceptor' && benign.action === 'click', 'Failed to auto-dismiss benign popup');
    const uac = await proposeComputerUseStep(null, {
      goal: 'Click Send/Receive',
      platform: 'win32',
      windowTitle: 'User Account Control',
      uiTree: [{ name: 'Do you want to allow this app to make changes?', controlType: 'Text', x: 0.2, y: 0.3, width: 0.6, height: 0.06 }],
    });
    assert(uac.providerUsed === 'cu8-popup-interceptor' && uac.action === 'escalate' && uac.riskLevel === 'high', 'Failed to halt on unexpected UAC modal');
    return 'Auto-dismissed "Remind me later" popup and halted immediately on UAC prompt';
  });

  await runCase('CU-27', 'Fuzzy Typo-Tolerant UIA Grounding (Levenshtein Similarity)', async () => {
    const p = await proposeComputerUseStep(null, {
      goal: 'Click Disconect Wiregaurd',
      platform: 'win32',
      uiTree: [{ name: 'Disconnect WireGuard', controlType: 'Button', x: 0.6, y: 0.7, width: 0.12, height: 0.05, isEnabled: true }],
    });
    assert(p.providerUsed === 'os-uia-tree' && p.action === 'click' && p.snappedElement === 'Disconnect WireGuard', `Fuzzy match failed: ${JSON.stringify(p)}`);
    return 'Matched typo "Disconect Wiregaurd" -> "Disconnect WireGuard" via Levenshtein similarity';
  });

  await runCase('CU-28', 'Conditional wait_for_ui Synchronization Primitive', async () => {
    const p = await proposeComputerUseStep(null, {
      goal: 'Wait for Device Manager to open',
      platform: 'win32',
    });
    assert(p.action === 'wait_for_ui' && p.targetName === 'Device Manager' && p.riskLevel === 'low', `wait_for_ui mismatch: ${JSON.stringify(p)}`);
    return `Emitted conditional wait_for_ui for "${p.targetName}" (timeout ${p.waitMs}ms)`;
  });

  await runCase('CU-29', 'Idempotent Toggle & Edit Value Skip (Never Flip Already-ON Switch)', async () => {
    const pToggle = await proposeComputerUseStep(null, {
      goal: 'Enable Windows Firewall',
      platform: 'win32',
      uiTree: [
        { name: 'Windows Firewall', controlType: 'ToggleSwitch', x: 0.6, y: 0.4, width: 0.1, height: 0.04, isEnabled: true, toggleState: 'on', value: 'On' },
      ],
    });
    const pEdit = await proposeComputerUseStep(null, {
      goal: 'Set "proxy.acme.com" in Proxy Server field',
      platform: 'win32',
      uiTree: [
        { name: 'Proxy Server', controlType: 'Edit', x: 0.3, y: 0.4, width: 0.3, height: 0.04, isEnabled: true, value: 'proxy.acme.com' },
      ],
    });
    assert(pToggle.action === 'done' && pToggle.providerUsed === 'cu9-idempotent-state-check', `Expected idempotent skip on ON toggle, got ${pToggle.action}`);
    assert(pEdit.action === 'done' && pEdit.providerUsed === 'cu9-idempotent-state-check', `Expected idempotent skip on matching Edit value, got ${pEdit.action}`);
    return 'Skipped redundant toggle & edit when UIA state already matched target';
  });

  await runCase('CU-30', 'Multi-Field Atomic Form Auto-Batcher + Credential High-Risk Escalation', async () => {
    const uiTree: UiTreeElement[] = [
      { name: 'Host', controlType: 'Edit', x: 0.25, y: 0.3, width: 0.3, height: 0.04, isEnabled: true },
      { name: 'Port', controlType: 'Edit', x: 0.25, y: 0.4, width: 0.15, height: 0.04, isEnabled: true },
      { name: 'Password', controlType: 'Edit', x: 0.25, y: 0.5, width: 0.3, height: 0.04, isEnabled: true },
      { name: 'Save', controlType: 'Button', x: 0.6, y: 0.6, width: 0.1, height: 0.04, isEnabled: true },
    ];
    const safeForm = await proposeComputerUseStep(null, {
      goal: 'Fill Host with "vpn.acme.com" and Port with "51820" then click Save',
      platform: 'win32',
      uiTree,
    });
    assert(
      safeForm.action === 'batch' &&
        safeForm.providerUsed === 'cu9-form-batcher' &&
        safeForm.chainedActions?.length === 3 &&
        safeForm.riskLevel === 'medium',
      `Safe form batch mismatch: ${JSON.stringify(safeForm)}`
    );
    const credForm = await proposeComputerUseStep(null, {
      goal: 'Fill Host with "vpn.acme.com" and Password with "s3cr3t" then click Save',
      platform: 'win32',
      uiTree,
    });
    assert(
      credForm.action === 'batch' && credForm.riskLevel === 'high' && !credForm.autoApproveEligible,
      `Password form must require high-risk approval: ${credForm.riskLevel}`
    );
    return 'Compiled 3-control atomic form batch and gated password form as high-risk';
  });

  await runCase('CU-31', 'Native Dropdown / ComboBox Selection (ui_select)', async () => {
    const p = await proposeComputerUseStep(null, {
      goal: 'Select "High Performance" from Power Plan dropdown',
      platform: 'win32',
      uiTree: [
        { name: 'Power Plan', controlType: 'ComboBox', x: 0.35, y: 0.45, width: 0.25, height: 0.04, isEnabled: true, value: 'Balanced' },
      ],
    });
    assert(
      p.action === 'ui_select' &&
        p.targetName === 'Power Plan' &&
        p.optionValue === 'High Performance' &&
        p.providerUsed === 'cu9-dropdown-select',
      `Dropdown ui_select mismatch: ${JSON.stringify(p)}`
    );
    return `Proposed native ui_select "${p.optionValue}" on ComboBox "${p.targetName}"`;
  });

  await runCase('CU-32', 'Native Window Lifecycle (window_action) & UI Value Read-Back (ui_read_value)', async () => {
    const winMax = await proposeComputerUseStep(null, {
      goal: 'Maximize Microsoft Outlook',
      platform: 'win32',
      openWindows: [{ title: 'Inbox - Microsoft Outlook', processName: 'OUTLOOK', isForeground: true }],
    });
    const readIp = await proposeComputerUseStep(null, {
      goal: 'Read IPv4 Address value',
      platform: 'win32',
      uiTree: [{ name: 'IPv4 Address', controlType: 'Text', x: 0.2, y: 0.3, width: 0.2, height: 0.04, value: '10.20.4.18' }],
    });
    assert(
      winMax.action === 'window_action' && winMax.windowOp === 'maximize' && winMax.windowTitle === 'Inbox - Microsoft Outlook',
      `window_action mismatch: ${JSON.stringify(winMax)}`
    );
    assert(
      readIp.action === 'ui_read_value' && readIp.targetName === 'IPv4 Address' && readIp.readValue === '10.20.4.18',
      `ui_read_value mismatch: ${JSON.stringify(readIp)}`
    );
    return `Verified native maximize "${winMax.windowTitle}" and UIA read-back "${readIp.readValue}"`;
  });

  await runCase('CU-33', 'Zero-Click Direct launch_url / launch_app + Shell/XSS Safety Hard-Block', async () => {
    const safeUrl = await proposeComputerUseStep(null, {
      goal: 'Open https://portal.office.com',
      platform: 'win32',
    });
    const badUrl = await proposeComputerUseStep(null, {
      goal: 'Open javascript:alert(1)',
      platform: 'win32',
    });
    const safeApp = await proposeComputerUseStep(null, {
      goal: 'Launch Microsoft Teams',
      platform: 'win32',
      openWindows: [],
    });
    const badApp = await proposeComputerUseStep(null, {
      goal: 'Launch cmd.exe',
      platform: 'win32',
      openWindows: [],
    });
    assert(safeUrl.action === 'launch_url' && safeUrl.riskLevel === 'low', `Safe launch_url failed: ${safeUrl.action}`);
    assert(badUrl.blockedBySafety === true && badUrl.action === 'escalate', 'Must block javascript: URL');
    assert(safeApp.action === 'launch_app' && safeApp.riskLevel === 'low', `Safe launch_app failed: ${safeApp.action}`);
    assert(badApp.blockedBySafety === true && badApp.action === 'escalate', 'Must block cmd.exe launch_app');
    return 'Approved https:// & Microsoft Teams launch while hard-blocking javascript: and cmd.exe';
  });

  await runCase('CU-34', 'Native Open/Save File Dialog Auto-Navigator (Direct Path Injection)', async () => {
    const p = await proposeComputerUseStep(null, {
      goal: 'Attach C:\\Logs\\vpn-diagnostics.log',
      platform: 'win32',
      windowTitle: 'Open',
      uiTree: [
        { name: 'File name:', controlType: 'Edit', x: 0.25, y: 0.82, width: 0.45, height: 0.04, isEnabled: true },
        { name: 'Open', controlType: 'Button', x: 0.75, y: 0.88, width: 0.1, height: 0.04, isEnabled: true },
      ],
    });
    assert(
      p.action === 'batch' &&
        p.providerUsed === 'cu10-file-dialog' &&
        p.chainedActions?.[0]?.type === 'paste_text' &&
        p.chainedActions?.[0]?.text === 'C:\\Logs\\vpn-diagnostics.log' &&
        p.chainedActions?.[0]?.pressEnter === true,
      `File dialog auto-navigator failed: ${JSON.stringify(p)}`
    );
    return 'Injected full path directly into Open dialog File name: field via paste_text + Enter';
  });

  await runCase('CU-35', '2-Stage Right-Click Context Menu Workflow (Right-Click -> MenuItem)', async () => {
    const goal = 'Right click Ethernet Adapter and select Disable';
    const step1 = await proposeComputerUseStep(null, {
      goal,
      platform: 'win32',
      uiTree: [{ name: 'Ethernet Adapter', controlType: 'ListItem', x: 0.2, y: 0.3, width: 0.25, height: 0.05, isEnabled: true }],
      stepHistory: [],
    });
    assert(step1.action === 'right_click' && step1.providerUsed === 'cu10-context-menu', `Context menu Step 1 failed: ${step1.action}`);
    const step2 = await proposeComputerUseStep(null, {
      goal,
      platform: 'win32',
      preferNativeInvoke: true,
      uiTree: [
        { name: 'Ethernet Adapter', controlType: 'ListItem', x: 0.2, y: 0.3, width: 0.25, height: 0.05, isEnabled: true },
        { name: 'Disable', controlType: 'MenuItem', x: 0.32, y: 0.36, width: 0.12, height: 0.03, isEnabled: true },
        { name: 'Status', controlType: 'MenuItem', x: 0.32, y: 0.39, width: 0.12, height: 0.03, isEnabled: true },
      ],
      stepHistory: [{ action: 'right_click', x: step1.x, y: step1.y, targetLabel: step1.targetLabel, decision: 'approved' }],
    });
    assert(step2.action === 'ui_invoke' && step2.snappedElement === 'Disable' && step2.providerUsed === 'cu10-context-menu', `Context menu Step 2 failed: ${JSON.stringify(step2)}`);
    return 'Executed 2-stage right_click -> native ui_invoke context MenuItem "Disable"';
  });

  await runCase('CU-36', 'Anti-Animation wait_for_screen_stable & Multi-Modal Recovery Hints', async () => {
    const pStable = await proposeComputerUseStep(null, {
      goal: 'Wait for screen to stabilize',
      platform: 'win32',
    });
    assert(pStable.action === 'wait_for_screen_stable' && pStable.riskLevel === 'low', `wait_for_screen_stable failed: ${pStable.action}`);

    let attempts = 0;
    const ep = await runAutonomousComputerUseEpisode(
      null,
      { goal: 'Click Reconnect Tunnel', platform: 'win32', maxSteps: 4, allowMediumAutoApprove: true },
      {
        observe: async () =>
          attempts < 2
            ? {
                windowTitle: 'VPN Client',
                openWindows: [{ title: 'VPN Client', processName: 'vpn', isForeground: true }],
                uiTree: [{ name: 'Reconnect Tunnel', controlType: 'Button', x: 0.5, y: 0.5, width: 0.12, height: 0.04, isEnabled: true }],
                ocrBlocks: [],
              }
            : {
                windowTitle: 'VPN Client - Connected',
                openWindows: [{ title: 'VPN Client - Connected', processName: 'vpn', isForeground: true }],
                uiTree: [{ name: 'Disconnect Tunnel', controlType: 'Button', x: 0.5, y: 0.5, width: 0.12, height: 0.04, isEnabled: true }],
                ocrBlocks: [],
              },
        execute: async () => {
          attempts += 1;
          return attempts === 1
            ? { ok: true, screenDiffPct: 0.05, localDiffPct: 0.1 }
            : { ok: true, screenDiffPct: 16.5, localDiffPct: 32.0 };
        },
      }
    );
    assert(
      ep.status === 'completed' &&
        ep.trace[0]?.recoveryHint?.includes('double_click') &&
        ep.trace[1]?.proposal.action === 'double_click',
      `Adaptive recovery failed: ${JSON.stringify(ep.trace.map((t) => ({ a: t.proposal.action, h: t.recoveryHint })))}`
    );
    return 'Verified wait_for_screen_stable and live click -> double_click autonomous recovery';
  });

  await runCase('CU-37', 'Hierarchical Tree-View Expansion (ui_expand_tree) & Tab-Strip Navigation', async () => {
    const expandParent = await proposeComputerUseStep(null, {
      goal: 'Expand Network adapters > Intel Wi-Fi 6',
      platform: 'win32',
      uiTree: [
        { name: 'Network adapters', controlType: 'TreeItem', x: 0.1, y: 0.25, width: 0.25, height: 0.04, isEnabled: true },
        { name: 'Display adapters', controlType: 'TreeItem', x: 0.1, y: 0.31, width: 0.25, height: 0.04, isEnabled: true },
      ],
    });
    assert(expandParent.action === 'ui_expand_tree' && expandParent.targetName === 'Network adapters', `Tree expand failed: ${expandParent.action}`);
    const selectLeaf = await proposeComputerUseStep(null, {
      goal: 'Expand Network adapters > Intel Wi-Fi 6',
      platform: 'win32',
      uiTree: [
        { name: 'Network adapters', controlType: 'TreeItem', x: 0.1, y: 0.25, width: 0.25, height: 0.04, isEnabled: true },
        { name: 'Intel Wi-Fi 6 AX201', controlType: 'TreeItem', x: 0.14, y: 0.29, width: 0.28, height: 0.04, isEnabled: true },
      ],
    });
    assert(selectLeaf.action === 'click' && selectLeaf.snappedElement === 'Intel Wi-Fi 6 AX201', `Tree leaf select failed: ${selectLeaf.action}`);
    const switchTab = await proposeComputerUseStep(null, {
      goal: 'Switch to Security tab',
      platform: 'win32',
      uiTree: [
        { name: 'General', controlType: 'TabItem', x: 0.1, y: 0.1, width: 0.08, height: 0.03, isEnabled: true },
        { name: 'Security', controlType: 'TabItem', x: 0.19, y: 0.1, width: 0.08, height: 0.03, isEnabled: true },
      ],
    });
    assert(switchTab.providerUsed === 'cu11-tab-navigator' && switchTab.snappedElement === 'Security', `Tab switch failed: ${JSON.stringify(switchTab)}`);
    return 'Verified ui_expand_tree parent -> leaf selection and TabItem navigation';
  });

  await runCase('CU-38', 'Semantic Drag-and-Drop & Precision Slider Percentage Control', async () => {
    const dragAct = await proposeComputerUseStep(null, {
      goal: 'Drag vpn.log onto Support Folder',
      platform: 'win32',
      uiTree: [
        { name: 'vpn.log', controlType: 'ListItem', x: 0.15, y: 0.3, width: 0.12, height: 0.04, isEnabled: true },
        { name: 'Support Folder', controlType: 'ListItem', x: 0.65, y: 0.5, width: 0.14, height: 0.05, isEnabled: true },
      ],
    });
    assert(
      dragAct.action === 'drag' &&
        dragAct.providerUsed === 'cu11-semantic-drag' &&
        Math.abs((dragAct.fromX || 0) - 0.21) < 0.01 &&
        Math.abs((dragAct.x || 0) - 0.72) < 0.01,
      `Semantic drag failed: ${JSON.stringify(dragAct)}`
    );
    const sliderAct = await proposeComputerUseStep(null, {
      goal: 'Set Speaker Volume slider to 75%',
      platform: 'win32',
      uiTree: [{ name: 'Speaker Volume', controlType: 'Slider', x: 0.2, y: 0.4, width: 0.4, height: 0.04, isEnabled: true }],
    });
    assert(
      sliderAct.action === 'click' &&
        sliderAct.providerUsed === 'cu11-slider-control' &&
        Math.abs((sliderAct.x || 0) - 0.5) < 0.01,
      `Slider 75% math failed: x=${sliderAct.x}`
    );
    return `Grounded drag (${dragAct.fromX},${dragAct.fromY})->(${dragAct.x},${dragAct.y}) & slider 75% -> x=${sliderAct.x}`;
  });

  await runCase('CU-39', 'Native Clipboard Extraction (read_clipboard) & Hover-to-Reveal', async () => {
    const clip = await proposeComputerUseStep(null, {
      goal: 'Read clipboard contents',
      platform: 'win32',
    });
    const copyRead = await proposeComputerUseStep(null, {
      goal: 'Copy and read error message',
      platform: 'win32',
    });
    const hov = await proposeComputerUseStep(null, {
      goal: 'Hover over Network Settings',
      platform: 'win32',
      uiTree: [{ name: 'Network Settings', controlType: 'MenuItem', x: 0.1, y: 0.2, width: 0.2, height: 0.04, isEnabled: true }],
    });
    assert(clip.action === 'read_clipboard' && clip.riskLevel === 'low', `read_clipboard failed: ${clip.action}`);
    assert(copyRead.action === 'batch' && copyRead.chainedActions?.[2]?.type === 'read_clipboard', 'copy+read batch failed');
    assert(hov.action === 'hover' && hov.riskLevel === 'low' && Math.abs((hov.x || 0) - 0.2) < 0.01, `hover failed: ${JSON.stringify(hov)}`);
    return 'Verified read_clipboard, Ctrl+C copy-read batch, and hover-to-reveal primitive';
  });

  await runCase('CU-40', 'Structured Post-Condition Assertions (Present, Absent & Window Title)', async () => {
    const met = await verifyComputerUseOutcome(null, {
      goal: 'Reconnect Corporate VPN',
      executedAction: 'click',
      afterWindowTitle: 'WireGuard - Connected',
      afterUiTree: [{ name: 'Status: Connected', controlType: 'Text', x: 0.2, y: 0.2, width: 0.2, height: 0.04 }],
      expectedWindowTitle: 'Connected',
      expectedTextPresent: 'Status: Connected',
      expectedTextAbsent: 'Disconnected',
    });
    const unmet = await verifyComputerUseOutcome(null, {
      goal: 'Reconnect Corporate VPN',
      executedAction: 'click',
      afterWindowTitle: 'WireGuard - Connecting',
      afterUiTree: [{ name: 'Status: Disconnected', controlType: 'Text', x: 0.2, y: 0.2, width: 0.2, height: 0.04 }],
      expectedTextPresent: 'Status: Connected',
      expectedTextAbsent: 'Disconnected',
    });
    assert(met.verified === true && met.status === 'achieved', `Expected assertion pass, got ${JSON.stringify(met)}`);
    assert(unmet.verified === false && unmet.summary.includes('Post-condition not yet met'), `Expected assertion fail, got ${JSON.stringify(unmet)}`);
    return 'Verified deterministic post-condition pass & unmet-state reporting';
  });

  await runCase('CU-41', 'System Tray Icon Direct Invocation (ui_click_tray)', async () => {
    const p = await proposeComputerUseStep(null, {
      goal: 'Open OneDrive in system tray',
      platform: 'win32',
    });
    assert(
      p.action === 'ui_click_tray' && p.targetName === 'OneDrive' && p.riskLevel === 'low',
      `ui_click_tray mismatch: ${JSON.stringify(p)}`
    );
    return `Invoked "${p.targetName}" directly via native Shell_TrayWnd ui_click_tray`;
  });

  await runCase('CU-42', 'Native UIA Scroll-Into-View (ui_scroll_into_view)', async () => {
    const p = await proposeComputerUseStep(null, {
      goal: 'Scroll to Print Spooler',
      platform: 'win32',
    });
    assert(
      p.action === 'ui_scroll_into_view' && p.targetName === 'Print Spooler' && p.riskLevel === 'low',
      `ui_scroll_into_view mismatch: ${JSON.stringify(p)}`
    );
    return `Proposed native ScrollItemPattern ui_scroll_into_view for "${p.targetName}"`;
  });

  await runCase('CU-43', 'Cross-Platform In-Page Search & Reload Shortcuts (Win vs macOS)', async () => {
    const winFind = await proposeComputerUseStep(null, {
      goal: 'Find on page "ERR_CERT_AUTHORITY_INVALID"',
      platform: 'win32',
    });
    const macFind = await proposeComputerUseStep(null, {
      goal: 'Find on page "ERR_CERT_AUTHORITY_INVALID"',
      platform: 'darwin',
    });
    const winReload = await proposeComputerUseStep(null, {
      goal: 'Refresh the page',
      platform: 'win32',
    });
    const macReload = await proposeComputerUseStep(null, {
      goal: 'Refresh the page',
      platform: 'darwin',
    });
    assert(
      winFind.action === 'batch' &&
        winFind.chainedActions?.[0]?.keys?.[0] === 'ctrl' &&
        macFind.action === 'batch' &&
        macFind.chainedActions?.[0]?.keys?.[0] === 'meta',
      'Cross-platform Find shortcut mismatch'
    );
    assert(winReload.key === 'F5' && macReload.modifiers?.[0] === 'meta' && macReload.key === 'r', 'Reload shortcut mismatch');
    return 'Verified Ctrl+F/F5 on Windows and Cmd+F/Cmd+R on macOS';
  });

  await runCase('CU-44', 'Atomic Select-All + Copy + Read & Dangerous Chord High-Risk Gate', async () => {
    const selCopy = await proposeComputerUseStep(null, {
      goal: 'Select all and copy',
      platform: 'win32',
    });
    const safeChord = await proposeComputerUseStep(null, {
      goal: 'Press Ctrl+Shift+T',
      platform: 'win32',
    });
    const dangerChord = await proposeComputerUseStep(null, {
      goal: 'Press Alt+F4',
      platform: 'win32',
    });
    assert(
      selCopy.action === 'batch' && selCopy.chainedActions?.length === 5 && selCopy.chainedActions?.[4]?.type === 'read_clipboard',
      'Select-all+copy batch mismatch'
    );
    assert(safeChord.action === 'hotkey' && safeChord.riskLevel === 'low', 'Ctrl+Shift+T should be low-risk');
    assert(dangerChord.action === 'hotkey' && dangerChord.riskLevel === 'high' && !dangerChord.autoApproveEligible, 'Alt+F4 must be gated high-risk');
    return 'Verified 5-step Select-All+Copy+Read batch and high-risk Alt+F4 enforcement';
  });

  await runCase('CU-45', 'Desktop Pre-Flight Guard (Locked Workstation & Windows UIPI Mismatch)', async () => {
    const locked = await proposeComputerUseStep(null, {
      goal: 'Click Disconnect WireGuard',
      platform: 'win32',
      preflight: { sessionLocked: true, dpiScalePercent: 125, monitorCount: 2 },
    });
    const uipi = await proposeComputerUseStep(null, {
      goal: 'Click Apply in Device Manager',
      platform: 'win32',
      preflight: { uipiBlocked: true, foregroundProcess: 'mmc', agentElevated: false },
    });
    assert(locked.action === 'escalate' && locked.providerUsed === 'cu13-preflight-guard', 'Must halt when workstation is locked');
    assert(uipi.action === 'escalate' && uipi.providerUsed === 'cu13-preflight-guard', 'Must halt on UIPI elevation mismatch');
    return 'Halted blind GUI clicks on locked workstation and UIPI-elevated foreground window';
  });

  await runCase('CU-46', 'Multi-Language OS UI Grounding (EN Goals -> French/Spanish Controls + Diacritics)', async () => {
    const frSave = await proposeComputerUseStep(null, {
      goal: 'Click Save',
      platform: 'win32',
      uiTree: [
        { name: 'Annuler', controlType: 'Button', x: 0.4, y: 0.8, width: 0.1, height: 0.04, isEnabled: true },
        { name: 'Enregistrer', controlType: 'Button', x: 0.6, y: 0.8, width: 0.12, height: 0.04, isEnabled: true },
      ],
    });
    const esVpn = await proposeComputerUseStep(null, {
      goal: 'Turn off WireGuard',
      platform: 'win32',
      uiTree: [
        { name: 'Configuración', controlType: 'Button', x: 0.1, y: 0.1, width: 0.15, height: 0.04, isEnabled: true },
        { name: 'Desconectar WireGuard', controlType: 'Button', x: 0.55, y: 0.65, width: 0.18, height: 0.04, isEnabled: true },
      ],
    });
    assert(frSave.action === 'click' && frSave.snappedElement === 'Enregistrer', `French Save match failed: ${JSON.stringify(frSave)}`);
    assert(esVpn.action === 'click' && esVpn.snappedElement === 'Desconectar WireGuard', `Spanish Disconnect match failed: ${JSON.stringify(esVpn)}`);
    return 'Grounded English goals to French "Enregistrer" and Spanish "Desconectar WireGuard"';
  });

  await runCase('CU-47', 'Multi-Column Table Row Action Matcher (Repeated Row Buttons)', async () => {
    const p = await proposeComputerUseStep(null, {
      goal: 'Click End task for Google Chrome',
      platform: 'win32',
      uiTree: [
        { name: 'Microsoft Teams', controlType: 'ListItem', x: 0.1, y: 0.25, width: 0.3, height: 0.04, isEnabled: true },
        { name: 'End task', controlType: 'Button', x: 0.75, y: 0.25, width: 0.1, height: 0.04, isEnabled: true },
        { name: 'Google Chrome', controlType: 'ListItem', x: 0.1, y: 0.45, width: 0.3, height: 0.04, isEnabled: true },
        { name: 'End task', controlType: 'Button', x: 0.75, y: 0.45, width: 0.1, height: 0.04, isEnabled: true },
        { name: 'Slack', controlType: 'ListItem', x: 0.1, y: 0.65, width: 0.3, height: 0.04, isEnabled: true },
        { name: 'End task', controlType: 'Button', x: 0.75, y: 0.65, width: 0.1, height: 0.04, isEnabled: true },
      ],
    });
    assert(
      p.providerUsed === 'cu13-table-row-matcher' && Math.abs((p.y || 0) - 0.47) < 0.02,
      `Table row matcher picked wrong row: ${JSON.stringify(p)}`
    );
    return `Selected Google Chrome row "End task" at (${p.x}, ${p.y}) instead of Teams/Slack rows`;
  });

  await runCase('CU-48', 'Stuck-GUI to Deterministic OS Playbook Self-Healing Bridge', async () => {
    const p = await proposeComputerUseStep(null, {
      goal: 'Restart Print Spooler queue',
      platform: 'win32',
      stepHistory: [
        { action: 'click', x: 0.5, y: 0.5, screenDiffPct: 0.1, localDiffPct: 0.2 },
        { action: 'click', x: 0.501, y: 0.501, screenDiffPct: 0.1, localDiffPct: 0.2 },
        { action: 'click', x: 0.502, y: 0.5, screenDiffPct: 0.0, localDiffPct: 0.1 },
      ],
    });
    assert(
      p.action === 'run_playbook' && p.playbookId === 'pb-printer-spooler' && p.providerUsed === 'cu13-stuck-playbook-bridge',
      `Stuck playbook bridge failed: ${JSON.stringify(p)}`
    );
    return `Pivoted stuck GUI clicks automatically to deterministic playbook "${p.playbookId}"`;
  });

  const passedScenarios = results.filter((r) => r.passed).length;
  const avgMs = Math.round(results.reduce((acc, r) => acc + r.latencyMs, 0) / Math.max(1, results.length));

  return {
    version: '13.0',
    totalScenarios: results.length,
    passedScenarios,
    scorePercent: Math.round((passedScenarios / results.length) * 100),
    averageLatencyMs: avgMs,
    results,
  };
}

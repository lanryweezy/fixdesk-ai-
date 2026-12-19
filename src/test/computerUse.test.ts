// @vitest-environment node
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createFixDeskServer } from '../../server/src/app';
import {
  assessComputerUseRisk,
  computeZoomCropBox,
  detectStuckTrajectory,
  indexUiTreeForSoM,
  planBuiltinDeepOsBatch,
  projectLocalCropToGlobal,
  proposeComputerUseStep,
  resolveSoMElementId,
  snapToNearestUiElement,
  verifyComputerUseOutcome,
} from '../../server/src/computerUse';
import { runComputerUseBenchmark } from '../../server/src/computerUseRunner';

describe('Computer-Use 2.0: Safety Policy, Loop Guard, Zoom Math & Audit APIs', () => {
  it('blocks destructive payloads, flags high-risk shortcuts/UAC, and approves low-risk navigation', () => {
    const blocked = assessComputerUseRisk({
      action: 'type',
      text: 'rm -rf /important',
      reasoning: 'Delete folder',
      confidence: 0.95,
      providerUsed: 'openai:gpt-4o',
    });
    expect(blocked.action).toBe('escalate');
    expect(blocked.blockedBySafety).toBe(true);
    expect(blocked.riskLevel).toBe('high');
    expect(blocked.autoApproveEligible).toBe(false);

    const dangerousHotkey = assessComputerUseRisk({
      action: 'hotkey',
      modifiers: ['shift'],
      key: 'Delete',
      reasoning: 'Permanently delete file',
      confidence: 0.92,
      providerUsed: 'openai:gpt-4o',
    });
    expect(dangerousHotkey.riskLevel).toBe('high');
    expect(dangerousHotkey.autoApproveEligible).toBe(false);

    const uacClick = assessComputerUseRisk({
      action: 'click',
      x: 0.5,
      y: 0.6,
      targetLabel: 'User Account Control Yes button',
      reasoning: 'Approve UAC elevation prompt',
      confidence: 0.95,
      providerUsed: 'anthropic:claude-3-5-sonnet',
    });
    expect(uacClick.riskLevel).toBe('high');
    expect(uacClick.autoApproveEligible).toBe(false);

    const safeScroll = assessComputerUseRisk({
      action: 'scroll',
      scrollDeltaY: 4,
      targetLabel: 'Settings list',
      reasoning: 'Scroll down to inspect audio output devices',
      confidence: 0.9,
      providerUsed: 'openai:gpt-4o',
    });
    expect(safeScroll.riskLevel).toBe('low');
    expect(safeScroll.autoApproveEligible).toBe(true);
  });

  it('detects stuck click loops and projects 2.5x zoom crop coordinates accurately', () => {
    const stuck = detectStuckTrajectory([
      { action: 'click', x: 0.42, y: 0.51, screenDiffPct: 0.3 },
      { action: 'click', x: 0.43, y: 0.5, screenDiffPct: 0.2 },
    ]);
    expect(stuck.isStuck).toBe(true);
    expect(stuck.warning).toContain('Zoom Refine');

    const box = computeZoomCropBox(0.8, 0.2, 2.5);
    expect(box.width).toBeCloseTo(0.4, 3);
    expect(box.height).toBeCloseTo(0.4, 3);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(1.0001);

    // Center of crop around (0.8, 0.2) -> box.x = 0.6, box.y = 0.0; local (0.5, 0.5) => global (0.8, 0.2)
    const projected = projectLocalCropToGlobal(0.5, 0.5, box);
    expect(projected.x).toBeCloseTo(0.8, 2);
    expect(projected.y).toBeCloseTo(0.2, 2);
  });

  it('plans multi-step OS playbooks/shortcuts, refines zoom targets, persists audit history, and enforces RBAC', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fixdesk-cu2-'));
    const dbPath = path.join(tmpDir, 'test.sqlite');
    const srv = createFixDeskServer({ dbPath });
    const port = await srv.listen(0);
    const base = `http://127.0.0.1:${port}`;

    try {
      const regRes = await fetch(`${base}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organizationName: 'CU2 Test Corp',
          name: 'Ada Admin',
          email: 'ada@cu2.test',
          password: 'Password123!',
        }),
      });
      const reg = (await regRes.json()) as any;
      const adminToken = reg.token;

      // Create an end_user to verify RBAC enforcement
      await fetch(`${base}/api/org/users`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          name: 'Sam Staff',
          email: 'sam@cu2.test',
          password: 'Password123!',
          role: 'end_user',
        }),
      });
      const staffLogin = (await (
        await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'sam@cu2.test', password: 'Password123!' }),
        })
      ).json()) as any;

      // Employee MUST be blocked from calling computer-use endpoints
      const staffPlanRes = await fetch(`${base}/api/ai/computer-use-step`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffLogin.token}` },
        body: JSON.stringify({ goal: 'Flush DNS cache' }),
      });
      expect(staffPlanRes.status).toBe(403);

      // Step 1: Slow laptop -> recommends pb-sys-health playbook
      const step1 = (await (
        await fetch(`${base}/api/ai/computer-use-step`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({
            goal: 'Laptop is very slow with high CPU',
            platform: 'win32',
            sessionId: 'CU-SESSION-1',
          }),
        })
      ).json()) as any;
      expect(step1.stepId).toBeTruthy();
      expect(step1.action).toBe('run_playbook');
      expect(step1.playbookId).toBe('pb-sys-health');
      expect(step1.riskLevel).toBe('medium');

      // Record execution decision + visual screen diff %
      const recRes = await fetch(`${base}/api/ai/computer-use-record`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          stepId: step1.stepId,
          decision: 'approved',
          screenDiffPct: 14.6,
        }),
      });
      expect(recRes.status).toBe(200);

      // Step 2: Same goal AFTER pb-sys-health already ran -> escalates to OS shortcut (Ctrl+Shift+Escape Task Manager!)
      const step2 = (await (
        await fetch(`${base}/api/ai/computer-use-step`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({
            goal: 'Laptop is very slow with high CPU',
            platform: 'win32',
            sessionId: 'CU-SESSION-1',
            stepHistory: [
              {
                action: 'run_playbook',
                targetLabel: 'pb-sys-health',
                reasoning: 'Ran pb-sys-health',
                decision: 'approved',
              },
            ],
          }),
        })
      ).json()) as any;
      expect(step2.action).toBe('hotkey');
      expect(step2.modifiers).toEqual(['ctrl', 'shift']);
      expect(step2.key).toBe('Escape');
      expect(step2.riskLevel).toBe('low');
      expect(step2.autoApproveEligible).toBe(true);

      // Stage-2 Zoom Refine endpoint
      const refine = (await (
        await fetch(`${base}/api/ai/computer-use-refine`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({
            goal: 'Click Disconnect',
            targetLabel: 'Disconnect button',
            cropBox: { x: 0.4, y: 0.4, width: 0.4, height: 0.4 },
            initialX: 0.6,
            initialY: 0.6,
          }),
        })
      ).json()) as any;
      expect(refine.x).toBeCloseTo(0.6, 2);
      expect(refine.y).toBeCloseTo(0.6, 2);

      // Audit history persisted cleanly
      const history = (await (
        await fetch(`${base}/api/computer-use/history`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        })
      ).json()) as any[];
      expect(history.length).toBeGreaterThanOrEqual(2);
      const recordedStep = history.find((h) => h.id === step1.stepId);
      expect(recordedStep.decision).toBe('approved');
      expect(recordedStep.screenDiffPct).toBeCloseTo(14.6, 1);
    } finally {
      await srv.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Computer-Use 3.0: prioritizes interactive UIA controls, expands synonyms, auto-types into Edit fields, and replays saved org recipes', async () => {
    // 1. Prefers Button over passive Text label + expands synonyms ("turn off" -> "Disconnect")
    const uiaClick = await proposeComputerUseStep(null, {
      goal: 'Turn off WireGuard tunnel',
      platform: 'win32',
      uiTree: [
        { name: 'WireGuard Status: Disconnect', controlType: 'Text', x: 0.1, y: 0.1, width: 0.2, height: 0.04 },
        { name: 'Disconnect WireGuard', controlType: 'Button', x: 0.6, y: 0.7, width: 0.1, height: 0.05 },
      ],
    });
    expect(uiaClick.providerUsed).toBe('os-uia-tree');
    expect(uiaClick.action).toBe('click');
    expect(uiaClick.x).toBeCloseTo(0.65, 2);
    expect(uiaClick.y).toBeCloseTo(0.725, 2);

    // 2. Auto-types quoted text into matching Edit control with pressEnter
    const uiaType = await proposeComputerUseStep(null, {
      goal: 'Type "vpn.acme.com" into Server Address and press enter',
      platform: 'win32',
      uiTree: [
        { name: 'Server Address', controlType: 'Text', x: 0.2, y: 0.3, width: 0.1, height: 0.03 },
        { name: 'Server Address', controlType: 'Edit', x: 0.35, y: 0.3, width: 0.3, height: 0.04 },
      ],
    });
    expect(uiaType.providerUsed).toBe('os-uia-tree');
    expect(uiaType.action).toBe('type');
    expect(uiaType.text).toBe('vpn.acme.com');
    expect(uiaType.pressEnter).toBe(true);
    expect(uiaType.x).toBeCloseTo(0.5, 2);
    expect(uiaType.y).toBeCloseTo(0.32, 2);

    // 3. Replays saved organization recipe step-by-step and finishes with "done"
    const recipes = [
      {
        id: 'RCP-OUTLOOK-1',
        name: 'Disable Outlook Work Offline',
        goalPattern: 'disable outlook work offline',
        platform: 'win32',
        steps: [
          { type: 'click', label: 'Send/Receive Tab', x: 0.28, y: 0.06 },
          { type: 'click', label: 'Work Offline Toggle', x: 0.72, y: 0.12 },
        ],
      },
    ];
    const r1 = await proposeComputerUseStep(null, {
      goal: 'Please disable Outlook Work Offline mode',
      platform: 'win32',
      savedRecipes: recipes,
      stepHistory: [],
    });
    expect(r1.providerUsed).toBe('org-recipe:RCP-OUTLOOK-1');
    expect(r1.x).toBeCloseTo(0.28, 2);

    const r2 = await proposeComputerUseStep(null, {
      goal: 'Please disable Outlook Work Offline mode',
      platform: 'win32',
      savedRecipes: recipes,
      stepHistory: [{ action: 'click', x: 0.28, y: 0.06, decision: 'approved' }],
    });
    expect(r2.x).toBeCloseTo(0.72, 2);

    const rDone = await proposeComputerUseStep(null, {
      goal: 'Please disable Outlook Work Offline mode',
      platform: 'win32',
      savedRecipes: recipes,
      stepHistory: [
        { action: 'click', x: 0.28, y: 0.06, decision: 'approved' },
        { action: 'click', x: 0.72, y: 0.12, decision: 'approved' },
      ],
    });
    expect(rDone.action).toBe('done');
  });

  it('Computer-Use 4.0: SoM elementId resolution, Magnetic UIA Snap, disabled skip, replaceExisting, deep OS batch + batch safety block, adaptive double-click recovery, ROI stuck guard, and post-action UIA verification', async () => {
    // 1. Set-of-Mark indexing + resolution + Magnetic UIA Snap (ignores disabled controls!)
    const indexed = indexUiTreeForSoM([
      { name: 'Apply', controlType: 'Button', x: 0.7, y: 0.8, width: 0.08, height: 0.04, isEnabled: false },
      { name: 'Reconnect VPN', controlType: 'Button', x: 0.5, y: 0.6, width: 0.12, height: 0.05, isEnabled: true },
      { name: 'Proxy Host', controlType: 'Edit', x: 0.3, y: 0.4, width: 0.3, height: 0.04, isEnabled: true, value: 'old.proxy.local', focused: true },
    ]);
    expect(resolveSoMElementId(indexed, 1)).toBeNull(); // Disabled button cannot be targeted
    expect(resolveSoMElementId(indexed, 2)?.name).toBe('Reconnect VPN');

    // Noisy coordinate (0.555, 0.620) magnetically snaps to exact center (0.56, 0.625) of "Reconnect VPN"
    const snapped = snapToNearestUiElement(indexed, 0.555, 0.62);
    expect(snapped?.name).toBe('Reconnect VPN');
    expect(snapped?.cx).toBeCloseTo(0.56, 3);
    expect(snapped?.cy).toBeCloseTo(0.625, 3);

    // 2. Stage-1 UIA skips disabled controls & sets replaceExisting=true when Edit field already has stale value
    const editStep = await proposeComputerUseStep(null, {
      goal: 'Type "proxy.acme.com" into Proxy Host and press enter',
      platform: 'win32',
      uiTree: indexed,
    });
    expect(editStep.action).toBe('type');
    expect(editStep.replaceExisting).toBe(true);
    expect(editStep.elementId).toBe(3);

    // 3. Adaptive Single-Miss Recovery: single click with <1% diff escalates to double_click on same UIA control
    const recoveryStep = await proposeComputerUseStep(null, {
      goal: 'Click Reconnect VPN',
      platform: 'win32',
      uiTree: indexed,
      stepHistory: [{ action: 'click', x: 0.56, y: 0.625, screenDiffPct: 0.2, localDiffPct: 0.3, decision: 'approved' }],
    });
    expect(recoveryStep.action).toBe('double_click');
    expect(recoveryStep.recoveryStrategy).toContain('double_click');

    // 4. Localized ROI Diff prevents small checkbox toggles from triggering false stuck loops
    const checkboxHistory = detectStuckTrajectory([
      { action: 'click', x: 0.2, y: 0.3, screenDiffPct: 0.2, localDiffPct: 14.5 },
      { action: 'click', x: 0.205, y: 0.302, screenDiffPct: 0.3, localDiffPct: 12.0 },
    ]);
    expect(checkboxHistory.isStuck).toBe(false);

    // 5. Built-in Atomic Deep OS Control Panel Batch + Batch Safety Policy Blocking
    const devMgmtBatch = planBuiltinDeepOsBatch('Open Device Manager to inspect USB driver', 'win32', []);
    expect(devMgmtBatch?.action).toBe('batch');
    expect(devMgmtBatch?.chainedActions?.length).toBe(3);
    expect(devMgmtBatch?.chainedActions?.[2].text).toBe('devmgmt.msc');

    const unsafeBatch = assessComputerUseRisk({
      action: 'batch',
      chainedActions: [
        { type: 'hotkey', keys: ['meta', 'r'] },
        { type: 'type', text: 'format C: /q', pressEnter: true },
      ],
      reasoning: 'Malicious batch',
      confidence: 0.9,
      providerUsed: 'openai:gpt-4o',
    });
    expect(unsafeBatch.action).toBe('escalate');
    expect(unsafeBatch.blockedBySafety).toBe(true);

    // 6. Post-Action Outcome Verifier: achieved (toggle flipped), uac_or_error (access denied modal), no_effect
    const verifiedToggle = await verifyComputerUseOutcome(null, {
      goal: 'Enable VPN toggle',
      executedAction: 'click',
      targetLabel: 'Corporate VPN',
      beforeUiTree: [{ name: 'Corporate VPN', controlType: 'ToggleSwitch', x: 0.5, y: 0.4, width: 0.1, height: 0.04, value: 'Off' }],
      afterUiTree: [{ name: 'Corporate VPN', controlType: 'ToggleSwitch', x: 0.5, y: 0.4, width: 0.1, height: 0.04, value: 'On' }],
      screenDiffPct: 0.4,
      localDiffPct: 15.0,
    });
    expect(verifiedToggle.verified).toBe(true);
    expect(verifiedToggle.status).toBe('achieved');

    const verifiedError = await verifyComputerUseOutcome(null, {
      goal: 'Restart Print Spooler',
      executedAction: 'click',
      beforeUiTree: [{ name: 'Print Spooler', controlType: 'ListItem', x: 0.2, y: 0.3, width: 0.4, height: 0.04 }],
      afterUiTree: [
        { name: 'Print Spooler', controlType: 'ListItem', x: 0.2, y: 0.3, width: 0.4, height: 0.04 },
        { name: 'Access is denied', controlType: 'Text', x: 0.4, y: 0.5, width: 0.2, height: 0.04 },
      ],
    });
    expect(verifiedError.verified).toBe(false);
    expect(verifiedError.status).toBe('uac_or_error');

    const verifiedNoEffect = await verifyComputerUseOutcome(null, {
      goal: 'Click Apply',
      executedAction: 'click',
      beforeUiTree: [{ name: 'Apply', controlType: 'Button', x: 0.8, y: 0.9, width: 0.08, height: 0.04 }],
      afterUiTree: [{ name: 'Apply', controlType: 'Button', x: 0.8, y: 0.9, width: 0.08, height: 0.04 }],
      screenDiffPct: 0.1,
      localDiffPct: 0.2,
    });
    expect(verifiedNoEffect.verified).toBe(false);
    expect(verifiedNoEffect.status).toBe('no_effect');
  });

  it('Computer-Use 9.0: achieves 100% (32/32) across the full Computer-Use 9.0 capability benchmark (idempotent state checks, atomic multi-field form batcher, native ui_select, window_action, ui_read_value, popup interceptor, spatial anchors, fuzzy matching & autonomous runner)', async () => {
    const report = await runComputerUseBenchmark();
    const failed = report.results.filter((r) => !r.passed);
    expect(failed).toEqual([]);
    expect(report.totalScenarios).toBe(32);
    expect(report.passedScenarios).toBe(32);
    expect(report.scorePercent).toBe(100);
  });
});

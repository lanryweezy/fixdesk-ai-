// @vitest-environment node
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createFixDeskServer } from '../../server/src/app';

describe('Full Closed-Loop Ticket-to-Fix Engine (Auto-Fix / Guide User / Escalate to Human + AI vs Human Scoreboard)', () => {
  it('automatically creates tracked tickets, resolves via ai_autonomous & ai_guided with verified proof, enforces safety escalation to human_engineer, and computes AI vs Human metrics', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fixdesk-t2f-'));
    const dbPath = path.join(tmpDir, 't2f.sqlite');
    const srv = createFixDeskServer({ dbPath });
    const port = await srv.listen(0);
    const base = `http://127.0.0.1:${port}`;

    try {
      // 1. Register org + admin + employee
      const reg = (await (
        await fetch(`${base}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            organizationName: 'ClosedLoop Corp',
            name: 'Ada IT Admin',
            email: 'ada@closedloop.io',
            password: 'Password123!',
          }),
        })
      ).json()) as any;
      const adminHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${reg.token}` };

      await fetch(`${base}/api/org/users`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          name: 'Tunde Employee',
          email: 'tunde@closedloop.io',
          password: 'Password123!',
          role: 'end_user',
        }),
      });
      const empLogin = (await (
        await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'tunde@closedloop.io', password: 'Password123!' }),
        })
      ).json()) as any;
      const empHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${empLogin.token}` };

      // 2. Path A: Autonomous Computer-Use Fix -> auto-creates ticket, verifies UIA diff proof, stamps ai_autonomous & learns recipe
      const autoRes = (await (
        await fetch(`${base}/api/tickets/report-and-fix`, {
          method: 'POST',
          headers: empHeaders,
          body: JSON.stringify({
            title: 'Turn off WireGuard VPN',
            description: 'WireGuard tunnel is stuck connected and blocking local printer',
            category: 'VPN / Network',
            priority: 'Medium',
            preferredMode: 'auto_fix',
            stages: [
              {
                windowTitle: 'Google Chrome',
                openWindows: [
                  { title: 'Google Chrome', processName: 'chrome', isForeground: true },
                  { title: 'WireGuard', processName: 'wireguard', isForeground: false },
                ],
                uiTree: [],
              },
              {
                windowTitle: 'WireGuard',
                openWindows: [{ title: 'WireGuard', processName: 'wireguard', isForeground: true }],
                uiTree: [
                  { name: 'Disconnect WireGuard', controlType: 'Button', x: 0.6, y: 0.7, width: 0.12, height: 0.05, isEnabled: true },
                ],
              },
              {
                windowTitle: 'WireGuard - Disconnected',
                openWindows: [{ title: 'WireGuard - Disconnected', processName: 'wireguard', isForeground: true }],
                uiTree: [
                  { name: 'Connect WireGuard', controlType: 'Button', x: 0.6, y: 0.7, width: 0.12, height: 0.05, isEnabled: true },
                ],
              },
            ],
          }),
        })
      ).json()) as any;

      expect(autoRes.createdNewTicket).toBe(true);
      expect(autoRes.modeChosen).toBe('auto_fix');
      expect(autoRes.resolved).toBe(true);
      expect(autoRes.resolvedBy).toBe('ai_autonomous');
      expect(autoRes.ticket.status).toBe('AI Resolved');
      expect(autoRes.ticket.resolvedBy).toBe('ai_autonomous');
      expect(autoRes.ticket.verificationProof?.verifiedBy).toBe('uia-diff');
      expect(autoRes.ticket.verificationProof?.compiledRecipeName).toContain('Auto-Learned:');

      // 3. Path B: Guide User Step-by-Step -> creates ticket + interactive guide -> employee confirms fixed -> stamps ai_guided
      const guideRes = (await (
        await fetch(`${base}/api/tickets/report-and-fix`, {
          method: 'POST',
          headers: empHeaders,
          body: JSON.stringify({
            title: 'Outlook stuck in Work Offline mode',
            description: 'Please guide me step by step to reconnect my Outlook inbox',
            category: 'Email / Outlook',
            preferredMode: 'guide_user',
          }),
        })
      ).json()) as any;

      expect(guideRes.modeChosen).toBe('guide_user');
      expect(guideRes.resolved).toBe(false);
      expect(guideRes.guideSteps.length).toBeGreaterThanOrEqual(4);
      expect(guideRes.ticket.status).toBe('In Progress');

      const completeGuide = (await (
        await fetch(`${base}/api/tickets/${guideRes.ticketId}/complete-guided-fix`, {
          method: 'POST',
          headers: empHeaders,
          body: JSON.stringify({
            completedStepIds: guideRes.guideSteps.map((s: any) => s.id),
            note: 'Clicked Work Offline off and inbox synced immediately',
          }),
        })
      ).json()) as any;

      expect(completeGuide.ok).toBe(true);
      expect(completeGuide.resolvedBy).toBe('ai_guided');
      expect(completeGuide.ticket.status).toBe('AI Resolved');
      expect(completeGuide.ticket.resolvedBy).toBe('ai_guided');
      expect(completeGuide.ticket.aiVerificationStatus).toBe('verified');
      expect(completeGuide.ticket.verificationProof?.verifiedBy).toBe('guided-checklist');

      // 4. Path C: Hard Safety Escalation (BitLocker / Ransomware) MUST override preferredMode='auto_fix' -> Escalate to Human IT -> Human Resolves -> stamps human_engineer
      const escRes = (await (
        await fetch(`${base}/api/tickets/report-and-fix`, {
          method: 'POST',
          headers: empHeaders,
          body: JSON.stringify({
            title: 'BitLocker recovery key screen on boot',
            description: 'My laptop is asking for a BitLocker recovery key after BIOS update',
            category: 'Hardware',
            priority: 'High',
            preferredMode: 'auto_fix',
          }),
        })
      ).json()) as any;

      expect(escRes.modeChosen).toBe('escalate_human');
      expect(escRes.resolved).toBe(false);
      expect(escRes.ticket.status).toBe('Needs Attention');
      expect(escRes.assignedTechnician).toBe('Ada IT Admin');

      const humanResolved = (await (
        await fetch(`${base}/api/tickets/${escRes.ticketId}`, {
          method: 'PATCH',
          headers: adminHeaders,
          body: JSON.stringify({
            status: 'Resolved',
            resolution: 'Verified employee identity and provided Azure AD BitLocker recovery key.',
          }),
        })
      ).json()) as any;

      expect(humanResolved.status).toBe('Resolved');
      expect(humanResolved.resolvedBy).toBe('human_engineer');
      expect(humanResolved.verificationProof?.verifiedBy).toBe('human-engineer');

      // 5. Verify AI vs. Human Scoreboard API (/api/org/ai-metrics)
      const metrics = (await (
        await fetch(`${base}/api/org/ai-metrics`, { headers: adminHeaders })
      ).json()) as any;

      expect(metrics.aiAutonomousCount).toBe(1);
      expect(metrics.aiGuidedCount).toBe(1);
      expect(metrics.humanResolvedCount).toBe(1);
      expect(metrics.aiTotalResolvedCount).toBe(2);
      expect(metrics.totalResolvedCount).toBe(3);
      expect(metrics.aiSharePercent).toBe(67);
      expect(metrics.humanSharePercent).toBe(33);
      expect(metrics.verifiedAccuracyPercent).toBe(100);
    } finally {
      await srv.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

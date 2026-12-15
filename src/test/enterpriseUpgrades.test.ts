// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { createFixDeskServer } from '../../server/src/app';
import { parseAndValidateCommand } from '../../electron/commandSecurity';

describe('Enterprise Upgrades: Closed-Loop Verification, Computer-Use, Playbooks, Identity Actions & ClickUp', () => {
  it('validates expanded safe remediation commands and blocks dangerous subcommands', () => {
    expect(parseAndValidateCommand('ipconfig /flushdns', 'win32').ok).toBe(true);
    expect(parseAndValidateCommand('sc query spooler', 'win32').ok).toBe(true);
    expect(parseAndValidateCommand('winget list', 'win32').ok).toBe(true);
    expect(parseAndValidateCommand('dscacheutil -flushcache', 'darwin').ok).toBe(true);
    expect(parseAndValidateCommand('resolvectl status', 'linux').ok).toBe(true);

    // Strictly blocked dangerous subcommands
    expect(parseAndValidateCommand('sc delete spooler', 'win32').ok).toBe(false);
    expect(parseAndValidateCommand('winget install badapp', 'win32').ok).toBe(false);
    expect(parseAndValidateCommand('sc query spooler && calc.exe', 'win32').ok).toBe(false);
  });

  it('verifies closed-loop AI resolution metrics, identity actions, ClickUp bot, and computer-use planner end-to-end', async () => {
    const srv = createFixDeskServer({ dbPath: ':memory:' });
    try {
      const server = await new Promise<any>((resolve) => {
        const s = srv.httpServer.listen(0, '127.0.0.1', () => resolve(s));
      });
      const base = `http://127.0.0.1:${server.address().port}`;

      const regRes = await fetch(`${base}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organizationName: 'Orbit Global',
          name: 'Ada Admin',
          email: 'ada@orbit.test',
          password: 'Password123!',
        }),
      });
      const reg = await regRes.json();
      const adminHeaders = {
        Authorization: `Bearer ${reg.token}`,
        'Content-Type': 'application/json',
      };

      // Create an end_user to verify RBAC separation
      await fetch(`${base}/api/org/users`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          name: 'Sam Staff',
          email: 'sam@orbit.test',
          password: 'Password123!',
          role: 'end_user',
        }),
      });
      const staffLogin = await (
        await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'sam@orbit.test', password: 'Password123!' }),
        })
      ).json();
      const staffHeaders = {
        Authorization: `Bearer ${staffLogin.token}`,
        'Content-Type': 'application/json',
      };

      // 1. Closed-loop AI Resolution Verification + Live Metrics
      const t1 = await (
        await fetch(`${base}/api/tickets`, {
          method: 'POST',
          headers: staffHeaders,
          body: JSON.stringify({
            title: 'WireGuard VPN disconnects every 5 minutes',
            description: 'Corporate WireGuard VPN drops and internal DNS fails.',
          }),
        })
      ).json();
      const auto1 = await (
        await fetch(`${base}/api/tickets/${t1.id}/auto-resolve`, {
          method: 'POST',
          headers: adminHeaders,
        })
      ).json();
      expect(auto1.outcome.resolved).toBe(true);
      expect(auto1.ticket.aiVerificationStatus).toBe('pending');

      const verifyOk = await (
        await fetch(`${base}/api/tickets/${t1.id}/verify-resolution`, {
          method: 'POST',
          headers: staffHeaders,
          body: JSON.stringify({ verified: true, note: 'DNS flush fixed it' }),
        })
      ).json();
      expect(verifyOk.ticket.aiVerificationStatus).toBe('verified');

      const t2 = await (
        await fetch(`${base}/api/tickets`, {
          method: 'POST',
          headers: staffHeaders,
          body: JSON.stringify({
            title: 'Outlook stuck updating inbox',
            description: 'Outlook desktop email mailbox stopped syncing after password change.',
          }),
        })
      ).json();
      await fetch(`${base}/api/tickets/${t2.id}/auto-resolve`, {
        method: 'POST',
        headers: adminHeaders,
      });
      const verifyFail = await (
        await fetch(`${base}/api/tickets/${t2.id}/verify-resolution`, {
          method: 'POST',
          headers: staffHeaders,
          body: JSON.stringify({ verified: false, note: 'Still stuck after profile rebuild' }),
        })
      ).json();
      expect(verifyFail.ticket.status).toBe('Needs Attention');
      expect(verifyFail.ticket.aiVerificationStatus).toBe('reopened');
      expect(verifyFail.assignedTechnician).toBe('Ada Admin');

      const metrics = await (
        await fetch(`${base}/api/org/ai-metrics`, { headers: adminHeaders })
      ).json();
      expect(metrics.verifiedCount).toBe(1);
      expect(metrics.reopenedCount).toBe(1);
      expect(metrics.verifiedAccuracyPercent).toBe(50);
      expect(metrics.reopenRatePercent).toBe(50);

      // 2. Computer-Use Planner API
      const cuRes = await fetch(`${base}/api/ai/computer-use-step`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ goal: 'Fix corporate VPN DNS issue', platform: 'win32' }),
      });
      const cu = await cuRes.json();
      expect(cu.action).toBe('run_playbook');
      expect(cu.playbookId).toBe('pb-dns-repair');
      expect(cu.requiresApproval).toBe(true);

      // 3. Expanded Playbooks List
      const playbooks = await (
        await fetch(`${base}/api/playbooks`, { headers: adminHeaders })
      ).json();
      expect(playbooks.some((p: any) => p.id === 'pb-dns-repair')).toBe(true);
      expect(playbooks.some((p: any) => p.id === 'pb-printer-spooler')).toBe(true);
      expect(playbooks.some((p: any) => p.id === 'pb-software-inventory')).toBe(true);

      // 4. Identity Action Connectors + RBAC check
      const staffBlockedId = await fetch(`${base}/api/identity/actions`, {
        method: 'POST',
        headers: staffHeaders,
        body: JSON.stringify({ action: 'unlock_account', targetEmail: 'sam@orbit.test' }),
      });
      expect(staffBlockedId.status).toBe(403);

      const idRes = await fetch(`${base}/api/identity/actions`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          action: 'revoke_sessions',
          targetEmail: 'sam@orbit.test',
          ticketId: t2.id,
        }),
      });
      expect(idRes.status).toBe(200);
      const idData = await idRes.json();
      expect(idData.ok).toBe(true);
      expect(idData.summary).toContain('sam@orbit.test');

      // 5. ClickUp Outbound Integration + ClickUp Inbound Webhook
      const cuIntRes = await fetch(`${base}/api/org/integrations`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          type: 'clickup',
          name: 'IT Escalations List',
          endpointUrl: 'https://api.clickup.com/api/v2/list/123456/task',
          secret: 'pk_test_clickup',
        }),
      });
      expect(cuIntRes.status).toBe(201);

      const cuHookRes = await fetch(`${base}/api/bots/clickup/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-FixDesk-Webhook-Secret': reg.organization.webhookSecret,
        },
        body: JSON.stringify({
          task_id: 'cu_9912',
          task: {
            name: 'Wi-Fi connected but no internet access',
            description: 'DNS timeout and cannot browse on corporate Wi-Fi.',
            creator: { username: 'Sam Staff' },
          },
        }),
      });
      expect(cuHookRes.status).toBe(200);
      const cuHook = await cuHookRes.json();
      expect(cuHook.source).toBe('clickup');
      expect(cuHook.escalatedToHuman).toBe(false);

      // 6. Org Chat Channels (Employee read-only, Admin editable) & Live Bot Simulator
      const staffPatchChannels = await fetch(`${base}/api/org/channels`, {
        method: 'PATCH',
        headers: staffHeaders,
        body: JSON.stringify({ botDisplayName: 'Hacked Bot' }),
      });
      expect(staffPatchChannels.status).toBe(403);

      const adminPatchChannels = await fetch(`${base}/api/org/channels`, {
        method: 'PATCH',
        headers: adminHeaders,
        body: JSON.stringify({ botDisplayName: 'Orbit IT Teammate', botHandle: '@orbit-it', clickup: true }),
      });
      expect(adminPatchChannels.status).toBe(200);
      const employeeChannels = await (
        await fetch(`${base}/api/org/channels`, { headers: staffHeaders })
      ).json();
      expect(employeeChannels.botDisplayName).toBe('Orbit IT Teammate');
      expect(employeeChannels.clickup).toBe(true);

      const simTurn1 = await (
        await fetch(`${base}/api/bots/simulate`, {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            channel: 'slack',
            conversationId: 'SIM-THREAD-1',
            senderName: 'Sam Staff',
            text: 'My WireGuard VPN disconnects every 5 minutes and internal DNS fails',
          }),
        })
      ).json();
      expect(simTurn1.escalatedToHuman).toBe(false);
      expect(simTurn1.replyText).toContain('Hi Sam');

      const simTurn2 = await (
        await fetch(`${base}/api/bots/simulate`, {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            channel: 'slack',
            conversationId: 'SIM-THREAD-1',
            senderName: 'Sam Staff',
            text: 'still not working please escalate',
          }),
        })
      ).json();
      expect(simTurn2.escalatedToHuman).toBe(true);
      expect(simTurn2.assignedTechnician).toBe('Ada Admin');
    } finally {
      await srv.close();
    }
  });
});

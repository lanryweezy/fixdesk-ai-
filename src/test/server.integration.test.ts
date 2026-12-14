// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import WebSocket from 'ws';
import { createFixDeskServer, type FixDeskServerInstance } from '../../server/src/app';

describe('FixDesk Multi-Tenant Server End-to-End Integration', () => {
  let server: FixDeskServerInstance;
  let baseUrl: string;
  let wsUrl: string;

  beforeAll(async () => {
    server = createFixDeskServer({ dbPath: ':memory:' });
    const port = await server.listen(0);
    baseUrl = `http://127.0.0.1:${port}`;
    wsUrl = `ws://127.0.0.1:${port}/ws`;
  });

  afterAll(async () => {
    await server.close();
  });

  async function api(path: string, init: RequestInit = {}) {
    const res = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init.headers || {}),
      },
    });
    const body = await res.json().catch(() => ({}));
    return { status: res.status, body };
  }

  it('enforces multi-tenant isolation, RBAC, internal notes, webhooks, device commands, and WS signaling', async () => {
    // 1. Register Organization A (SMB/Enterprise tenant)
    const regA = await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        organizationName: 'Acme Corp',
        name: 'Alice Admin',
        email: 'alice@acme.test',
        password: 'password123',
      }),
    });
    expect(regA.status).toBe(201);
    const adminToken = regA.body.token as string;
    const enrollmentToken = regA.body.organization.enrollmentToken as string;
    const webhookSecret = regA.body.organization.webhookSecret as string;
    expect(enrollmentToken).toMatch(/^fxenroll_/);

    // 2. Register Organization B (to verify tenant isolation)
    const regB = await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        organizationName: 'Globex Inc',
        name: 'Bob Admin',
        email: 'bob@globex.test',
        password: 'password123',
      }),
    });
    expect(regB.status).toBe(201);
    const orgBToken = regB.body.token as string;

    // 3. Admin A creates an end_user in Org A
    const createEmp = await api('/api/org/users', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        name: 'Eve Employee',
        email: 'eve@acme.test',
        password: 'password123',
        role: 'end_user',
      }),
    });
    expect(createEmp.status).toBe(201);

    const loginEmp = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'eve@acme.test', password: 'password123' }),
    });
    expect(loginEmp.status).toBe(200);
    const empToken = loginEmp.body.token as string;

    // 4. Verify RBAC: End user cannot access admin fleet devices or create org users
    const deniedDevices = await api('/api/devices', {
      headers: { Authorization: `Bearer ${empToken}` },
    });
    expect(deniedDevices.status).toBe(403);

    // 5. End user creates a frustrated VPN ticket -> default automation rule escalates to High
    const ticketRes = await api('/api/tickets', {
      method: 'POST',
      headers: { Authorization: `Bearer ${empToken}` },
      body: JSON.stringify({
        title: 'VPN keeps dropping again',
        description: 'I am frustrated, my VPN disconnects every 5 minutes and I cannot work.',
      }),
    });
    expect(ticketRes.status).toBe(201);
    const ticketId = ticketRes.body.id as string;
    expect(ticketRes.body.priority).toBe('High');

    // Org B must NOT see Org A's ticket
    const orgBTickets = await api('/api/tickets', {
      headers: { Authorization: `Bearer ${orgBToken}` },
    });
    expect(orgBTickets.status).toBe(200);
    expect(orgBTickets.body.length).toBe(0);

    // 6. Admin adds an internal IT note AND a public reply; end user must ONLY see public reply
    await api(`/api/tickets/${ticketId}/comments`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ message: 'Internal: check gateway radius logs', isInternal: true }),
    });
    await api(`/api/tickets/${ticketId}/comments`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ message: 'We are looking into your VPN issue now.', isInternal: false }),
    });

    const empTicketView = await api(`/api/tickets/${ticketId}`, {
      headers: { Authorization: `Bearer ${empToken}` },
    });
    expect(empTicketView.status).toBe(200);
    const empMessages = empTicketView.body.activities.map((a: any) => a.message);
    expect(empMessages).toContain('We are looking into your VPN issue now.');
    expect(empMessages).not.toContain('Internal: check gateway radius logs');

    // 7. Inbound Webhook-to-Ticket creates a ticket in Org A
    const webhookRes = await api('/api/webhooks/inbound-ticket', {
      method: 'POST',
      headers: { 'X-FixDesk-Webhook-Secret': webhookSecret },
      body: JSON.stringify({
        title: 'Email bounce from Outlook',
        description: 'Sales team cannot send external emails.',
        reporterName: 'Email Gateway',
        source: 'Email',
      }),
    });
    expect(webhookRes.status).toBe(201);

    // End user still only sees their OWN ticket (not webhook ticket)
    const empList = await api('/api/tickets', {
      headers: { Authorization: `Bearer ${empToken}` },
    });
    expect(empList.body.length).toBe(1);

    // Admin sees both tickets
    const adminList = await api('/api/tickets', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(adminList.body.length).toBe(2);

    // 8. Endpoint Agent Enrollment, Heartbeat & Remote Allowlisted Command Queue
    const enrollRes = await api('/api/devices/enroll', {
      method: 'POST',
      body: JSON.stringify({
        enrollmentToken,
        hostname: 'ACME-WIN-01',
        osPlatform: 'win32',
        osDistro: 'Windows 11 Pro',
        loggedInUser: 'eve',
      }),
    });
    expect(enrollRes.status).toBe(201);
    const { deviceId, deviceToken } = enrollRes.body;

    // Dangerous shell injection command is blocked at the server BEFORE reaching device
    const blockedCmd = await api(`/api/devices/${deviceId}/commands`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ command: 'ipconfig && calc.exe' }),
    });
    expect(blockedCmd.status).toBe(400);
    expect(blockedCmd.body.blocked).toBe(true);

    // Valid allowlisted Windows diagnostic command succeeds
    const queuedCmd = await api(`/api/devices/${deviceId}/commands`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ command: 'ipconfig /all' }),
    });
    expect(queuedCmd.status).toBe(201);
    const commandId = queuedCmd.body.id as string;

    // Device sends heartbeat and receives pending command
    const hbRes = await api('/api/devices/heartbeat', {
      method: 'POST',
      headers: { 'X-Device-Token': deviceToken },
      body: JSON.stringify({ cpuUsage: 34, memUsage: 62, diskUsage: 48 }),
    });
    expect(hbRes.status).toBe(200);
    expect(hbRes.body.pendingCommands.length).toBe(1);
    expect(hbRes.body.pendingCommands[0].id).toBe(commandId);

    // Device posts command result (with PII that gets scrubbed!)
    const cmdDone = await api(`/api/devices/commands/${commandId}/result`, {
      method: 'POST',
      headers: { 'X-Device-Token': deviceToken },
      body: JSON.stringify({
        status: 'completed',
        stdout: 'IPv4 Address: 10.0.1.55 user=eve@acme.test',
      }),
    });
    expect(cmdDone.status).toBe(200);

    const history = await api(`/api/devices/${deviceId}/commands`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(history.body[0].status).toBe('completed');
    expect(history.body[0].stdout).toContain('[IP_REDACTED]');
    expect(history.body[0].stdout).toContain('[EMAIL_REDACTED]');

    // Audit log recorded enrollment, blocked command, queued command, and completed execution
    const audit = await api('/api/audit-logs', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(audit.body.length).toBeGreaterThanOrEqual(4);

    // 9. Cross-Machine WebSocket Remote Support Signaling & Consent Handshake
    const adminWs = new WebSocket(`${wsUrl}?token=${encodeURIComponent(adminToken)}`);
    const deviceWs = new WebSocket(`${wsUrl}?deviceToken=${encodeURIComponent(deviceToken)}`);

    await Promise.all([
      new Promise<void>((r) => adminWs.once('open', () => r())),
      new Promise<void>((r) => deviceWs.once('open', () => r())),
    ]);

    const deviceGotRequest = new Promise<any>((resolve) => {
      deviceWs.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.event === 'remote:request') resolve(msg.payload);
      });
    });

    adminWs.send(
      JSON.stringify({
        event: 'remote:request',
        payload: { sessionId: 'REM-TEST-1', targetDeviceId: deviceId, ticketId },
      })
    );

    const reqPayload = await deviceGotRequest;
    expect(reqPayload.sessionId).toBe('REM-TEST-1');
    expect(reqPayload.technicianName).toBe('Alice Admin');

    adminWs.close();
    deviceWs.close();

    // 10. Phase 3: Cross-Platform Remediation Playbook + Safe Computer-Use Step Planner
    const playbooksRes = await api('/api/playbooks', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(playbooksRes.status).toBe(200);
    expect(playbooksRes.body.length).toBeGreaterThanOrEqual(3);

    const runPbRes = await api(`/api/devices/${deviceId}/playbooks/pb-net-diag/run`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(runPbRes.status).toBe(201);
    expect(runPbRes.body.queued.length).toBe(3);

    const cuRes = await api('/api/ai/computer-use-step', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ goal: 'My VPN and DNS are not resolving', platform: 'win32' }),
    });
    expect(cuRes.status).toBe(200);
    expect(cuRes.body.requiresApproval).toBe(true);
    expect(cuRes.body.action).toBe('run_playbook');
    expect(cuRes.body.playbookId).toBe('pb-net-diag');

    // 11. Phase 3: Semantic RAG Knowledge Base Search & Grounded AI Chat
    const kbCreate1 = await api('/api/solutions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        problemDescription: 'Corporate WireGuard VPN tunnel drops on Windows 11',
        solutionDescription: 'Flush DNS cache and reset the WireGuard network adapter.',
        tags: ['vpn', 'wireguard', 'dns'],
      }),
    });
    expect(kbCreate1.status).toBe(201);

    await api('/api/solutions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        problemDescription: 'Office laser printer paper jam on tray 2',
        solutionDescription: 'Open rear cover and pull jammed sheet slowly.',
        tags: ['printer', 'hardware'],
      }),
    });

    const ragSearch = await api('/api/solutions/semantic-search', {
      method: 'POST',
      headers: { Authorization: `Bearer ${empToken}` },
      body: JSON.stringify({ query: 'wireguard vpn adapter keeps dropping' }),
    });
    expect(ragSearch.status).toBe(200);
    expect(ragSearch.body[0].id).toBe(kbCreate1.body.id);

    const groundedChat = await api('/api/ai/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${empToken}` },
      body: JSON.stringify({ message: 'My wireguard vpn tunnel keeps dropping on windows' }),
    });
    expect(groundedChat.status).toBe(200);
    expect(groundedChat.body.sources.length).toBeGreaterThanOrEqual(1);
    expect(groundedChat.body.reply).toContain('WireGuard');

    // 12. Phase 3: Real OIDC SSO Config + SCIM 2.0 User Provisioning & Deprovisioning
    const ssoSave = await api('/api/org/sso', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        issuerUrl: 'https://login.microsoftonline.com/tenant-id/v2.0',
        clientId: 'fixdesk-enterprise-client',
        authorizationEndpoint: 'https://login.microsoftonline.com/tenant-id/oauth2/v2.0/authorize',
        tokenEndpoint: 'https://login.microsoftonline.com/tenant-id/oauth2/v2.0/token',
        allowedDomains: ['acme.test'],
        enabled: true,
      }),
    });
    expect(ssoSave.status).toBe(200);

    const ssoInit = await api(`/api/auth/sso/${regA.body.organization.id}/login?mode=json`);
    expect(ssoInit.status).toBe(200);
    expect(ssoInit.body.authorizeUrl).toContain('code_challenge_method=S256');
    expect(ssoInit.body.authorizeUrl).toContain('client_id=fixdesk-enterprise-client');

    const scimTokRes = await api('/api/org/scim-token/rotate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(scimTokRes.status).toBe(200);
    const scimToken = scimTokRes.body.scimToken as string;

    const scimCreate = await api('/scim/v2/Users', {
      method: 'POST',
      headers: { Authorization: `Bearer ${scimToken}` },
      body: JSON.stringify({
        userName: 'scim.user@acme.test',
        displayName: 'SCIM Synced User',
      }),
    });
    expect(scimCreate.status).toBe(201);
    const scimUserId = scimCreate.body.id as string;

    const scimList = await api('/scim/v2/Users', {
      headers: { Authorization: `Bearer ${scimToken}` },
    });
    expect(scimList.status).toBe(200);
    expect(scimList.body.Resources.some((u: any) => u.userName === 'scim.user@acme.test')).toBe(true);

    const scimDelete = await api(`/scim/v2/Users/${scimUserId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${scimToken}` },
    });
    expect(scimDelete.status).toBe(204);

    // 13. Phase 3: Enterprise Outbound Integrations CRUD
    const intCreate = await api('/api/org/integrations', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        type: 'slack',
        name: '#it-support',
        endpointUrl: 'https://hooks.slack.com/services/T000/B000/XXX',
      }),
    });
    expect(intCreate.status).toBe(201);
    const intList = await api('/api/org/integrations', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(intList.body.length).toBe(1);
    await api(`/api/org/integrations/${intCreate.body.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });

    // 14. Autonomous Tier-1 AI Resolution vs. Human Escalation
    const autoFixTicket = await api('/api/tickets', {
      method: 'POST',
      headers: { Authorization: `Bearer ${empToken}` },
      body: JSON.stringify({
        title: 'WireGuard VPN tunnel drops on Windows 11',
        description: 'My corporate WireGuard VPN tunnel drops on Windows 11 after sleeping.',
      }),
    });
    expect(autoFixTicket.status).toBe(201);

    const resolveAttempt = await api(`/api/tickets/${autoFixTicket.body.id}/auto-resolve`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${empToken}` },
    });
    expect(resolveAttempt.status).toBe(200);
    expect(resolveAttempt.body.outcome.resolved).toBe(true);
    expect(resolveAttempt.body.outcome.escalatedToHuman).toBe(false);
    expect(resolveAttempt.body.ticket.status).toBe('AI Resolved');

    const hardwareTicket = await api('/api/tickets', {
      method: 'POST',
      headers: { Authorization: `Bearer ${empToken}` },
      body: JSON.stringify({
        title: 'Cracked laptop screen',
        description: 'Dropped laptop and have a cracked screen that needs physical replacement.',
      }),
    });
    const escalateAttempt = await api(`/api/tickets/${hardwareTicket.body.id}/auto-resolve`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${empToken}` },
    });
    expect(escalateAttempt.status).toBe(200);
    expect(escalateAttempt.body.outcome.resolved).toBe(false);
    expect(escalateAttempt.body.outcome.escalatedToHuman).toBe(true);
    expect(escalateAttempt.body.ticket.status).toBe('Needs Attention');
    expect(escalateAttempt.body.assignedTechnician).toBe('Alice Admin');

    // 15. Two-Way Skype / Teams Bot & Slack Bot (fix-first, escalate on follow-up)
    const skypeTurn1 = await api('/api/bots/microsoft/messages', {
      method: 'POST',
      headers: { 'X-FixDesk-Webhook-Secret': webhookSecret },
      body: JSON.stringify({
        type: 'message',
        channelId: 'skype',
        conversation: { id: 'skype-thread-99' },
        from: { name: 'Sam Sales' },
        text: 'Corporate WireGuard VPN tunnel drops on Windows 11',
      }),
    });
    expect(skypeTurn1.status).toBe(200);
    expect(skypeTurn1.body.escalatedToHuman).toBe(false);
    expect(skypeTurn1.body.text).toContain('AI Resolved');

    const skypeTurn2 = await api('/api/bots/microsoft/messages', {
      method: 'POST',
      headers: { 'X-FixDesk-Webhook-Secret': webhookSecret },
      body: JSON.stringify({
        type: 'message',
        channelId: 'skype',
        conversation: { id: 'skype-thread-99' },
        from: { name: 'Sam Sales' },
        text: 'That did not work, still not working please escalate to human',
      }),
    });
    expect(skypeTurn2.status).toBe(200);
    expect(skypeTurn2.body.ticketId).toBe(skypeTurn1.body.ticketId);
    expect(skypeTurn2.body.escalatedToHuman).toBe(true);
    expect(skypeTurn2.body.assignedTechnician).toBe('Alice Admin');

    const slackChallenge = await api('/api/bots/slack/events', {
      method: 'POST',
      body: JSON.stringify({ type: 'url_verification', challenge: 'slack-ok-123' }),
    });
    expect(slackChallenge.status).toBe(200);
    expect(slackChallenge.body.challenge).toBe('slack-ok-123');

    // 16. Device Grouping & Fleet Batch Playbook (Action1 / MeshCentral style)
    const groupRes = await api(`/api/devices/${deviceId}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ deviceGroup: 'Finance', tags: ['win11', 'hq'] }),
    });
    expect(groupRes.status).toBe(200);
    expect(groupRes.body.deviceGroup).toBe('Finance');

    const batchRes = await api('/api/devices/batch-playbook', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ playbookId: 'pb-patch-audit', deviceGroup: 'Finance' }),
    });
    expect(batchRes.status).toBe(201);
    expect(batchRes.body.targetCount).toBe(1);
    expect(batchRes.body.queuedCount).toBe(1);
  });
});

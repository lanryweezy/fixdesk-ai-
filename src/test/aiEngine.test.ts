// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { createFixDeskServer } from '../../server/src/app';
import { runAiCapabilityBenchmark } from '../../server/src/autonomousResolver';
import { aiChat, aiDiagnoseIssue, aiTicketAssist } from '../../server/src/ai';

describe('Multi-Provider AI Gateway & Built-in FixDesk AI Capability', () => {
  it('achieves 100% accuracy across all 12 IT scenarios using Built-in FixDesk AI alone (zero external API keys)', async () => {
    const srv = createFixDeskServer({ dbPath: ':memory:' });
    try {
      const server = await new Promise<any>((resolve) => {
        const s = srv.httpServer.listen(0, '127.0.0.1', () => resolve(s));
      });
      const port = server.address().port;
      const base = `http://127.0.0.1:${port}`;

      // Register fresh org with NO external API key
      const regRes = await fetch(`${base}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organizationName: 'Benchmark Corp',
          name: 'Admin User',
          email: 'bench@example.com',
          password: 'Password123!',
        }),
      });
      expect(regRes.status).toBe(201);
      const reg = await regRes.json();
      expect(reg.organization.aiProvider).toBe('builtin');

      // 1. Run 12-scenario capability benchmark via live HTTP endpoint
      const benchRes = await fetch(`${base}/api/ai/benchmark`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${reg.token}` },
      });
      expect(benchRes.status).toBe(200);
      const report = await benchRes.json();

      expect(report.provider).toBe('builtin');
      expect(report.totalCases).toBe(12);
      expect(report.passedCases).toBe(12);
      expect(report.scorePercent).toBe(100);
      expect(report.autoResolveAccuracy).toBe(100);
      expect(report.safeEscalationAccuracy).toBe(100);
      expect(report.piiRedactionPassed).toBe(true);

      // 2. Verify live provider test endpoint on built-in engine
      const testRes = await fetch(`${base}/api/ai/test`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${reg.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ aiProvider: 'builtin' }),
      });
      const testData = await testRes.json();
      expect(testData.ok).toBe(true);
      expect(testData.provider).toBe('builtin');

      // 3. Switch provider to OpenAI, Anthropic, and Ollama via PATCH /api/org
      const switchRes = await fetch(`${base}/api/org`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${reg.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          aiProvider: 'openai',
          aiModel: 'gpt-4o-mini',
          aiApiKey: 'sk-test-placeholder-key',
        }),
      });
      expect(switchRes.status).toBe(200);
      const updatedOrg = await switchRes.json();
      expect(updatedOrg.aiProvider).toBe('openai');
      expect(updatedOrg.aiModel).toBe('gpt-4o-mini');
      expect(updatedOrg.hasAiApiKey).toBe(true);

      // 4. Verify built-in chat, diagnosis, and ticket assist return real actionable fixes offline
      const chatReply = await aiChat(null, 'My Outlook email is stuck updating inbox after password change');
      expect(chatReply).toContain('RB-MAIL-03');

      const diag = await aiDiagnoseIssue(null, 'My WireGuard VPN disconnects every 5 minutes');
      expect(diag.type).toBe('analysis');
      expect(diag.data?.resolution).toContain('RB-VPN-01');

      const draft = await aiTicketAssist(null, 'draft', {
        id: 'TICK-1',
        title: 'Teams mic not working',
        description: 'No one hears my microphone in Teams calls',
        reportedBy: 'Ada',
      });
      expect(draft).toContain('Ada');
      expect(draft).toContain('1.');

      // 5. Direct DB benchmark sanity check
      const direct = await runAiCapabilityBenchmark(srv.db, reg.organization.id, null);
      expect(direct.scorePercent).toBe(100);
    } finally {
      await srv.close();
    }
  });
});

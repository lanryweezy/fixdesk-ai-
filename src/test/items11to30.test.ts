// @vitest-environment node
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createFixDeskServer } from '../../server/src/app';
import { generateTotpCode } from '../../server/src/securityControls';

describe('Items 11-30: AI Workflows, Service Desk, MSP, Checkout, SOC 2 & Demo Sandbox', () => {
  it('verifies UIA grounding, recipes, goal decomposition, ROI, SOP RAG, multi-lang email, SLAs, assets, lifecycle, approvals, MSP, checkout, 2FA, audit chain & demo sandbox', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fixdesk-all30-'));
    const dbPath = path.join(tmpDir, 'all30.sqlite');
    const srv = createFixDeskServer({ dbPath });
    const port = await srv.listen(0);
    const base = `http://127.0.0.1:${port}`;

    try {
      // Item #30: 1-Click Guided Demo Sandbox (no signup required)
      const demo = (await (
        await fetch(`${base}/api/auth/demo-sandbox`, { method: 'POST' })
      ).json()) as any;
      expect(demo.token).toBeTruthy();
      expect(demo.organization.name).toContain('Acme Demo Corp');

      const headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${demo.token}`,
      };

      // Item #11: OS UI Automation (UIA) exact bounding-box click grounding
      const uiaStep = (await (
        await fetch(`${base}/api/ai/computer-use-step`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            goal: 'Click Disconnect VPN button',
            platform: 'win32',
            uiTree: [
              { name: 'Minimize', controlType: 'Button', x: 0.9, y: 0.01, width: 0.03, height: 0.03 },
              { name: 'Disconnect VPN', controlType: 'Button', x: 0.4, y: 0.5, width: 0.12, height: 0.06 },
            ],
          }),
        })
      ).json()) as any;
      expect(uiaStep.providerUsed).toBe('os-uia-tree');
      expect(uiaStep.action).toBe('click');
      expect(uiaStep.x).toBeCloseTo(0.46, 2);
      expect(uiaStep.y).toBeCloseTo(0.53, 2);
      expect(uiaStep.confidence).toBeGreaterThanOrEqual(0.95);

      // Item #12 & #13: Computer-Use Recipe + Autonomous Sub-Task Goal Decomposition
      const recipe = (await (
        await fetch(`${base}/api/computer-use/recipes`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            name: 'Outlook Work Offline Fix',
            goalPattern: 'outlook work offline',
            steps: [{ type: 'click', label: 'Work Offline', x: 0.72, y: 0.14 }],
          }),
        })
      ).json()) as any;
      expect(recipe.id).toMatch(/^RCP-/);

      const decomp = (await (
        await fetch(`${base}/api/ai/computer-use-decompose`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ goal: 'Reconfigure Outlook profile and test mail flow', platform: 'win32' }),
        })
      ).json()) as any;
      expect(decomp.subTasks.length).toBeGreaterThanOrEqual(4);

      // Item #16: Executive ROI Metrics on Demo Sandbox (has 2 AI Resolved tickets)
      const roi = (await (
        await fetch(`${base}/api/org/roi-metrics`, { headers })
      ).json()) as any;
      expect(roi.aiResolvedTickets).toBeGreaterThanOrEqual(2);
      expect(roi.hoursSaved).toBeGreaterThan(0);
      expect(roi.costSavedUsd).toBeGreaterThan(0);

      // Item #18: SOP Document Ingestion into Semantic RAG KB
      const sop = (await (
        await fetch(`${base}/api/solutions/ingest-document`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            title: 'Corporate WiFi Onboarding SOP',
            content:
              '# Corporate WiFi Setup\nConnect to SSID Acme-Corp-5G using EAP-TLS certificate installed via Intune.\n\n# Troubleshooting Guest Portal\nIf captive portal fails to load, open http://neverssl.com in Chrome and flush DNS.',
          }),
        })
      ).json()) as any;
      expect(sop.chunksCreated).toBeGreaterThanOrEqual(2);

      // Item #17 & #20: Multi-Language Email-to-Ticket Ingestion (Nigerian Pidgin)
      const emailIn = (await (
        await fetch(`${base}/api/inbound/email`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-FixDesk-Webhook-Secret': demo.organization.webhookSecret,
          },
          body: JSON.stringify({
            fromEmail: 'chidi@acme.ng',
            fromName: 'Chidi',
            subject: 'Abeg my VPN no dey work',
            body: 'How far IT, my corporate VPN no gree connect since morning.',
          }),
        })
      ).json()) as any;
      expect(emailIn.ticketId).toMatch(/^TICK-/);
      expect(emailIn.language.code).toBe('pcm');

      // Item #21: Custom SLA Policies
      const sla = (await (
        await fetch(`${base}/api/org/sla-policies`, {
          method: 'PUT',
          headers,
          body: JSON.stringify({ highMinutes: 30, breachWarningMinutes: 15 }),
        })
      ).json()) as any;
      expect(sla.highMinutes).toBe(30);

      // Item #22: IT Asset Management & Unused Seat Waste Tracking
      await fetch(`${base}/api/assets`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          assetType: 'software',
          name: 'Figma Enterprise',
          seatsTotal: 20,
          seatsUsed: 12,
          monthlyCostUsd: 900,
        }),
      });
      const assets = (await (await fetch(`${base}/api/assets`, { headers })).json()) as any;
      expect(assets.summary.unusedSoftwareSeats).toBe(8);
      expect(assets.summary.estimatedMonthlyWasteUsd).toBe(360);

      // Item #23: Employee Offboarding 1-Click Lifecycle Workflow
      const offboard = (await (
        await fetch(`${base}/api/workflows/lifecycle`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            type: 'offboarding',
            employeeName: 'Former Staff',
            employeeEmail: 'former@acme.test',
          }),
        })
      ).json()) as any;
      expect(offboard.ticketId).toMatch(/^TICK-/);
      expect(offboard.identityResults.length).toBe(2);

      // Item #24: Custom Ticket Form & Manager Approval Workflow
      const form = (await (
        await fetch(`${base}/api/forms`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            name: 'Request Adobe License',
            requiresApproval: true,
            approverEmail: 'manager@acme.test',
          }),
        })
      ).json()) as any;
      const submitted = (await (
        await fetch(`${base}/api/forms/${form.id}/submit`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ answers: { Justification: 'Marketing launch assets' } }),
        })
      ).json()) as any;
      expect(submitted.approvalId).toMatch(/^APR-/);
      const decided = (await (
        await fetch(`${base}/api/approvals/${submitted.approvalId}/decide`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ approved: true, note: 'Approved by VP' }),
        })
      ).json()) as any;
      expect(decided.status).toBe('approved');

      // Item #26: Multi-Tenant MSP Parent Console + 1-Click Client Switch
      const mspClient = (await (
        await fetch(`${base}/api/msp/clients`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ clientName: 'Zenith Bank Branch', monthlyRetainerUsd: 1200 }),
        })
      ).json()) as any;
      const mspList = (await (await fetch(`${base}/api/msp/clients`, { headers })).json()) as any;
      expect(mspList.rollup.totalClientOrgs).toBe(1);
      expect(mspList.rollup.totalMonthlyRetainerUsd).toBe(1200);
      const switched = (await (
        await fetch(`${base}/api/msp/switch/${mspClient.id}`, { method: 'POST', headers })
      ).json()) as any;
      expect(switched.organization.name).toBe('Zenith Bank Branch');

      // Item #27 & #28: Self-Serve Checkout & DB Adapter Status
      const checkout = (await (
        await fetch(`${base}/api/billing/checkout`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider: 'paystack', planId: 'smb_perpetual', email: 'ceo@buyer.ng' }),
        })
      ).json()) as any;
      expect(checkout.ok).toBe(true);
      expect(checkout.checkoutUrl).toContain('paystack');

      const dbStatus = (await (
        await fetch(`${base}/api/admin/db-status`, { headers })
      ).json()) as any;
      expect(dbStatus.activeEngine).toBe('sqlite-wal');

      // Item #29: SOC 2 Controls — RFC 6238 TOTP 2FA, Audit Hash Chain Verify & Session Revocation
      const totpSetup = (await (
        await fetch(`${base}/api/auth/2fa/setup`, { method: 'POST', headers })
      ).json()) as any;
      expect(totpSetup.secret).toBeTruthy();
      expect(totpSetup.otpauthUri).toContain('otpauth://totp/');

      const validCode = generateTotpCode(totpSetup.secret);
      const totpVerify = (await (
        await fetch(`${base}/api/auth/2fa/verify`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ code: validCode }),
        })
      ).json()) as any;
      expect(totpVerify.totpEnabled).toBe(true);

      const chain = (await (
        await fetch(`${base}/api/audit-logs/verify-chain`, { headers })
      ).json()) as any;
      expect(chain.valid).toBe(true);
      expect(chain.checkedCount).toBeGreaterThan(0);

      // Register fresh user to test instant session revocation (token_version increment)
      const reg2 = (await (
        await fetch(`${base}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            organizationName: 'Revoke Test Org',
            name: 'Revoke Admin',
            email: 'revoke@test.io',
            password: 'Password123!',
          }),
        })
      ).json()) as any;
      const login2 = (await (
        await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'revoke@test.io', password: 'Password123!' }),
        })
      ).json()) as any;
      const revokeRes = await fetch(`${base}/api/auth/revoke-sessions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${login2.token}` },
      });
      expect(revokeRes.status).toBe(200);
      const afterRevoke = await fetch(`${base}/api/tickets`, {
        headers: { Authorization: `Bearer ${login2.token}` },
      });
      expect(afterRevoke.status).toBe(401);
    } finally {
      await srv.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

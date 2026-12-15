// @vitest-environment node
import { describe, expect, it } from 'vitest';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createFixDeskServer } from '../../server/src/app';
import { decryptBackupBuffer } from '../../server/src/backups';
import { getRecentMailOutbox } from '../../server/src/mailer';
import { verifySignedLicenseKey } from '../../server/src/licensing';

describe('Production Readiness: Slack/Teams Signing, Billing Webhooks, Encrypted Backups & Password Reset', () => {
  it('verifies Slack HMAC-SHA256, Paystack/Stripe/LemonSqueezy webhooks, encrypted SQLite backups, and password reset end-to-end', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fixdesk-prod-'));
    const dbPath = path.join(tmpDir, 'prod.sqlite');
    const backupDir = path.join(tmpDir, 'backups');

    const prevEnv = {
      SLACK_SIGNING_SECRET: process.env.SLACK_SIGNING_SECRET,
      PAYSTACK_SECRET_KEY: process.env.PAYSTACK_SECRET_KEY,
      STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
      LEMONSQUEEZY_WEBHOOK_SECRET: process.env.LEMONSQUEEZY_WEBHOOK_SECRET,
      FIXDESK_BACKUP_DIR: process.env.FIXDESK_BACKUP_DIR,
      RESEND_API_KEY: process.env.RESEND_API_KEY,
    };

    process.env.SLACK_SIGNING_SECRET = 'test_slack_signing_secret_123';
    process.env.PAYSTACK_SECRET_KEY = 'sk_test_paystack_secret_456';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_stripe_secret_789';
    process.env.LEMONSQUEEZY_WEBHOOK_SECRET = 'ls_test_webhook_secret_321';
    process.env.FIXDESK_BACKUP_DIR = backupDir;
    delete process.env.RESEND_API_KEY;

    const srv = createFixDeskServer({ dbPath });
    const port = await srv.listen(0);
    const base = `http://127.0.0.1:${port}`;

    try {
      // Register org
      const reg = (await (
        await fetch(`${base}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            organizationName: 'Lagos Logistics Ltd',
            name: 'Sulaiman Admin',
            email: 'admin@lagoslogistics.ng',
            password: 'OldPassword123!',
          }),
        })
      ).json()) as any;
      const adminToken = reg.token;
      const orgId = reg.organization.id;
      const webhookSecret = reg.organization.webhookSecret;

      // 1. Slack HMAC-SHA256 Verification
      const ts = Math.floor(Date.now() / 1000);
      const slackBody = JSON.stringify({
        type: 'event_callback',
        event: {
          type: 'message',
          channel: 'D999',
          thread_ts: '1700000000.1234',
          user_name: 'Tunde Staff',
          text: 'My VPN keeps dropping on WiFi',
        },
      });
      const validSlackSig = `v0=${crypto
        .createHmac('sha256', process.env.SLACK_SIGNING_SECRET!)
        .update(`v0:${ts}:${slackBody}`)
        .digest('hex')}`;

      const badSlackRes = await fetch(`${base}/api/bots/slack/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-FixDesk-Webhook-Secret': webhookSecret,
          'X-Slack-Request-Timestamp': String(ts),
          'X-Slack-Signature': 'v0=badsignature',
        },
        body: slackBody,
      });
      expect(badSlackRes.status).toBe(401);

      const goodSlack = (await (
        await fetch(`${base}/api/bots/slack/events`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-FixDesk-Webhook-Secret': webhookSecret,
            'X-Slack-Request-Timestamp': String(ts),
            'X-Slack-Signature': validSlackSig,
          },
          body: slackBody,
        })
      ).json()) as any;
      expect(goodSlack.ok).toBe(true);
      expect(goodSlack.threadTs).toBe('1700000000.1234');
      expect(goodSlack.ticketId).toBeTruthy();

      // 2. Paystack HMAC-SHA512 Billing Webhook (mints FXLIC-... key + auto-activates org + idempotent!)
      const psPayload = JSON.stringify({
        event: 'charge.success',
        data: {
          reference: 'PS-REF-1001',
          amount: 149900,
          currency: 'NGN',
          customer: { email: 'admin@lagoslogistics.ng', first_name: 'Sulaiman', last_name: 'Admin' },
          metadata: { planId: 'smb_perpetual', organizationId: orgId },
        },
      });
      const psSig = crypto
        .createHmac('sha512', process.env.PAYSTACK_SECRET_KEY!)
        .update(psPayload)
        .digest('hex');

      const psBadRes = await fetch(`${base}/api/billing/webhooks/paystack`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-paystack-signature': 'deadbeef' },
        body: psPayload,
      });
      expect(psBadRes.status).toBe(401);

      const psOk = (await (
        await fetch(`${base}/api/billing/webhooks/paystack`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-paystack-signature': psSig },
          body: psPayload,
        })
      ).json()) as any;
      expect(psOk.ok).toBe(true);
      expect(psOk.duplicate).toBe(false);
      expect(psOk.autoActivated).toBe(true);
      expect(verifySignedLicenseKey(psOk.licenseKey).valid).toBe(true);

      // Replay same webhook -> idempotent, returns exact same license key
      const psReplay = (await (
        await fetch(`${base}/api/billing/webhooks/paystack`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-paystack-signature': psSig },
          body: psPayload,
        })
      ).json()) as any;
      expect(psReplay.duplicate).toBe(true);
      expect(psReplay.licenseKey).toBe(psOk.licenseKey);

      // Verify organization license is now active smb_perpetual!
      const licStatus = (await (
        await fetch(`${base}/api/org/license`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        })
      ).json()) as any;
      expect(licStatus.status.planId).toBe('smb_perpetual');

      // 3. Stripe HMAC-SHA256 Webhook
      const stripePayload = JSON.stringify({
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_test_9001',
            amount_total: 499900,
            currency: 'usd',
            customer_details: { email: 'buyer@stripe-corp.com', name: 'Stripe Buyer' },
            metadata: { planId: 'company_perpetual' },
          },
        },
      });
      const stripeTs = Math.floor(Date.now() / 1000);
      const stripeV1 = crypto
        .createHmac('sha256', process.env.STRIPE_WEBHOOK_SECRET!)
        .update(`${stripeTs}.${stripePayload}`)
        .digest('hex');
      const stripeOk = (await (
        await fetch(`${base}/api/billing/webhooks/stripe`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'stripe-signature': `t=${stripeTs},v1=${stripeV1}`,
          },
          body: stripePayload,
        })
      ).json()) as any;
      expect(stripeOk.ok).toBe(true);
      expect(stripeOk.planId).toBe('company_perpetual');
      expect(verifySignedLicenseKey(stripeOk.licenseKey).valid).toBe(true);

      // 4. LemonSqueezy HMAC-SHA256 Webhook
      const lsPayload = JSON.stringify({
        meta: { event_name: 'order_created', custom_data: { planId: 'site_perpetual' } },
        data: {
          id: 'ls_ord_77',
          attributes: {
            user_email: 'cto@airgap.io',
            user_name: 'AirGap CTO',
            total: 1499900,
            currency: 'USD',
          },
        },
      });
      const lsSig = crypto
        .createHmac('sha256', process.env.LEMONSQUEEZY_WEBHOOK_SECRET!)
        .update(lsPayload)
        .digest('hex');
      const lsOk = (await (
        await fetch(`${base}/api/billing/webhooks/lemonsqueezy`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-signature': lsSig },
          body: lsPayload,
        })
      ).json()) as any;
      expect(lsOk.ok).toBe(true);
      expect(lsOk.planId).toBe('site_perpetual');
      expect(verifySignedLicenseKey(lsOk.licenseKey).valid).toBe(true);

      // 5. Encrypted AES-256-GCM SQLite Backup + Round-Trip Decryption Check
      const backupRes = (await (
        await fetch(`${base}/api/admin/backups/create`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}` },
        })
      ).json()) as any;
      expect(backupRes.encrypted).toBe(true);
      expect(backupRes.filename).toMatch(/\.fxbackup$/);
      const encryptedFile = fs.readFileSync(path.join(backupDir, backupRes.filename));
      const decryptedSqlite = decryptBackupBuffer(encryptedFile);
      expect(decryptedSqlite.subarray(0, 15).toString('ascii')).toBe('SQLite format 3');

      // 6. Password Reset Flow (single-use token + login verification)
      const forgotRes = await fetch(`${base}/api/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@lagoslogistics.ng' }),
      });
      expect(forgotRes.status).toBe(200);

      const resetMail = getRecentMailOutbox().find(
        (m) => m.to === 'admin@lagoslogistics.ng' && m.subject.includes('Reset')
      );
      expect(resetMail).toBeTruthy();
      const tokenMatch = resetMail!.text.match(/Reset Code:\s*(\S+)/);
      expect(tokenMatch?.[1]).toBeTruthy();
      const resetCode = tokenMatch![1];

      const resetOkRes = await fetch(`${base}/api/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: resetCode, newPassword: 'BrandNewPassword456!' }),
      });
      expect(resetOkRes.status).toBe(200);

      // Reusing same token MUST fail
      const reuseRes = await fetch(`${base}/api/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: resetCode, newPassword: 'AnotherPassword789!' }),
      });
      expect(reuseRes.status).toBe(400);

      // Login with new password succeeds
      const loginRes = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@lagoslogistics.ng', password: 'BrandNewPassword456!' }),
      });
      expect(loginRes.status).toBe(200);
    } finally {
      Object.entries(prevEnv).forEach(([k, v]) => {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      });
      await srv.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

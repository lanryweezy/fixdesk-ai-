#!/usr/bin/env node
/**
 * FixDesk AI Live Slack & Microsoft Teams Bot Diagnostic Script
 *
 * Tests against a running FixDesk server (local or HTTPS production):
 *   1. Slack Events API URL verification challenge
 *   2. Slack Events API HMAC-SHA256 signature validation (valid + tampered rejection)
 *   3. Slack threaded conversation Turn 1 (AI Resolved) -> Turn 2 (Human Escalation)
 *   4. Microsoft Teams Bot Framework activity parsing + threaded replyToId
 *
 * Usage:
 *   node scripts/verify-bots-live.mjs --url http://localhost:4000 --secret <webhookSecret> [--slack-signing-secret <secret>]
 *   Or omit --secret to auto-register a temporary test org against the target server.
 */

import crypto from 'node:crypto';

const args = process.argv.slice(2);
function getArg(name, fallback = '') {
  const idx = args.indexOf(name);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : fallback;
}

const baseUrl = getArg('--url', process.env.FIXDESK_SERVER_URL || 'http://127.0.0.1:4000').replace(/\/$/, '');
let webhookSecret = getArg('--secret', process.env.FIXDESK_WEBHOOK_SECRET || '');
const slackSigningSecret = getArg('--slack-signing-secret', process.env.SLACK_SIGNING_SECRET || '');

function assert(cond, msg) {
  if (!cond) {
    console.error(`[FAIL] ${msg}`);
    process.exit(1);
  }
  console.log(`[PASS] ${msg}`);
}

function signSlack(bodyStr, secret, tsSec) {
  const base = `v0:${tsSec}:${bodyStr}`;
  const hex = crypto.createHmac('sha256', secret).update(base).digest('hex');
  return `v0=${hex}`;
}

async function main() {
  console.log(`[BotVerify] Target server: ${baseUrl}`);

  const health = await fetch(`${baseUrl}/api/health`).then((r) => r.json());
  assert(health.status === 'ok', `Health check OK (version=${health.version})`);

  if (!webhookSecret) {
    const uniq = crypto.randomBytes(4).toString('hex');
    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        organizationName: `BotVerify-${uniq}`,
        name: 'Bot Verify Admin',
        email: `botverify-${uniq}@example.com`,
        password: 'Password123!',
      }),
    }).then((r) => r.json());
    assert(Boolean(reg.token), 'Auto-registered test organization for diagnostics');
    webhookSecret = reg.organization?.webhookSecret || '';
    assert(Boolean(webhookSecret), `Fetched org webhookSecret (${webhookSecret.slice(0, 12)}...)`);
  }

  // 1. Slack URL verification challenge
  const challengePayload = JSON.stringify({
    type: 'url_verification',
    challenge: 'fixdesk_live_challenge_token',
  });
  const challengeRes = await fetch(`${baseUrl}/api/bots/slack/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: challengePayload,
  }).then((r) => r.json());
  assert(
    challengeRes.challenge === 'fixdesk_live_challenge_token',
    'Slack Events API url_verification handshake succeeded'
  );

  // 2. Slack threaded message Turn 1 (with optional HMAC signing secret check)
  const slackThreadTs = `${Math.floor(Date.now() / 1000)}.000100`;
  const slackTurn1Body = JSON.stringify({
    type: 'event_callback',
    event: {
      type: 'message',
      channel: 'D_FIXDESK_TEST',
      thread_ts: slackThreadTs,
      ts: slackThreadTs,
      user: 'U_ALICE',
      user_name: 'Alice Employee',
      text: '<@U_BOT> My corporate VPN keeps disconnecting every 5 minutes',
    },
  });
  const ts = Math.floor(Date.now() / 1000);
  const slackHeaders = {
    'Content-Type': 'application/json',
    'X-FixDesk-Webhook-Secret': webhookSecret,
  };
  if (slackSigningSecret) {
    slackHeaders['X-Slack-Request-Timestamp'] = String(ts);
    slackHeaders['X-Slack-Signature'] = signSlack(slackTurn1Body, slackSigningSecret, ts);
  }

  const slackTurn1Res = await fetch(`${baseUrl}/api/bots/slack/events`, {
    method: 'POST',
    headers: slackHeaders,
    body: slackTurn1Body,
  });
  const slackTurn1 = await slackTurn1Res.json();
  assert(
    slackTurn1Res.status === 200 && Boolean(slackTurn1.ticketId) && slackTurn1.threadTs === slackThreadTs,
    `Slack Turn 1 threaded reply OK (ticket=${slackTurn1.ticketId}, thread_ts=${slackTurn1.threadTs})`
  );

  // 2b. Verify tampered Slack HMAC signature is rejected when SLACK_SIGNING_SECRET is configured
  if (slackSigningSecret) {
    const badRes = await fetch(`${baseUrl}/api/bots/slack/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-FixDesk-Webhook-Secret': webhookSecret,
        'X-Slack-Request-Timestamp': String(ts),
        'X-Slack-Signature': 'v0=0000000000000000000000000000000000000000000000000000000000000000',
      },
      body: slackTurn1Body,
    });
    assert(badRes.status === 401, 'Slack tampered HMAC-SHA256 signature rejected with HTTP 401');
  }

  // 3. Slack Turn 2 follow-up -> Human Escalation
  const slackTurn2Body = JSON.stringify({
    type: 'event_callback',
    event: {
      type: 'message',
      channel: 'D_FIXDESK_TEST',
      thread_ts: slackThreadTs,
      user: 'U_ALICE',
      user_name: 'Alice Employee',
      text: 'I tried those steps and it is still broken, please connect me to a human IT engineer',
    },
  });
  const turn2Headers = {
    'Content-Type': 'application/json',
    'X-FixDesk-Webhook-Secret': webhookSecret,
  };
  if (slackSigningSecret) {
    turn2Headers['X-Slack-Request-Timestamp'] = String(ts);
    turn2Headers['X-Slack-Signature'] = signSlack(slackTurn2Body, slackSigningSecret, ts);
  }
  const slackTurn2 = await fetch(`${baseUrl}/api/bots/slack/events`, {
    method: 'POST',
    headers: turn2Headers,
    body: slackTurn2Body,
  }).then((r) => r.json());
  assert(
    slackTurn2.escalatedToHuman === true && slackTurn2.ticketId === slackTurn1.ticketId,
    `Slack Turn 2 escalated same ticket (${slackTurn2.ticketId}) to ${slackTurn2.assignedTechnician || 'Human IT'}`
  );

  // 4. Microsoft Teams Bot Framework activity with replyToId threading
  const teamsConvId = `19:teams-conv-${Date.now()}@thread.v2`;
  const teamsRes = await fetch(`${baseUrl}/api/bots/microsoft/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-FixDesk-Webhook-Secret': webhookSecret,
    },
    body: JSON.stringify({
      type: 'message',
      id: 'teams-msg-1001',
      channelId: 'msteams',
      serviceUrl: 'https://smba.trafficmanager.net/amer/',
      conversation: { id: teamsConvId },
      from: { id: '29:user-1', name: 'Bob Teams', email: 'bob@company.com' },
      recipient: { id: '28:fixdesk-bot', name: 'FixDesk AI' },
      text: '<at>FixDesk AI</at> Outlook is stuck on Trying to connect',
    }),
  });
  const teams = await teamsRes.json();
  assert(
    teamsRes.status === 200 &&
      teams.type === 'message' &&
      teams.replyToId === 'teams-msg-1001' &&
      Boolean(teams.ticketId),
    `Microsoft Teams Bot Framework threaded reply OK (ticket=${teams.ticketId}, replyToId=${teams.replyToId})`
  );

  console.log('\nALL LIVE SLACK & MICROSOFT TEAMS DIAGNOSTICS PASSED.');
}

main().catch((err) => {
  console.error('[BotVerify] Fatal error:', err);
  process.exit(1);
});

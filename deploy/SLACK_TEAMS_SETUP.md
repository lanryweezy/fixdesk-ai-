# Live Slack & Microsoft Teams Tenant Verification Guide

Employees never configure Slack or Teams integrations themselves. An IT Admin installs the FixDesk AI bot once for the company workspace so employees simply message `FixDesk AI` like a normal teammate.

## Prerequisites
1. Your FixDesk server must be reachable over **HTTPS** (deploy with `docker compose --profile https up -d` using `deploy/Caddyfile`).
2. Copy your organization's **Webhook Secret** from **Admin Settings -> Team & Deployment** (or `GET /api/org`).

---

## Part A: Live Slack Workspace Setup & Verification (5 Minutes)
1. Open [api.slack.com/apps](https://api.slack.com/apps) -> **Create New App** -> **From an app manifest**.
2. In FixDesk **Admin Settings -> Team & Deployment**, click **Copy Slack App Manifest JSON**, paste it into Slack, and confirm `request_url` is:
   ```text
   https://YOUR_DOMAIN/api/bots/slack/events?secret=YOUR_ORG_WEBHOOK_SECRET
   ```
3. In Slack App Settings -> **Basic Information**, copy the **Signing Secret** and set it in your `.env`:
   ```env
   SLACK_SIGNING_SECRET=your_slack_signing_secret
   ```
   FixDesk automatically enforces `X-Slack-Signature` (HMAC-SHA256) and 5-minute timestamp replay protection whenever `SLACK_SIGNING_SECRET` is configured.
4. Click **Install to Workspace** so `FixDesk AI` appears in every employee's Slack sidebar.
5. Run the automated live diagnostic against your HTTPS domain:
   ```bash
   node scripts/verify-bots-live.mjs \
     --url https://YOUR_DOMAIN \
     --secret YOUR_ORG_WEBHOOK_SECRET \
     --slack-signing-secret YOUR_SLACK_SIGNING_SECRET
   ```
6. Final live check in Slack: DM `@FixDesk AI` with `"My VPN keeps disconnecting"`, verify FixDesk replies with a Ticket ID and steps, then reply `"Still broken, need human IT"` and verify the ticket escalates to your least-loaded technician.

---

## Part B: Live Microsoft Teams Tenant Setup & Verification (10 Minutes)
1. In Azure Portal (or Microsoft 365 Developer Portal), create an **Azure Bot** resource (Free F0 tier):
   - **Messaging endpoint:**
     ```text
     https://YOUR_DOMAIN/api/bots/microsoft/messages?secret=YOUR_ORG_WEBHOOK_SECRET
     ```
   - Copy the **Microsoft App ID** and optionally set `TEAMS_APP_ID=...` in `.env`.
2. Under **Channels**, enable **Microsoft Teams** (and optionally **Skype**).
3. In Teams Developer Portal -> **Apps**, create an app package referencing your Bot ID (`scopes: ["personal", "team"]`) and upload it to **Microsoft Teams Admin Center -> Manage apps** so it auto-installs for all employees.
4. Verify live threading (`replyToId` + `conversation.id`) using the diagnostic script above.
5. Final live check in Teams: send a DM to `FixDesk AI` in Teams, verify Turn 1 resolution + ticket creation in the FixDesk Admin portal, and verify Turn 2 escalation assigns a human technician.

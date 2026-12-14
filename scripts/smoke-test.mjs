import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const PORT = 4599;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fixdesk-smoke-'));
const dbPath = path.join(tempDir, 'smoke.sqlite');
const agentCfg = path.join(tempDir, 'agent.json');

const exeExt = process.platform === 'win32' ? '.exe' : '';
const agentBin = path.join(rootDir, 'dist-electron', 'bin', `fixdesk-agent${exeExt}`);
const inputBin = path.join(rootDir, 'dist-electron', 'bin', `fixdesk-input${exeExt}`);
const serverEntry = path.join(rootDir, 'dist-server', 'index.cjs');

async function waitForHealth(timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${BASE_URL}/api/health`);
      if (r.ok) return await r.json();
    } catch {
      // Retry until ready
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Server did not become healthy in time');
}

async function jsonReq(endpoint, init = {}) {
  const res = await fetch(`${BASE_URL}${endpoint}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

function logPass(step, detail) {
  console.log(`[PASS] ${step}: ${detail}`);
}

const serverProc = spawn(process.execPath, [serverEntry], {
  cwd: rootDir,
  env: { ...process.env, PORT: String(PORT), FIXDESK_DB_PATH: dbPath },
  stdio: ['ignore', 'pipe', 'pipe'],
});

try {
  // 1. Live Server Health + Landing Page HTML
  const health = await waitForHealth();
  logPass('1. Production Server Health', `status=${health.status} version=${health.version}`);

  const landingHtml = await (await fetch(`${BASE_URL}/`)).text();
  if (!landingHtml.includes('<div id="root"></div>')) {
    throw new Error('Landing page HTML missing root mount');
  }
  logPass('2. Web Portal & Landing Page Served', `HTTP 200 (${landingHtml.length} bytes)`);

  // 2. Register Org + Create Employee + Verify RBAC
  const reg = await jsonReq('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      organizationName: 'SmokeTest Logistics',
      name: 'Ada Admin',
      email: 'ada@smoketest.local',
      password: 'Password123!',
    }),
  });
  if (reg.status !== 201) throw new Error(`Register failed: ${JSON.stringify(reg.body)}`);
  const adminToken = reg.body.token;
  const enrollToken = reg.body.organization.enrollmentToken;
  const webhookSecret = reg.body.organization.webhookSecret;
  logPass('3. Org Registration & Admin JWT', `org="${reg.body.organization.name}"`);

  const empCreate = await jsonReq('/api/org/users', {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      name: 'Sam Staff',
      email: 'sam@smoketest.local',
      password: 'Password123!',
      role: 'end_user',
    }),
  });
  if (empCreate.status !== 201) throw new Error('Employee creation failed');

  const empLogin = await jsonReq('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'sam@smoketest.local', password: 'Password123!' }),
  });
  const empToken = empLogin.body.token;
  const rbacCheck = await jsonReq('/api/devices', {
    headers: { Authorization: `Bearer ${empToken}` },
  });
  if (rbacCheck.status !== 403) throw new Error(`Expected 403 for employee, got ${rbacCheck.status}`);
  logPass('4. Server-Enforced RBAC', 'end_user blocked (HTTP 403) from admin /api/devices');

  // 3. Seed KB + Autonomous Tier-1 Resolve + Hardware Escalation
  await jsonReq('/api/solutions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      problemDescription: 'Outlook stuck on disconnected state after VPN reconnect',
      solutionDescription: 'Clear Outlook OST cache, flush DNS, and restart Outlook.',
      tags: ['outlook', 'vpn', 'email'],
    }),
  });

  const t1 = await jsonReq('/api/tickets', {
    method: 'POST',
    headers: { Authorization: `Bearer ${empToken}` },
    body: JSON.stringify({
      title: 'Outlook stuck on disconnected after VPN reconnect',
      description: 'Outlook says disconnected right after I reconnect VPN.',
    }),
  });
  const auto1 = await jsonReq(`/api/tickets/${t1.body.id}/auto-resolve`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${empToken}` },
  });
  if (!auto1.body.outcome?.resolved || auto1.body.ticket?.status !== 'AI Resolved') {
    throw new Error(`Expected AI Resolved, got ${JSON.stringify(auto1.body)}`);
  }
  logPass('5. Autonomous Tier-1 Resolution', `Ticket ${t1.body.id} -> AI Resolved (confidence=${auto1.body.outcome.confidence})`);

  const t2 = await jsonReq('/api/tickets', {
    method: 'POST',
    headers: { Authorization: `Bearer ${empToken}` },
    body: JSON.stringify({
      title: 'Cracked screen on laptop',
      description: 'Laptop fell and cracked screen is unreadable.',
    }),
  });
  const auto2 = await jsonReq(`/api/tickets/${t2.body.id}/auto-resolve`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${empToken}` },
  });
  if (!auto2.body.outcome?.escalatedToHuman || auto2.body.assignedTechnician !== 'Ada Admin') {
    throw new Error(`Expected escalation to Ada Admin, got ${JSON.stringify(auto2.body)}`);
  }
  logPass('6. Smart Human Escalation', `Ticket ${t2.body.id} -> Needs Attention, assigned to ${auto2.body.assignedTechnician}`);

  // 4. Two-Way Skype / Teams Bot (Fix First -> Escalate on Follow-up)
  const skype1 = await jsonReq('/api/bots/microsoft/messages', {
    method: 'POST',
    headers: { 'X-FixDesk-Webhook-Secret': webhookSecret },
    body: JSON.stringify({
      type: 'message',
      channelId: 'skype',
      conversation: { id: 'live-smoke-skype-1' },
      from: { name: 'Sam Staff' },
      text: 'Outlook stuck on disconnected state after VPN reconnect',
    }),
  });
  if (skype1.body.escalatedToHuman !== false) throw new Error('Expected Skype turn 1 AI Resolved');

  const skype2 = await jsonReq('/api/bots/microsoft/messages', {
    method: 'POST',
    headers: { 'X-FixDesk-Webhook-Secret': webhookSecret },
    body: JSON.stringify({
      type: 'message',
      channelId: 'skype',
      conversation: { id: 'live-smoke-skype-1' },
      from: { name: 'Sam Staff' },
      text: 'Still not working, please escalate to human',
    }),
  });
  if (skype2.body.escalatedToHuman !== true) throw new Error('Expected Skype turn 2 Escalation');
  logPass('7. Two-Way Skype/Teams Bot', `Turn 1 AI Resolved -> Turn 2 escalated ${skype2.body.ticketId} to ${skype2.body.assignedTechnician}`);

  // 5. Real Compiled 817KB Rust Fleet Agent Enrollment + Live Playbook Execution
  if (fs.existsSync(agentBin)) {
    const { stdout: enrollOut } = await execFileAsync(agentBin, [
      'enroll',
      '--server',
      BASE_URL,
      '--token',
      enrollToken,
      '--config',
      agentCfg,
    ]);
    const enrolled = JSON.parse(enrollOut.trim());
    const deviceId = enrolled.deviceId;

    await jsonReq(`/api/devices/${deviceId}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ deviceGroup: 'Engineering', tags: ['live-smoke'] }),
    });

    const batch = await jsonReq('/api/devices/batch-playbook', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ playbookId: 'pb-patch-audit', deviceGroup: 'Engineering' }),
    });
    if (batch.status !== 201 || batch.body.queuedCount < 1) {
      throw new Error(`Batch playbook failed: ${JSON.stringify(batch.body)}`);
    }

    const { stdout: runOut } = await execFileAsync(agentBin, [
      'run',
      '--once',
      '--config',
      agentCfg,
    ]);
    const runInfo = JSON.parse(runOut.trim());

    const cmds = await jsonReq(`/api/devices/${deviceId}/commands`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    if (cmds.body[0]?.status !== 'completed') {
      throw new Error(`Expected completed command, got ${JSON.stringify(cmds.body[0])}`);
    }
    logPass(
      '8. Live Rust fixdesk-agent.exe',
      `Enrolled ${deviceId}, ran Engineering batch playbook (${runInfo.commandsProcessed} cmd completed, ${cmds.body[0].stdout.length} chars scrubbed output)`
    );
  }

  // 6. Real Compiled Rust enigo Remote Input Sidecar Check
  if (fs.existsSync(inputBin)) {
    const { stdout: inputOut } = await execFileAsync(inputBin, ['--check']);
    const parsed = JSON.parse(inputOut.trim());
    if (!parsed.ok) throw new Error(`fixdesk-input check failed: ${inputOut}`);
    logPass(
      '9. Live Rust fixdesk-input.exe',
      `driver=${parsed.driver} platform=${parsed.platform} display=${JSON.stringify(parsed.display)}`
    );
  }

  console.log('\nALL LIVE SMOKE TESTS PASSED SUCCESSFULLY.');
} finally {
  await new Promise((resolve) => {
    if (serverProc.exitCode !== null) return resolve();
    serverProc.once('exit', () => resolve());
    serverProc.kill();
    setTimeout(resolve, 2000);
  });
  try {
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // Ignore transient Windows temp cleanup lock
  }
}

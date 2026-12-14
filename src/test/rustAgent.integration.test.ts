// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createFixDeskServer, type FixDeskServerInstance } from '../../server/src/app';

const execFileAsync = promisify(execFile);

function findRustAgentBinary(): string | null {
  const exeName = process.platform === 'win32' ? 'fixdesk-agent.exe' : 'fixdesk-agent';
  const candidates = [
    path.resolve(process.cwd(), 'sidecars/fixdesk-agent/target/release', exeName),
    path.resolve(process.cwd(), 'dist-electron/bin', exeName),
    path.resolve(process.cwd(), 'sidecars/fixdesk-agent/target/debug', exeName),
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

describe('Native Rust fixdesk-agent End-to-End Integration', () => {
  let server: FixDeskServerInstance;
  let baseUrl: string;
  let tempDir: string;

  beforeAll(async () => {
    server = createFixDeskServer({ dbPath: ':memory:' });
    const port = await server.listen(0);
    baseUrl = `http://127.0.0.1:${port}`;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fixdesk-rust-agent-'));
  });

  afterAll(async () => {
    await server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('enrolls via compiled Rust binary, sends live heartbeat, executes queued diagnostic command, and posts result', async () => {
    const agentBin = findRustAgentBinary();
    if (!agentBin) {
      return;
    }

    const configPath = path.join(tempDir, 'agent.json');

    // 1. Check status before enrollment
    const { stdout: statusOut } = await execFileAsync(agentBin, ['status', '--config', configPath], {
      encoding: 'utf-8',
    });
    const statusJson = JSON.parse(statusOut.trim());
    expect(statusJson.agent).toBe('fixdesk-agent');
    expect(statusJson.enrolled).toBe(false);

    // 2. Register an organization on the live server
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        organizationName: 'RustFleet Corp',
        name: 'Fleet Admin',
        email: 'admin@rustfleet.test',
        password: 'password123',
      }),
    });
    const regBody = (await regRes.json()) as any;
    const adminToken = regBody.token as string;
    const enrollmentToken = regBody.organization.enrollmentToken as string;

    // 3. Enroll this machine using the REAL compiled Rust fixdesk-agent binary
    const { stdout: enrollOut } = await execFileAsync(
      agentBin,
      ['enroll', '--server', baseUrl, '--token', enrollmentToken, '--config', configPath],
      { encoding: 'utf-8' }
    );
    const enrollJson = JSON.parse(enrollOut.trim());
    expect(enrollJson.ok).toBe(true);
    expect(enrollJson.organizationName).toBe('RustFleet Corp');
    const deviceId = enrollJson.deviceId as string;

    // 4. Verify device appears in live fleet inventory
    const devicesRes = await fetch(`${baseUrl}/api/devices`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const devices = (await devicesRes.json()) as any[];
    expect(devices.length).toBe(1);
    expect(devices[0].id).toBe(deviceId);
    expect(devices[0].agentVersion).toBe('0.1.0-rust');

    // 5. Queue a safe cross-platform diagnostic command (`hostname`)
    const queueRes = await fetch(`${baseUrl}/api/devices/${deviceId}/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ command: 'hostname' }),
    });
    expect(queueRes.status).toBe(201);

    // 6. Run ONE heartbeat + command drain cycle with the REAL Rust binary
    const { stdout: runOut } = await execFileAsync(
      agentBin,
      ['run', '--once', '--config', configPath],
      { encoding: 'utf-8' }
    );
    const runJson = JSON.parse(runOut.trim());
    expect(runJson.ok).toBe(true);
    expect(runJson.commandsProcessed).toBe(1);

    // 7. Verify command result was posted back and recorded on the server
    const histRes = await fetch(`${baseUrl}/api/devices/${deviceId}/commands`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const history = (await histRes.json()) as any[];
    expect(history[0].status).toBe('completed');
    expect(history[0].stdout.trim().length).toBeGreaterThan(0);
  });
});

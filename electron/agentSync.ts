import * as os from 'node:os';
import si from 'systeminformation';

export interface AgentConnectionState {
  enrolled: boolean;
  serverUrl?: string;
  deviceId?: string;
  organizationName?: string;
  lastHeartbeatAt?: string;
  lastError?: string;
}

export interface AgentCommandRunner {
  runSafeCommand: (rawCommand: string) => Promise<{
    stdout: string;
    stderr: string;
    outcome: 'Success' | 'Failure' | 'Blocked';
    reason?: string;
  }>;
  recordAuditLog: (
    command: string,
    outcome: 'Success' | 'Failure' | 'Blocked',
    reason?: string,
    operator?: string
  ) => Promise<void>;
}

export class EndpointAgentSync {
  private timer: NodeJS.Timeout | null = null;
  private serverUrl = '';
  private deviceToken = '';
  private deviceId = '';
  private organizationName = '';
  private lastHeartbeatAt?: string;
  private lastError?: string;
  private inFlightCommandIds = new Set<string>();

  constructor(private runner: AgentCommandRunner) {}

  getState(): AgentConnectionState {
    return {
      enrolled: Boolean(this.serverUrl && this.deviceToken && this.deviceId),
      serverUrl: this.serverUrl || undefined,
      deviceId: this.deviceId || undefined,
      organizationName: this.organizationName || undefined,
      lastHeartbeatAt: this.lastHeartbeatAt,
      lastError: this.lastError,
    };
  }

  configure(config: {
    serverUrl: string;
    deviceToken: string;
    deviceId: string;
    organizationName?: string;
  }) {
    this.serverUrl = config.serverUrl.replace(/\/$/, '');
    this.deviceToken = config.deviceToken;
    this.deviceId = config.deviceId;
    this.organizationName = config.organizationName || '';
    this.lastError = undefined;
    this.startHeartbeatLoop();
  }

  async enroll(serverUrl: string, enrollmentToken: string) {
    const cleanUrl = serverUrl.replace(/\/$/, '');
    const [osInfo, mem, cpu] = await Promise.all([si.osInfo(), si.mem(), si.cpu()]);

    const res = await fetch(`${cleanUrl}/api/devices/enroll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enrollmentToken: enrollmentToken.trim(),
        hostname: os.hostname(),
        osPlatform: process.platform,
        osDistro: osInfo.distro,
        osRelease: osInfo.release,
        arch: osInfo.arch,
        cpuModel: `${cpu.manufacturer} ${cpu.brand}`.trim(),
        totalMemory: `${Math.round(mem.total / 1024 ** 3)} GB`,
        loggedInUser: os.userInfo().username,
        agentVersion: '0.2.0',
      }),
    });

    const data = (await res.json().catch(() => ({}))) as any;
    if (!res.ok) {
      throw new Error(data.error || `Enrollment failed (${res.status})`);
    }

    this.configure({
      serverUrl: cleanUrl,
      deviceToken: data.deviceToken,
      deviceId: data.deviceId,
      organizationName: data.organizationName,
    });

    return {
      serverUrl: cleanUrl,
      deviceId: data.deviceId as string,
      deviceToken: data.deviceToken as string,
      organizationName: data.organizationName as string,
    };
  }

  startHeartbeatLoop() {
    if (this.timer) clearInterval(this.timer);
    void this.sendHeartbeat();
    this.timer = setInterval(() => {
      void this.sendHeartbeat();
    }, 30_000);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async sendHeartbeat() {
    if (!this.serverUrl || !this.deviceToken) return;
    try {
      const [cpu, mem, disk] = await Promise.all([si.currentLoad(), si.mem(), si.fsSize()]);
      const res = await fetch(`${this.serverUrl}/api/devices/heartbeat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-Token': this.deviceToken,
        },
        body: JSON.stringify({
          cpuUsage: Math.round(cpu.currentLoad || 0),
          memUsage: mem.total > 0 ? Math.round((mem.active / mem.total) * 100) : 0,
          diskUsage: Math.round(disk[0]?.use || 0),
          loggedInUser: os.userInfo().username,
        }),
      });

      if (!res.ok) {
        this.lastError = `Heartbeat rejected (${res.status})`;
        return;
      }

      const data = (await res.json()) as {
        pendingCommands?: Array<{ id: string; command: string; issued_by_name?: string }>;
      };
      this.lastHeartbeatAt = new Date().toISOString();
      this.lastError = undefined;

      for (const cmd of data.pendingCommands || []) {
        if (this.inFlightCommandIds.has(cmd.id)) continue;
        this.inFlightCommandIds.add(cmd.id);
        void this.executeQueuedCommand(cmd).finally(() => {
          this.inFlightCommandIds.delete(cmd.id);
        });
      }
    } catch (err) {
      this.lastError = (err as Error).message || 'Heartbeat failed';
    }
  }

  private async executeQueuedCommand(cmd: {
    id: string;
    command: string;
    issued_by_name?: string;
  }) {
    const result = await this.runner.runSafeCommand(cmd.command);
    await this.runner.recordAuditLog(
      cmd.command,
      result.outcome,
      result.reason,
      cmd.issued_by_name || 'Remote Admin'
    );

    const status =
      result.outcome === 'Success'
        ? 'completed'
        : result.outcome === 'Blocked'
        ? 'blocked'
        : 'failed';

    await fetch(`${this.serverUrl}/api/devices/commands/${encodeURIComponent(cmd.id)}/result`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Device-Token': this.deviceToken,
      },
      body: JSON.stringify({
        status,
        stdout: result.stdout,
        stderr: result.stderr,
      }),
    });
  }
}

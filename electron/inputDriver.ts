import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as readline from 'node:readline';

export interface InputAction {
  type:
    | 'ping'
    | 'move'
    | 'click'
    | 'right_click'
    | 'double_click'
    | 'drag'
    | 'mouse_down'
    | 'mouse_up'
    | 'key'
    | 'hotkey'
    | 'type'
    | 'scroll'
    | 'wait';
  x?: number;
  y?: number;
  fromX?: number;
  fromY?: number;
  displayBounds?: { x: number; y: number; width: number; height: number };
  button?: 'left' | 'right' | 'middle';
  key?: string;
  modifiers?: Array<'ctrl' | 'shift' | 'alt' | 'meta'>;
  keys?: string[];
  text?: string;
  pressEnter?: boolean;
  deltaX?: number;
  deltaY?: number;
  durationMs?: number;
  steps?: number;
}

export interface InputDriverStatus {
  name: string;
  available: boolean;
  armed: boolean;
  binaryPath?: string;
  platform: string;
}

export interface InputDriver {
  getStatus(): InputDriverStatus;
  setArmed(armed: boolean): void;
  execute(action: InputAction): Promise<{ ok: boolean; error?: string; display?: [number, number] }>;
  dispose(): void;
}

export function resolveSidecarBinaryPath(baseDir = __dirname): string | null {
  const exeName = process.platform === 'win32' ? 'fixdesk-input.exe' : 'fixdesk-input';
  const candidates = [
    process.env.FIXDESK_INPUT_HELPER_PATH || '',
    process.resourcesPath ? path.join(process.resourcesPath, 'bin', exeName) : '',
    path.resolve(baseDir, '../sidecars/fixdesk-input/target/release', exeName),
    path.resolve(baseDir, '../sidecars/fixdesk-input/target/debug', exeName),
    path.resolve(process.cwd(), 'sidecars/fixdesk-input/target/release', exeName),
    path.resolve(process.cwd(), 'sidecars/fixdesk-input/target/debug', exeName),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

class NoopInputDriver implements InputDriver {
  private armed = false;

  getStatus(): InputDriverStatus {
    return {
      name: 'noop-view-only',
      available: false,
      armed: this.armed,
      platform: process.platform,
    };
  }

  setArmed(armed: boolean): void {
    this.armed = armed;
  }

  async execute(action: InputAction) {
    if (action.type === 'ping') {
      return { ok: false, error: 'fixdesk-input sidecar binary not built or found.' };
    }
    return {
      ok: false,
      error:
        'View-only mode: build sidecars/fixdesk-input (`npm run build:sidecar`) to enable live remote control.',
    };
  }

  dispose(): void {
    this.armed = false;
  }
}

/**
 * Persistent NDJSON stdio driver backed by the native Rust `fixdesk-input` (enigo) binary.
 * Spawns one long-lived child process when armed for sub-millisecond mouse/keyboard latency,
 * and tears it down immediately when disarmed or killed.
 */
export class SidecarInputDriver implements InputDriver {
  private child: ChildProcessWithoutNullStreams | null = null;
  private rl: readline.Interface | null = null;
  private armed = false;
  private pendingQueue: Array<(res: any) => void> = [];

  constructor(private binaryPath: string, private dryRun = false) {}

  getStatus(): InputDriverStatus {
    return {
      name: 'rust-enigo-sidecar',
      available: true,
      armed: this.armed,
      binaryPath: this.binaryPath,
      platform: process.platform,
    };
  }

  setArmed(armed: boolean): void {
    this.armed = armed;
    if (!armed) {
      this.stopProcess();
    }
  }

  private ensureProcess(): ChildProcessWithoutNullStreams {
    if (this.child && !this.child.killed) {
      return this.child;
    }

    const args = ['--daemon', ...(this.dryRun ? ['--dry-run'] : [])];
    const proc = spawn(this.binaryPath, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    this.rl = readline.createInterface({ input: proc.stdout });
    this.rl.on('line', (line) => {
      const resolver = this.pendingQueue.shift();
      if (!resolver) return;
      try {
        resolver(JSON.parse(line));
      } catch {
        resolver({ ok: false, error: 'Malformed sidecar JSON response' });
      }
    });

    proc.on('exit', () => {
      while (this.pendingQueue.length > 0) {
        const resolver = this.pendingQueue.shift();
        resolver?.({ ok: false, error: 'Input sidecar process exited' });
      }
      this.child = null;
      this.rl?.close();
      this.rl = null;
    });

    this.child = proc;
    return proc;
  }

  private stopProcess() {
    this.rl?.close();
    this.rl = null;
    if (this.child && !this.child.killed) {
      this.child.kill();
    }
    this.child = null;
  }

  execute(action: InputAction): Promise<{ ok: boolean; error?: string; display?: [number, number] }> {
    if (action.type !== 'ping' && !this.armed) {
      return Promise.resolve({
        ok: false,
        error: 'Remote input is disarmed. Enable remote control consent first.',
      });
    }

    const normalized: InputAction = {
      ...action,
      x: typeof action.x === 'number' ? Math.max(0, Math.min(1, action.x)) : undefined,
      y: typeof action.y === 'number' ? Math.max(0, Math.min(1, action.y)) : undefined,
      fromX: typeof action.fromX === 'number' ? Math.max(0, Math.min(1, action.fromX)) : undefined,
      fromY: typeof action.fromY === 'number' ? Math.max(0, Math.min(1, action.fromY)) : undefined,
      durationMs:
        typeof action.durationMs === 'number'
          ? Math.max(0, Math.min(5000, Math.round(action.durationMs)))
          : undefined,
    };

    const proc = this.ensureProcess();
    return new Promise((resolve) => {
      const timeoutMs = action.type === 'wait' || action.type === 'drag' ? 7000 : 3000;
      const timer = setTimeout(() => {
        resolve({ ok: false, error: 'Input sidecar timed out' });
      }, timeoutMs);

      this.pendingQueue.push((res) => {
        clearTimeout(timer);
        resolve(res);
      });

      proc.stdin.write(`${JSON.stringify(normalized)}\n`);
    });
  }

  dispose(): void {
    this.armed = false;
    this.stopProcess();
  }
}

export function createInputDriver(baseDir = __dirname): InputDriver {
  const binaryPath = resolveSidecarBinaryPath(baseDir);
  if (binaryPath) {
    return new SidecarInputDriver(binaryPath);
  }
  return new NoopInputDriver();
}

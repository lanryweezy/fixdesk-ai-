import { execFile } from 'node:child_process';
import * as fs from 'node:fs';

export interface InputAction {
  type: 'move' | 'click' | 'right_click' | 'double_click' | 'key' | 'type' | 'scroll';
  x?: number;
  y?: number;
  key?: string;
  text?: string;
  deltaY?: number;
}

export interface InputDriver {
  readonly name: string;
  readonly isAvailable: boolean;
  execute(action: InputAction): Promise<{ ok: boolean; error?: string }>;
}

/**
 * Safe default driver when no external native OS input helper (e.g. Rust enigo sidecar
 * or signed MeshCentral/nut.js bridge) is installed. Prevents native build breakage
 * while keeping the remote control and Computer-Use contract intact.
 */
class NoopInputDriver implements InputDriver {
  readonly name = 'noop-safe-driver';
  readonly isAvailable = false;

  async execute(action: InputAction): Promise<{ ok: boolean; error?: string }> {
    console.debug('[InputDriver] Action received (no native input sidecar configured):', action.type);
    return {
      ok: false,
      error:
        'View-only mode: configure FIXDESK_INPUT_HELPER_PATH with a signed OS input helper (e.g. Rust enigo sidecar) to enable remote mouse/keyboard control.',
    };
  }
}

/**
 * Pluggable external sidecar driver.
 * Invokes a signed local helper binary (e.g. Rust enigo/xcap binary) with JSON arguments
 * without shell interpolation.
 */
class SidecarInputDriver implements InputDriver {
  readonly name = 'sidecar-input-driver';
  readonly isAvailable = true;

  constructor(private binaryPath: string) {}

  execute(action: InputAction): Promise<{ ok: boolean; error?: string }> {
    const normalized: InputAction = {
      ...action,
      x: typeof action.x === 'number' ? Math.max(0, Math.min(1, action.x)) : undefined,
      y: typeof action.y === 'number' ? Math.max(0, Math.min(1, action.y)) : undefined,
    };

    return new Promise((resolve) => {
      execFile(
        this.binaryPath,
        ['--action-json', JSON.stringify(normalized)],
        { timeout: 5000, windowsHide: true },
        (err, _stdout, stderr) => {
          if (err) {
            resolve({ ok: false, error: stderr || err.message });
          } else {
            resolve({ ok: true });
          }
        }
      );
    });
  }
}

export function createInputDriver(): InputDriver {
  const helperPath = process.env.FIXDESK_INPUT_HELPER_PATH;
  if (helperPath && fs.existsSync(helperPath)) {
    return new SidecarInputDriver(helperPath);
  }
  return new NoopInputDriver();
}

/**
 * Unified Desktop Bridge for FixDesk AI.
 * Prefers native Rust Tauri v2 (`window.__TAURI_INTERNALS__`) when packaged with Rust,
 * and falls back gracefully to Electron IPC or browser WebRTC mode.
 */

export type DesktopRuntime = 'tauri-rust' | 'electron' | 'web';

function getTauriInvoke(): ((cmd: string, args?: Record<string, any>) => Promise<any>) | null {
  const w = window as any;
  if (w?.__TAURI_INTERNALS__?.invoke) {
    return (cmd, args) => w.__TAURI_INTERNALS__.invoke(cmd, args);
  }
  if (w?.__TAURI__?.core?.invoke) {
    return (cmd, args) => w.__TAURI__.core.invoke(cmd, args);
  }
  return null;
}

export function getDesktopRuntime(): DesktopRuntime {
  if (getTauriInvoke()) return 'tauri-rust';
  if (typeof window !== 'undefined' && (window as any).electronAPI) return 'electron';
  return 'web';
}

export const desktopBridge = {
  getRuntime: getDesktopRuntime,

  async getUiTree(): Promise<{
    ok: boolean;
    windowTitle?: string;
    openWindows?: Array<{ title: string; processName: string; isForeground?: boolean }>;
    elements: Array<any>;
  }> {
    const tauriInvoke = getTauriInvoke();
    if (tauriInvoke) {
      return tauriInvoke('get_ui_tree');
    }
    if (window.electronAPI?.getUiTree) {
      return window.electronAPI.getUiTree();
    }
    return { ok: false, windowTitle: '', openWindows: [], elements: [] };
  },

  async getScreenOcr(): Promise<{
    ok: boolean;
    blocks: Array<{ text: string; x: number; y: number; width: number; height: number }>;
  }> {
    const tauriInvoke = getTauriInvoke();
    if (tauriInvoke) {
      return tauriInvoke('get_screen_ocr');
    }
    if (window.electronAPI?.getScreenOcr) {
      return window.electronAPI.getScreenOcr();
    }
    return { ok: false, blocks: [] };
  },

  async executeInputAction(action: Record<string, any>): Promise<{ ok: boolean; error?: string }> {
    const tauriInvoke = getTauriInvoke();
    if (tauriInvoke) {
      return tauriInvoke('execute_input_action', { action });
    }
    if (window.electronAPI?.executeInputAction) {
      return window.electronAPI.executeInputAction(action);
    }
    if (window.electronAPI?.send) {
      window.electronAPI.send('robot-input-action', action);
      return { ok: true };
    }
    return { ok: false, error: 'No native desktop input runtime available in browser mode' };
  },
};

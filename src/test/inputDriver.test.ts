// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { resolveSidecarBinaryPath, SidecarInputDriver } from '../../electron/inputDriver';

describe('Rust enigo SidecarInputDriver Integration', () => {
  it('communicates with the compiled fixdesk-input daemon in safe dry-run mode', async () => {
    const binaryPath = resolveSidecarBinaryPath();
    if (!binaryPath) {
      // Skip cleanly if Rust binary hasn't been compiled in this environment
      return;
    }

    const driver = new SidecarInputDriver(binaryPath, true);
    try {
      expect(driver.getStatus().available).toBe(true);
      expect(driver.getStatus().armed).toBe(false);

      // Ping works even when disarmed
      const ping = await driver.execute({ type: 'ping' });
      expect(ping.ok).toBe(true);

      // Disarmed driver MUST reject input actions
      const blocked = await driver.execute({ type: 'click', x: 0.5, y: 0.5 });
      expect(blocked.ok).toBe(false);
      expect(blocked.error).toContain('disarmed');

      // Arm driver and execute dry-run actions over persistent stdio daemon
      driver.setArmed(true);
      const moveRes = await driver.execute({ type: 'move', x: 0.25, y: 0.75 });
      expect(moveRes.ok).toBe(true);

      const chordRes = await driver.execute({ type: 'key', key: 'c', modifiers: ['ctrl'] });
      expect(chordRes.ok).toBe(true);

      const invalidKey = await driver.execute({ type: 'key', key: 'NotARealKeyName' });
      expect(invalidKey.ok).toBe(false);

      // Disarm immediately blocks again and shuts down daemon
      driver.setArmed(false);
      const afterDisarm = await driver.execute({ type: 'click' });
      expect(afterDisarm.ok).toBe(false);
    } finally {
      driver.dispose();
    }
  });
});

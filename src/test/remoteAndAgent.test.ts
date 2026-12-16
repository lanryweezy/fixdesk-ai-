// @vitest-environment node
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createFixDeskServer } from '../../server/src/app';

describe('Items 1-10: Unattended Access, Patch Management Engine & Fleet RMM Controls', () => {
  it('enforces unattended access policy, records pending patches, computes compliance, and schedules maintenance windows', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fixdesk-rmm-'));
    const dbPath = path.join(tmpDir, 'rmm.sqlite');
    const srv = createFixDeskServer({ dbPath });
    const port = await srv.listen(0);
    const base = `http://127.0.0.1:${port}`;

    try {
      const reg = (await (
        await fetch(`${base}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            organizationName: 'RMM Fleet Inc',
            name: 'Ops Admin',
            email: 'ops@rmm.test',
            password: 'Password123!',
          }),
        })
      ).json()) as any;
      const adminHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${reg.token}`,
      };

      // 1. Enroll endpoint device
      const enrolled = (await (
        await fetch(`${base}/api/devices/enroll`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            enrollmentToken: reg.organization.enrollmentToken,
            hostname: 'FIN-LAPTOP-09',
            osPlatform: 'win32',
            osDistro: 'Windows 11 Pro',
          }),
        })
      ).json()) as any;
      const deviceHeaders = {
        'Content-Type': 'application/json',
        'X-Device-Token': enrolled.deviceToken,
      };

      // 2. Heartbeat reports LocalSystem UAC-ready privilege
      const hbRes = await fetch(`${base}/api/devices/heartbeat`, {
        method: 'POST',
        headers: deviceHeaders,
        body: JSON.stringify({
          cpuUsage: 22,
          memUsage: 48,
          diskUsage: 61,
          servicePrivilege: 'LocalSystem',
        }),
      });
      expect(hbRes.status).toBe(200);

      // 3. Unattended session MUST be rejected until explicitly enabled on the device
      const blockedUnatt = await fetch(`${base}/api/devices/${enrolled.deviceId}/unattended-session`, {
        method: 'POST',
        headers: adminHeaders,
      });
      expect(blockedUnatt.status).toBe(403);

      // Enable unattended access -> now succeeds
      await fetch(`${base}/api/devices/${enrolled.deviceId}`, {
        method: 'PATCH',
        headers: adminHeaders,
        body: JSON.stringify({ unattendedEnabled: true, deviceGroup: 'Servers' }),
      });
      const okUnatt = (await (
        await fetch(`${base}/api/devices/${enrolled.deviceId}/unattended-session`, {
          method: 'POST',
          headers: adminHeaders,
        })
      ).json()) as any;
      expect(okUnatt.ok).toBe(true);
      expect(okUnatt.sessionId).toMatch(/^UNATT-/);

      // Verify device metadata reflects LocalSystem + unattendedEnabled
      const devices = (await (
        await fetch(`${base}/api/devices`, { headers: adminHeaders })
      ).json()) as any[];
      expect(devices[0].unattendedEnabled).toBe(true);
      expect(devices[0].servicePrivilege).toBe('LocalSystem');

      // 4. Patch Management: agent reports pending patches -> fleet compliance updates
      const reportRes = (await (
        await fetch(`${base}/api/devices/patches/report`, {
          method: 'POST',
          headers: deviceHeaders,
          body: JSON.stringify({
            patches: [
              {
                packageId: 'Google.Chrome',
                name: 'Google Chrome',
                currentVersion: '124.0',
                availableVersion: '125.0',
                severity: 'critical',
                source: 'winget',
              },
              {
                packageId: 'Git.Git',
                name: 'Git',
                currentVersion: '2.44.0',
                availableVersion: '2.45.2',
                severity: 'important',
                source: 'winget',
              },
            ],
          }),
        })
      ).json()) as any;
      expect(reportRes.recorded).toBe(2);

      const devPatches = (await (
        await fetch(`${base}/api/devices/${enrolled.deviceId}/patches`, { headers: adminHeaders })
      ).json()) as any[];
      expect(devPatches.length).toBe(2);
      expect(devPatches[0].severity).toBe('critical');

      const summary = (await (
        await fetch(`${base}/api/patches/summary`, { headers: adminHeaders })
      ).json()) as any;
      expect(summary.totalPendingPatches).toBe(2);
      expect(summary.criticalCount).toBe(1);
      expect(summary.compliancePercent).toBe(0);

      // Queue patch scan command -> agent sees __FIXDESK_SCAN_PATCHES__
      const scanRes = await fetch(`${base}/api/devices/${enrolled.deviceId}/patches/scan`, {
        method: 'POST',
        headers: adminHeaders,
      });
      expect(scanRes.status).toBe(201);

      // Create & list Maintenance Window schedule
      const sched = (await (
        await fetch(`${base}/api/patches/schedules`, {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            name: 'Sunday Security Window',
            deviceGroup: 'Servers',
            dayOfWeek: 'Sunday',
            windowStartUtc: '02:00',
            autoApproveSeverity: 'critical',
            rebootPolicy: 'if_required',
          }),
        })
      ).json()) as any;
      expect(sched.id).toMatch(/^PSCHED-/);
      const scheds = (await (
        await fetch(`${base}/api/patches/schedules`, { headers: adminHeaders })
      ).json()) as any[];
      expect(scheds.length).toBe(1);
    } finally {
      await srv.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

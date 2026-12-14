// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { createFixDeskServer } from '../../server/src/app';
import { generateSignedLicenseKey, verifySignedLicenseKey } from '../../server/src/licensing';

describe('Commercial Licensing, Quotas & Team Management', () => {
  it('verifies signed perpetual keys, rejects tampering, enforces Free tier seat limits, and unlocks quotas on activation', async () => {
    const { licenseKey } = generateSignedLicenseKey({
      planId: 'smb_perpetual',
      licensedTo: 'Acme Logistics',
      updateMonths: 12,
    });
    expect(verifySignedLicenseKey(licenseKey).valid).toBe(true);
    expect(verifySignedLicenseKey(`${licenseKey}tampered`).valid).toBe(false);

    const srv = createFixDeskServer({ dbPath: ':memory:' });
    try {
      const server = await new Promise<any>((resolve) => {
        const s = srv.httpServer.listen(0, '127.0.0.1', () => resolve(s));
      });
      const base = `http://127.0.0.1:${server.address().port}`;

      const regRes = await fetch(`${base}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organizationName: 'Acme Logistics',
          name: 'Ada Admin',
          email: 'ada@acme.test',
          password: 'Password123!',
        }),
      });
      expect(regRes.status).toBe(201);
      const { token } = await regRes.json();
      const headers = {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      };

      // Starter Free starts at 1/2 technicians
      const licRes1 = await fetch(`${base}/api/org/license`, { headers });
      const lic1 = await licRes1.json();
      expect(lic1.status.planId).toBe('starter_free');
      expect(lic1.status.maxTechnicians).toBe(2);
      expect(lic1.status.currentTechnicians).toBe(1);

      // 2nd technician succeeds
      const t2Res = await fetch(`${base}/api/org/users`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'Tech Two',
          email: 'tech2@acme.test',
          password: 'Password123!',
          role: 'technician',
        }),
      });
      expect(t2Res.status).toBe(201);
      const t2 = await t2Res.json();

      // 3rd technician blocked by Free tier cap (HTTP 402)
      const t3Blocked = await fetch(`${base}/api/org/users`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'Tech Three',
          email: 'tech3@acme.test',
          password: 'Password123!',
          role: 'technician',
        }),
      });
      expect(t3Blocked.status).toBe(402);

      // Activate signed SMB Perpetual ($1,499) license -> unlocks unlimited technicians & 100 endpoints
      const actRes = await fetch(`${base}/api/org/license/activate`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ licenseKey }),
      });
      expect(actRes.status).toBe(200);
      const activated = await actRes.json();
      expect(activated.status.planId).toBe('smb_perpetual');
      expect(activated.status.maxEndpoints).toBe(100);
      expect(activated.status.maxTechnicians).toBeNull();

      // 3rd technician now succeeds (HTTP 201)
      const t3Ok = await fetch(`${base}/api/org/users`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'Tech Three',
          email: 'tech3@acme.test',
          password: 'Password123!',
          role: 'technician',
        }),
      });
      expect(t3Ok.status).toBe(201);

      // Role update & member deletion
      const roleRes = await fetch(`${base}/api/org/users/${t2.id}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ role: 'end_user' }),
      });
      expect(roleRes.status).toBe(200);
      expect((await roleRes.json()).role).toBe('end_user');

      const delRes = await fetch(`${base}/api/org/users/${t2.id}`, {
        method: 'DELETE',
        headers,
      });
      expect(delRes.status).toBe(200);
    } finally {
      await srv.close();
    }
  });
});

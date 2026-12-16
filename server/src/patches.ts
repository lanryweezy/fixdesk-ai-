import type { DatabaseSync } from 'node:sqlite';
import { generateId } from './auth';

export interface DevicePatchRecord {
  id: string;
  deviceId: string;
  packageId: string;
  name: string;
  currentVersion: string;
  availableVersion: string;
  severity: 'critical' | 'important' | 'moderate' | 'low';
  source: string;
  status: 'pending' | 'scheduled' | 'installed';
  detectedAt: string;
}

export interface PatchScheduleRecord {
  id: string;
  name: string;
  deviceGroup: string;
  dayOfWeek: string;
  windowStartUtc: string;
  autoApproveSeverity: 'critical' | 'important' | 'all';
  rebootPolicy: 'never' | 'if_required' | 'always';
  enabled: boolean;
  createdAt: string;
}

export function ensurePatchTables(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS device_patches (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      package_id TEXT NOT NULL,
      name TEXT NOT NULL,
      current_version TEXT NOT NULL,
      available_version TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'moderate',
      source TEXT NOT NULL DEFAULT 'os',
      status TEXT NOT NULL DEFAULT 'pending',
      detected_at TEXT NOT NULL,
      FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS patch_schedules (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      name TEXT NOT NULL,
      device_group TEXT NOT NULL DEFAULT 'All',
      day_of_week TEXT NOT NULL DEFAULT 'Sunday',
      window_start_utc TEXT NOT NULL DEFAULT '02:00',
      auto_approve_severity TEXT NOT NULL DEFAULT 'critical',
      reboot_policy TEXT NOT NULL DEFAULT 'if_required',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_patches_device ON device_patches(device_id, status);
    CREATE INDEX IF NOT EXISTS idx_patches_org ON device_patches(organization_id, severity);
    CREATE INDEX IF NOT EXISTS idx_patch_sched_org ON patch_schedules(organization_id);
  `);

  for (const col of [
    'ALTER TABLE devices ADD COLUMN unattended_enabled INTEGER NOT NULL DEFAULT 0;',
    "ALTER TABLE devices ADD COLUMN service_privilege TEXT NOT NULL DEFAULT 'Standard';",
  ]) {
    try {
      db.exec(col);
    } catch {
      // Column already exists
    }
  }
}

export function replaceDevicePatches(
  db: DatabaseSync,
  orgId: string,
  deviceId: string,
  patches: Array<{
    packageId: string;
    name: string;
    currentVersion?: string;
    availableVersion?: string;
    severity?: string;
    source?: string;
  }>
): number {
  const now = new Date().toISOString();
  db.prepare('DELETE FROM device_patches WHERE device_id = ? AND organization_id = ?').run(
    deviceId,
    orgId
  );

  const insert = db.prepare(
    `INSERT INTO device_patches (
      id, organization_id, device_id, package_id, name,
      current_version, available_version, severity, source, status, detected_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
  );

  const validSev = new Set(['critical', 'important', 'moderate', 'low']);
  let count = 0;
  for (const p of patches.slice(0, 200)) {
    if (!p?.packageId && !p?.name) continue;
    const sev = validSev.has(String(p.severity || '').toLowerCase())
      ? String(p.severity).toLowerCase()
      : 'moderate';
    insert.run(
      generateId('PAT'),
      orgId,
      deviceId,
      String(p.packageId || p.name).slice(0, 140),
      String(p.name || p.packageId).slice(0, 140),
      String(p.currentVersion || 'unknown').slice(0, 60),
      String(p.availableVersion || 'latest').slice(0, 60),
      sev,
      String(p.source || 'os').slice(0, 32),
      now
    );
    count++;
  }
  return count;
}

export function listDevicePatches(
  db: DatabaseSync,
  orgId: string,
  deviceId: string
): DevicePatchRecord[] {
  const rows = db
    .prepare(
      `SELECT * FROM device_patches
       WHERE organization_id = ? AND device_id = ?
       ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'important' THEN 1 WHEN 'moderate' THEN 2 ELSE 3 END, name ASC`
    )
    .all(orgId, deviceId) as any[];

  return rows.map((r) => ({
    id: r.id,
    deviceId: r.device_id,
    packageId: r.package_id,
    name: r.name,
    currentVersion: r.current_version,
    availableVersion: r.available_version,
    severity: r.severity,
    source: r.source,
    status: r.status,
    detectedAt: r.detected_at,
  }));
}

export function getFleetPatchSummary(db: DatabaseSync, orgId: string) {
  const totalDevices = Number(
    (db.prepare('SELECT COUNT(*) AS cnt FROM devices WHERE organization_id = ?').get(orgId) as any)
      ?.cnt || 0
  );
  const rows = db
    .prepare(
      "SELECT device_id, severity FROM device_patches WHERE organization_id = ? AND status = 'pending'"
    )
    .all(orgId) as Array<{ device_id: string; severity: string }>;

  const devicesWithPending = new Set(rows.map((r) => r.device_id));
  const criticalCount = rows.filter((r) => r.severity === 'critical').length;
  const importantCount = rows.filter((r) => r.severity === 'important').length;
  const compliantDevices = Math.max(0, totalDevices - devicesWithPending.size);
  const compliancePercent =
    totalDevices > 0 ? Math.round((compliantDevices / totalDevices) * 100) : 100;

  return {
    totalDevices,
    compliantDevices,
    devicesNeedingPatches: devicesWithPending.size,
    compliancePercent,
    totalPendingPatches: rows.length,
    criticalCount,
    importantCount,
  };
}

export function listPatchSchedules(db: DatabaseSync, orgId: string): PatchScheduleRecord[] {
  const rows = db
    .prepare('SELECT * FROM patch_schedules WHERE organization_id = ? ORDER BY created_at DESC')
    .all(orgId) as any[];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    deviceGroup: r.device_group,
    dayOfWeek: r.day_of_week,
    windowStartUtc: r.window_start_utc,
    autoApproveSeverity: r.auto_approve_severity,
    rebootPolicy: r.reboot_policy,
    enabled: Boolean(r.enabled),
    createdAt: r.created_at,
  }));
}

export function createPatchSchedule(
  db: DatabaseSync,
  orgId: string,
  input: {
    name: string;
    deviceGroup?: string;
    dayOfWeek?: string;
    windowStartUtc?: string;
    autoApproveSeverity?: string;
    rebootPolicy?: string;
  }
): PatchScheduleRecord {
  const id = generateId('PSCHED');
  const now = new Date().toISOString();
  const autoSev =
    input.autoApproveSeverity === 'important' || input.autoApproveSeverity === 'all'
      ? input.autoApproveSeverity
      : 'critical';
  const reboot =
    input.rebootPolicy === 'never' || input.rebootPolicy === 'always'
      ? input.rebootPolicy
      : 'if_required';

  db.prepare(
    `INSERT INTO patch_schedules (
      id, organization_id, name, device_group, day_of_week,
      window_start_utc, auto_approve_severity, reboot_policy, enabled, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
  ).run(
    id,
    orgId,
    input.name.trim(),
    (input.deviceGroup || 'All').trim(),
    (input.dayOfWeek || 'Sunday').trim(),
    (input.windowStartUtc || '02:00').trim(),
    autoSev,
    reboot,
    now
  );

  return {
    id,
    name: input.name.trim(),
    deviceGroup: (input.deviceGroup || 'All').trim(),
    dayOfWeek: (input.dayOfWeek || 'Sunday').trim(),
    windowStartUtc: (input.windowStartUtc || '02:00').trim(),
    autoApproveSeverity: autoSev,
    rebootPolicy: reboot,
    enabled: true,
    createdAt: now,
  };
}

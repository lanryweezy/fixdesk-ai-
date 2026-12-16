import * as crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function ensureSecurityControlColumns(db: DatabaseSync): void {
  for (const sql of [
    'ALTER TABLE users ADD COLUMN totp_secret_enc TEXT;',
    'ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0;',
    'ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1;',
    "ALTER TABLE organizations ADD COLUMN ip_allowlist_json TEXT NOT NULL DEFAULT '[]';",
    "ALTER TABLE organizations ADD COLUMN brand_name TEXT;",
    "ALTER TABLE organizations ADD COLUMN brand_logo_url TEXT;",
    'ALTER TABLE audit_logs ADD COLUMN prev_hash TEXT;',
    'ALTER TABLE audit_logs ADD COLUMN entry_hash TEXT;',
  ]) {
    try {
      db.exec(sql);
    } catch {
      // Column already exists
    }
  }
}

// --- RFC 6238 TOTP 2FA (Zero External Dependencies) ---

export function encodeBase32(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function decodeBase32(input: string): Buffer {
  const clean = input.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpSecret(): string {
  return encodeBase32(crypto.randomBytes(20));
}

export function generateTotpCode(base32Secret: string, epochMs = Date.now(), stepSec = 30): string {
  const key = decodeBase32(base32Secret);
  const counter = Math.floor(epochMs / 1000 / stepSec);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  counterBuf.writeUInt32BE(counter >>> 0, 4);

  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binCode =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binCode % 1_000_000).padStart(6, '0');
}

export function verifyTotpCode(
  base32Secret: string,
  code: string,
  epochMs = Date.now(),
  windowSteps = 1
): boolean {
  const clean = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean)) return false;
  for (let offset = -windowSteps; offset <= windowSteps; offset++) {
    const candidate = generateTotpCode(base32Secret, epochMs + offset * 30_000);
    if (crypto.timingSafeEqual(Buffer.from(clean), Buffer.from(candidate))) {
      return true;
    }
  }
  return false;
}

export function buildOtpAuthUri(email: string, secret: string, issuer = 'FixDesk AI'): string {
  const label = encodeURIComponent(`${issuer}:${email}`);
  return `otpauth://totp/${label}?secret=${encodeURIComponent(secret)}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

// --- Tamper-Evident SHA-256 Hash-Chained Audit Log ---

export function computeAuditEntryHash(
  prevHash: string,
  fields: {
    id: string;
    orgId: string;
    actorName: string;
    action: string;
    target: string;
    outcome: string;
    reason?: string | null;
    createdAt: string;
  }
): string {
  const payload = [
    prevHash,
    fields.id,
    fields.orgId,
    fields.actorName,
    fields.action,
    fields.target,
    fields.outcome,
    fields.reason || '',
    fields.createdAt,
  ].join('|');
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}

export function getLatestAuditHash(db: DatabaseSync, orgId: string): string {
  const row = db
    .prepare(
      'SELECT entry_hash FROM audit_logs WHERE organization_id = ? AND entry_hash IS NOT NULL ORDER BY rowid DESC LIMIT 1'
    )
    .get(orgId) as { entry_hash?: string } | undefined;
  return row?.entry_hash || 'GENESIS';
}

export function verifyAuditHashChain(
  db: DatabaseSync,
  orgId: string
): { valid: boolean; checkedCount: number; brokenEntryId?: string } {
  const rows = db
    .prepare(
      'SELECT * FROM audit_logs WHERE organization_id = ? AND entry_hash IS NOT NULL ORDER BY rowid ASC'
    )
    .all(orgId) as any[];

  let expectedPrev = 'GENESIS';
  for (const r of rows) {
    if (r.prev_hash !== expectedPrev) {
      return { valid: false, checkedCount: rows.length, brokenEntryId: r.id };
    }
    const recomputed = computeAuditEntryHash(expectedPrev, {
      id: r.id,
      orgId: r.organization_id,
      actorName: r.actor_name,
      action: r.action,
      target: r.target,
      outcome: r.outcome,
      reason: r.reason,
      createdAt: r.created_at,
    });
    if (recomputed !== r.entry_hash) {
      return { valid: false, checkedCount: rows.length, brokenEntryId: r.id };
    }
    expectedPrev = r.entry_hash;
  }

  return { valid: true, checkedCount: rows.length };
}

export function isIpAllowed(clientIp: string, allowlist: string[]): boolean {
  if (!Array.isArray(allowlist) || allowlist.length === 0) return true;
  const normalized = (clientIp || '').replace(/^::ffff:/, '').trim();
  if (normalized === '127.0.0.1' || normalized === '::1') return true;
  return allowlist.some((entry) => {
    const clean = entry.trim();
    if (!clean) return false;
    if (clean === '*' || clean === '0.0.0.0/0') return true;
    if (clean.endsWith('.*')) {
      return normalized.startsWith(clean.slice(0, -1));
    }
    return normalized === clean;
  });
}

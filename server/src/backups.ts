import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import type { DatabaseSync } from 'node:sqlite';

const MAGIC = Buffer.from('FXB1', 'ascii');

export interface BackupMetadata {
  filename: string;
  filePath: string;
  sizeBytes: number;
  createdAt: string;
  encrypted: true;
}

function getBackupKey(): Buffer {
  const secret =
    process.env.FIXDESK_BACKUP_ENCRYPTION_KEY ||
    process.env.FIXDESK_ENCRYPTION_KEY ||
    process.env.FIXDESK_JWT_SECRET ||
    'fixdesk-default-backup-key-change-in-production';
  return crypto.createHash('sha256').update(secret, 'utf8').digest();
}

export function encryptBackupBuffer(rawSqliteBytes: Buffer): Buffer {
  const compressed = zlib.gzipSync(rawSqliteBytes, { level: 6 });
  const key = getBackupKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([MAGIC, iv, authTag, encrypted]);
}

export function decryptBackupBuffer(encryptedBytes: Buffer): Buffer {
  if (encryptedBytes.length < 32 || !encryptedBytes.subarray(0, 4).equals(MAGIC)) {
    throw new Error('Invalid FixDesk encrypted backup header');
  }
  const iv = encryptedBytes.subarray(4, 16);
  const authTag = encryptedBytes.subarray(16, 32);
  const ciphertext = encryptedBytes.subarray(32);
  const decipher = crypto.createDecipheriv('aes-256-gcm', getBackupKey(), iv);
  decipher.setAuthTag(authTag);
  const compressed = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return zlib.gunzipSync(compressed);
}

/**
 * Creates a hot, transactionally consistent SQLite snapshot using VACUUM INTO,
 * compresses it with gzip, and encrypts it with AES-256-GCM.
 */
export function createEncryptedSqliteBackup(
  db: DatabaseSync,
  backupDir: string,
  maxRetained = 14
): BackupMetadata {
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const tmpSnap = path.join(os.tmpdir(), `fixdesk-snap-${stamp}-${crypto.randomBytes(3).toString('hex')}.sqlite`);

  try {
    const escapedPath = tmpSnap.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escapedPath}'`);
    const rawBytes = fs.readFileSync(tmpSnap);
    const encrypted = encryptBackupBuffer(rawBytes);
    const filename = `fixdesk-backup-${stamp}.fxbackup`;
    const filePath = path.join(backupDir, filename);
    fs.writeFileSync(filePath, encrypted);

    // Prune oldest backups beyond maxRetained
    const existing = listEncryptedBackups(backupDir);
    if (existing.length > maxRetained) {
      for (const old of existing.slice(maxRetained)) {
        try {
          fs.unlinkSync(old.filePath);
        } catch {
          // Ignore prune failure
        }
      }
    }

    return {
      filename,
      filePath,
      sizeBytes: encrypted.length,
      createdAt: new Date().toISOString(),
      encrypted: true,
    };
  } finally {
    if (fs.existsSync(tmpSnap)) {
      try {
        fs.unlinkSync(tmpSnap);
      } catch {
        // Ignore temp cleanup error
      }
    }
  }
}

export function listEncryptedBackups(backupDir: string): BackupMetadata[] {
  if (!fs.existsSync(backupDir)) return [];
  return fs
    .readdirSync(backupDir)
    .filter((f) => f.endsWith('.fxbackup'))
    .map((filename) => {
      const filePath = path.join(backupDir, filename);
      const stat = fs.statSync(filePath);
      return {
        filename,
        filePath,
        sizeBytes: stat.size,
        createdAt: stat.mtime.toISOString(),
        encrypted: true as const,
      };
    })
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

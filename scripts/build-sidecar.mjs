import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const sidecarDir = path.join(rootDir, 'sidecars', 'fixdesk-input');
const exeName = process.platform === 'win32' ? 'fixdesk-input.exe' : 'fixdesk-input';

const result = spawnSync('cargo', ['build', '--release'], {
  cwd: sidecarDir,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});

if (result.status !== 0) {
  console.error('[build-sidecar] cargo build --release failed.');
  process.exit(result.status || 1);
}

const builtBinary = path.join(sidecarDir, 'target', 'release', exeName);
const outBinDir = path.join(rootDir, 'dist-electron', 'bin');
fs.mkdirSync(outBinDir, { recursive: true });
fs.copyFileSync(builtBinary, path.join(outBinDir, exeName));

console.log(`[build-sidecar] Copied ${exeName} to dist-electron/bin/${exeName}`);

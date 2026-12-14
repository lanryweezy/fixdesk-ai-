import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const agentDir = path.join(rootDir, 'sidecars', 'fixdesk-agent');
const exeName = process.platform === 'win32' ? 'fixdesk-agent.exe' : 'fixdesk-agent';

const result = spawnSync('cargo', ['build', '--release'], {
  cwd: agentDir,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});

if (result.status !== 0) {
  console.error('[build-agent] cargo build --release failed.');
  process.exit(result.status || 1);
}

const builtBinary = path.join(agentDir, 'target', 'release', exeName);
const outBinDir = path.join(rootDir, 'dist-electron', 'bin');
fs.mkdirSync(outBinDir, { recursive: true });
fs.copyFileSync(builtBinary, path.join(outBinDir, exeName));

const sizeKb = Math.round(fs.statSync(builtBinary).size / 1024);
console.log(`[build-agent] Copied ${exeName} (${sizeKb} KB) to dist-electron/bin/${exeName}`);

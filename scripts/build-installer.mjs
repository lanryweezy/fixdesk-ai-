#!/usr/bin/env node
/**
 * Builds silent Windows endpoint deployment packages for FixDesk AI:
 *   1. Always packages dist-installer/FixDesk-Agent-Bundle/ (binaries + silent PowerShell MDM installer).
 *   2. If NSIS (`makensis`) is installed, builds dist-installer/FixDesk-Agent-Setup.exe.
 *   3. If WiX v4 (`wix`) is installed, builds dist-installer/FixDesk-Agent.msi.
 *   4. If SIGN_CERT_PATH (or Azure Trusted Signing) is configured, signs the generated installer.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = process.cwd();
const outDir = path.join(root, 'dist-installer');
const bundleDir = path.join(outDir, 'FixDesk-Agent-Bundle');
const agentExe = path.join(root, 'sidecars/fixdesk-agent/target/release/fixdesk-agent.exe');
const inputExe = path.join(root, 'sidecars/fixdesk-input/target/release/fixdesk-input.exe');

function hasCommand(cmd) {
  const probe = process.platform === 'win32' ? 'where' : 'which';
  const res = spawnSync(probe, [cmd], { stdio: 'ignore' });
  return res.status === 0;
}

if (!fs.existsSync(agentExe) || !fs.existsSync(inputExe)) {
  console.error('[build-installer] Missing release Rust binaries. Run:');
  console.error('  npm run build:agent');
  console.error('  npm run build:sidecar');
  process.exit(1);
}

fs.mkdirSync(bundleDir, { recursive: true });
fs.copyFileSync(agentExe, path.join(bundleDir, 'fixdesk-agent.exe'));
fs.copyFileSync(inputExe, path.join(bundleDir, 'fixdesk-input.exe'));
fs.copyFileSync(
  path.join(root, 'deploy/install-windows.ps1'),
  path.join(bundleDir, 'install-windows.ps1')
);
fs.writeFileSync(
  path.join(bundleDir, 'DEPLOY.txt'),
  [
    'FixDesk AI Silent Windows Deployment',
    '====================================',
    '',
    'Run as Administrator (Intune / GPO / PDQ):',
    '  powershell.exe -ExecutionPolicy Bypass -File install-windows.ps1 \\',
    '    -ServerUrl "https://YOUR_FIXDESK_DOMAIN" \\',
    '    -EnrollmentToken "YOUR_ORG_ENROLLMENT_TOKEN" \\',
    '    -AgentBinaryPath ".\\fixdesk-agent.exe"',
    '',
    'If built with NSIS:',
    '  FixDesk-Agent-Setup.exe /S /SERVER=https://YOUR_FIXDESK_DOMAIN /TOKEN=YOUR_TOKEN /GROUP=General',
    '',
    'If built with WiX MSI:',
    '  msiexec /i FixDesk-Agent.msi /qn SERVERURL="https://YOUR_FIXDESK_DOMAIN" ENROLLTOKEN="YOUR_TOKEN"',
  ].join('\n')
);
console.log(`[build-installer] Packaged silent bundle at ${bundleDir}`);

const builtArtifacts = [];

if (hasCommand('makensis')) {
  console.log('[build-installer] Building NSIS FixDesk-Agent-Setup.exe...');
  const res = spawnSync('makensis', [path.join(root, 'deploy/fixdesk-agent.nsi')], {
    stdio: 'inherit',
  });
  if (res.status === 0) {
    builtArtifacts.push(path.join(outDir, 'FixDesk-Agent-Setup.exe'));
  }
} else {
  console.log('[build-installer] makensis not found (install NSIS to compile .exe installer).');
}

if (hasCommand('wix')) {
  console.log('[build-installer] Building WiX FixDesk-Agent.msi...');
  const msiOut = path.join(outDir, 'FixDesk-Agent.msi');
  const res = spawnSync(
    'wix',
    ['build', path.join(root, 'deploy/fixdesk-agent.wxs'), '-o', msiOut],
    { stdio: 'inherit' }
  );
  if (res.status === 0) {
    builtArtifacts.push(msiOut);
  }
} else {
  console.log('[build-installer] wix CLI not found (install WiX v4 to compile .msi installer).');
}

const signCert = process.env.SIGN_CERT_PATH;
const signPass = process.env.SIGN_CERT_PASSWORD || '';
if (signCert && builtArtifacts.length > 0 && hasCommand('signtool')) {
  for (const artifact of builtArtifacts) {
    console.log(`[build-installer] Code-signing ${artifact}...`);
    spawnSync(
      'signtool',
      [
        'sign',
        '/f',
        signCert,
        '/p',
        signPass,
        '/fd',
        'SHA256',
        '/tr',
        'http://timestamp.digicert.com',
        '/td',
        'SHA256',
        artifact,
      ],
      { stdio: 'inherit' }
    );
  }
}

console.log('[build-installer] Done.');

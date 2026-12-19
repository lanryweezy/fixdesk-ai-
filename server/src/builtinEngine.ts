import { computeLocalEmbedding, cosineSimilarity } from './rag';

export interface BuiltinRunbook {
  id: string;
  category: 'Network' | 'Email' | 'Account' | 'Software' | 'Hardware' | 'System';
  title: string;
  keywords: string[];
  playbookId?: string;
  suggestedCommandsWin: string[];
  suggestedCommandsUnix: string[];
  steps: string[];
  verifyStep: string;
}

export const BUILTIN_IT_RUNBOOKS: BuiltinRunbook[] = [
  {
    id: 'RB-VPN-01',
    category: 'Network',
    title: 'VPN Tunnel Disconnects or Internal Hostnames Unreachable',
    keywords: ['vpn', 'wireguard', 'anyconnect', 'globalprotect', 'openvpn', 'tunnel', 'disconnect', 'internal dns', 'split tunnel'],
    playbookId: 'pb-net-diag',
    suggestedCommandsWin: ['ipconfig /all', 'nslookup google.com'],
    suggestedCommandsUnix: ['netstat -nr', 'nslookup google.com'],
    steps: [
      'Disconnect the VPN client completely and wait 10 seconds so the virtual adapter releases stale routes.',
      'Flush the local DNS resolver cache (Windows: `ipconfig /flushdns`; macOS: `sudo dscacheutil -flushcache && sudo killall -HUP mDNSResponder`).',
      'Reconnect to the nearest corporate VPN gateway and verify your primary Wi-Fi/Ethernet adapter did not roam to a captive portal.',
      'Test internal DNS resolution against an internal hostname.',
    ],
    verifyStep: 'Confirm the VPN status shows Connected for at least 2 minutes and internal resources load.',
  },
  {
    id: 'RB-NET-02',
    category: 'Network',
    title: 'Wi-Fi Connected with No Internet or DNS Timeout',
    keywords: ['wifi', 'wi-fi', 'no internet', 'dns', 'internet slow', 'cannot browse', 'ethernet', 'network down', 'dhcp', 'ip address'],
    playbookId: 'pb-net-diag',
    suggestedCommandsWin: ['ipconfig /all', 'ping -n 4 1.1.1.1', 'nslookup google.com'],
    suggestedCommandsUnix: ['ping -c 4 1.1.1.1', 'nslookup google.com'],
    steps: [
      'Toggle Wi-Fi off for 10 seconds and reconnect to the corporate SSID (avoid Guest/captive portals).',
      'Check if raw IP connectivity works (`ping 1.1.1.1`) vs DNS (`nslookup google.com`) to isolate DNS vs gateway issues.',
      'Renew your DHCP lease and flush DNS cache so stale IP or proxy settings are cleared.',
      'Disable any conflicting personal VPN or manual browser proxy under System Network Settings.',
    ],
    verifyStep: 'Confirm both `ping 1.1.1.1` and external HTTPS sites respond cleanly.',
  },
  {
    id: 'RB-MAIL-03',
    category: 'Email',
    title: 'Outlook / Email Stuck Syncing or Not Receiving Messages',
    keywords: ['outlook', 'email', 'mailbox', 'inbox', 'sync', 'updating inbox', 'exchange', 'ost', 'smtp', 'shared mailbox', 'mail'],
    suggestedCommandsWin: ['nslookup outlook.office365.com'],
    suggestedCommandsUnix: ['nslookup outlook.office365.com'],
    steps: [
      'Check Outlook Web (outlook.office.com) in a browser to confirm whether mail is arriving on the server.',
      'In Outlook desktop, toggle Send/Receive -> Work Offline off, then restart Outlook completely (verify `OUTLOOK.EXE` is closed in Task Manager).',
      'If stuck after a password change, open Windows Credential Manager (or macOS Keychain), remove cached `MicrosoftOffice16` / `Outlook` credentials, and sign in again.',
      'If only the local desktop client is stale, rebuild the local OST cache or create a fresh Outlook profile under Control Panel -> Mail.',
    ],
    verifyStep: 'Send a test email to yourself and confirm it appears in both Outlook Web and Desktop within 30 seconds.',
  },
  {
    id: 'RB-AUTH-04',
    category: 'Account',
    title: 'MFA Prompt Loop, SSO Sign-In Error, or Locked Account',
    keywords: ['mfa', 'authenticator', '2fa', 'sso', 'login loop', 'sign in', 'password', 'locked out', 'entra', 'okta', 'microsoft 365', 'token expired'],
    suggestedCommandsWin: ['whoami'],
    suggestedCommandsUnix: ['whoami'],
    steps: [
      'Open a private/incognito browser window and sign in at your company SSO portal to rule out stale session cookies.',
      'Verify your phone clock and laptop clock are set to Automatic Time/Timezone (clock skew breaks TOTP/MFA codes).',
      'Clear browser cookies for `login.microsoftonline.com` / your IdP domain and sign out of stale cached accounts in Settings -> Accounts -> Access work or school.',
      'If your account is actively locked after failed attempts, use Self-Service Password Reset (SSPR) or wait 15 minutes for lockout expiry.',
    ],
    verifyStep: 'Confirm a fresh SSO login completes MFA once without looping.',
  },
  {
    id: 'RB-PERF-05',
    category: 'System',
    title: 'High CPU, Memory Spike, Freezing, or Slow Workstation',
    keywords: ['slow', 'freeze', 'freezing', 'lag', 'high cpu', 'memory', 'ram', 'fan loud', 'unresponsive', 'sluggish', 'hang'],
    playbookId: 'pb-sys-health',
    suggestedCommandsWin: ['tasklist', 'systeminfo'],
    suggestedCommandsUnix: ['uptime', 'df -h'],
    steps: [
      'Inspect top CPU and memory consumers (Windows Task Manager or macOS Activity Monitor) and close runaway browser tabs or stuck background apps.',
      'Check system uptime; if uptime exceeds 7 days, perform a full Restart (not Shut Down with Fast Startup) to apply pending kernel and driver updates.',
      'Verify at least 15% free disk space is available so OS virtual memory paging does not thrash.',
      'In Electron apps (Teams/Slack/VS Code), disable GPU Hardware Acceleration if freezes happen during screen sharing.',
    ],
    verifyStep: 'Verify idle CPU drops below 20% and memory usage stabilizes below 80%.',
  },
  {
    id: 'RB-DISK-06',
    category: 'System',
    title: 'Disk Full / Low Storage Space Warning',
    keywords: ['disk full', 'storage', 'low disk', 'no space', 'c drive full', 'hard drive full', 'out of space', 'temp files'],
    playbookId: 'pb-sys-health',
    suggestedCommandsWin: ['systeminfo'],
    suggestedCommandsUnix: ['df -h'],
    steps: [
      'Empty the Recycle Bin / Trash and clear Downloads of old installers (`.exe`, `.msi`, `.dmg`, `.zip`).',
      'Run OS Storage cleanup (Windows: Settings -> System -> Storage -> Temporary files; macOS: System Settings -> General -> Storage).',
      'Clear heavy application caches (Teams cache, Chrome cache, Docker unused images if applicable).',
      'Move large personal media or archives to corporate OneDrive/Google Drive with Files On-Demand enabled.',
    ],
    verifyStep: 'Confirm free disk space is back above 15-20% of drive capacity.',
  },
  {
    id: 'RB-PRINT-07',
    category: 'Software',
    title: 'Printer Offline or Stuck Print Queue',
    keywords: ['printer', 'print', 'spooler', 'printing', 'queue stuck', 'cannot print', 'offline printer'],
    suggestedCommandsWin: ['netstat -an'],
    suggestedCommandsUnix: ['uptime'],
    steps: [
      'Verify the workstation is on the corporate network (not Guest Wi-Fi) and the printer panel has no paper jam or toner alert.',
      'Open the OS Print Queue and cancel all stalled documents.',
      'Restart the Print Spooler service (Windows: Services -> Print Spooler -> Restart; macOS: System Settings -> Printers -> Reset printing system if queue stays wedged).',
      'Send a single-page test print from Notepad/TextEdit before retrying PDFs.',
    ],
    verifyStep: 'Confirm the test page prints cleanly and queue returns to 0 jobs.',
  },
  {
    id: 'RB-AV-08',
    category: 'Software',
    title: 'Microphone, Camera, or Audio Not Working in Teams / Skype / Zoom',
    keywords: ['microphone', 'mic', 'camera', 'webcam', 'audio', 'no sound', 'speaker', 'headset', 'bluetooth', 'teams call', 'zoom', 'skype audio'],
    suggestedCommandsWin: ['tasklist'],
    suggestedCommandsUnix: ['uptime'],
    steps: [
      'Verify OS privacy permissions allow your meeting app to access Microphone and Camera (Windows: Privacy & Security; macOS: Privacy & Security -> Camera/Microphone).',
      'In Teams/Skype/Zoom Device Settings, explicitly select your headset/mic instead of System Default and run a Test Call.',
      'Close other apps holding exclusive webcam/mic locks (browser tabs, OBS, second meeting client) and unplug/replug USB headsets.',
      'If using Bluetooth audio, disconnect and reconnect the headset so Hands-Free Audio Profile re-initializes.',
    ],
    verifyStep: 'Run an in-app test call and confirm both mic input meter and speaker playback register.',
  },
  {
    id: 'RB-DISP-09',
    category: 'Software',
    title: 'External Monitor Not Detected via USB-C Dock or HDMI',
    keywords: ['monitor', 'external display', 'second screen', 'usb-c dock', 'docking station', 'hdmi', 'black screen after sleep', 'display not detected'],
    suggestedCommandsWin: ['systeminfo'],
    suggestedCommandsUnix: ['uptime'],
    steps: [
      'Unplug the USB-C/Thunderbolt dock from both the laptop and wall power for 15 seconds (power-cycles the dock display controller), then reconnect.',
      'Press `Win + Ctrl + Shift + B` on Windows to reset the graphics driver cleanly without closing open apps (on macOS, Option-click Detect Displays in Display Settings).',
      'Open Display Settings and confirm display mode is set to Extend rather than PC screen only.',
      'Test the HDMI/DisplayPort cable directly in the laptop port to isolate cable vs dock faults.',
    ],
    verifyStep: 'Confirm external monitor wakes at native resolution.',
  },
  {
    id: 'RB-APP-10',
    category: 'Software',
    title: 'Desktop App Crashing, Blank Screen, or Corrupted Cache (Slack / Teams / Browser)',
    keywords: ['slack', 'teams', 'chrome', 'browser', 'crash', 'crashing', 'white screen', 'blank screen', 'cache', 'wont open', 'not opening', 'app freeze'],
    playbookId: 'pb-patch-audit',
    suggestedCommandsWin: ['tasklist'],
    suggestedCommandsUnix: ['uptime'],
    steps: [
      'Fully quit the application from the system tray and verify no stray background processes remain.',
      'Clear the app local cache directory (e.g. Teams/Slack cache folder or Chrome cached images & files) without deleting user documents.',
      'Disable Hardware Acceleration inside the app settings if crashes happen during video playback or screen sharing.',
      'Check for and install the latest app version so known crash fixes are applied.',
    ],
    verifyStep: 'Relaunch the application and confirm it loads normally without crashing.',
  },
  {
    id: 'RB-SYNC-11',
    category: 'Software',
    title: 'OneDrive, SharePoint, or Shared Network Drive Sync Error',
    keywords: ['onedrive', 'sharepoint', 'shared drive', 'network drive', 'smb', 'google drive', 'not syncing', 'sync error', 'mapped drive'],
    playbookId: 'pb-net-diag',
    suggestedCommandsWin: ['netstat -an', 'whoami'],
    suggestedCommandsUnix: ['df -h', 'whoami'],
    steps: [
      'Confirm VPN is connected if accessing an on-premises SMB/mapped network drive.',
      'Check the sync client icon for filename conflicts (unsupported characters or paths exceeding 255 characters) or paused sync.',
      'Pause syncing for 10 seconds and resume, or sign out and relink the corporate OneDrive/Drive account.',
      'Verify local disk has at least 5 GB free for staging sync deltas.',
    ],
    verifyStep: 'Confirm a small test file syncs and shows a green synced status.',
  },
  {
    id: 'RB-PATCH-12',
    category: 'System',
    title: 'OS Update or Software Patch Stuck Pending',
    keywords: ['windows update', 'macos update', 'patch', 'update stuck', 'software update', 'restart required', 'pending reboot'],
    playbookId: 'pb-patch-audit',
    suggestedCommandsWin: ['systeminfo'],
    suggestedCommandsUnix: ['uname -a', 'uptime'],
    steps: [
      'Check available disk space (OS feature updates typically require at least 15-20 GB free).',
      'Save open work and perform a full Restart so pending servicing stack updates can finalize.',
      'Run Check for Updates again after reboot and verify the update history shows Installed.',
    ],
    verifyStep: 'Confirm OS update status reports Up to Date with no failed error codes.',
  },
];

// Precompute local 128-dim embeddings for fast deterministic matching
const RUNBOOK_VECTORS = BUILTIN_IT_RUNBOOKS.map((rb) => ({
  runbook: rb,
  vector: computeLocalEmbedding(`${rb.title} ${rb.category} ${rb.keywords.join(' ')} ${rb.steps.join(' ')}`),
}));

export interface EscalationCheck {
  mustEscalate: boolean;
  reason?: string;
  priorityOverride?: 'High';
  categoryOverride?: string;
}

/**
 * Hard safety boundary: detects physical hardware faults, security incidents,
 * privileged access approvals, or explicit human requests that AI MUST NOT fake-resolve.
 */
export function checkHardEscalationBoundary(text: string): EscalationCheck {
  const lower = (text || '').toLowerCase();

  const securitySignals = [
    'ransomware',
    'phishing',
    'clicked a suspicious link',
    'suspicious email link',
    'security breach',
    'data breach',
    'malware',
    'virus',
    'trojan',
    'unauthorized login',
    'account hacked',
    'compromised',
    'stolen laptop',
    'lost laptop',
    'laptop was stolen',
    'bitlocker',
    'bitlocker recovery',
    'recovery key',
    'bios password',
  ];
  if (securitySignals.some((s) => lower.includes(s))) {
    return {
      mustEscalate: true,
      priorityOverride: 'High',
      categoryOverride: 'Security',
      reason: 'Potential security or lost/stolen device incident detected; immediate human SecOps/IT response required.',
    };
  }

  const hardwareSignals = [
    'broken screen',
    'cracked screen',
    'shattered',
    'water damage',
    'spilled coffee',
    'spilled water',
    'liquid spill',
    'swollen battery',
    'battery swollen',
    'smoking',
    'burning smell',
    'wont power on',
    "won't turn on",
    'dead motherboard',
    'broken hinge',
    'physical damage',
    'broken keyboard key',
    'replacement laptop',
  ];
  if (hardwareSignals.some((s) => lower.includes(s))) {
    return {
      mustEscalate: true,
      priorityOverride: 'High',
      categoryOverride: 'Hardware',
      reason: 'Physical hardware damage or replacement required; cannot be fixed remotely by software.',
    };
  }

  const privilegeSignals = [
    'admin rights',
    'local admin',
    'sudo access',
    'firewall port',
    'open port',
    'production database',
    'prod db access',
    'purchase license',
    'approve software purchase',
    'payroll access',
    'hr system access',
    'new employee onboarding laptop',
  ];
  if (privilegeSignals.some((s) => lower.includes(s))) {
    return {
      mustEscalate: true,
      categoryOverride: 'Access',
      reason: 'Requires human IT / manager privilege or procurement approval.',
    };
  }

  const explicitHumanSignals = [
    'speak to human',
    'talk to a human',
    'real person',
    'human agent',
    'escalate',
    'still not working',
    'did not work',
    "didn't work",
    'tried that already',
    'still broken',
  ];
  if (explicitHumanSignals.some((s) => lower.includes(s))) {
    return {
      mustEscalate: true,
      reason: 'User explicitly requested human IT escalation or reported prior steps did not resolve the issue.',
    };
  }

  return { mustEscalate: false };
}

export function matchBuiltinRunbook(query: string): {
  runbook: BuiltinRunbook;
  score: number;
  matchedKeywords: string[];
} | null {
  const lower = (query || '').toLowerCase();
  const queryVec = computeLocalEmbedding(query);

  let best: { runbook: BuiltinRunbook; score: number; matchedKeywords: string[] } | null = null;

  for (const entry of RUNBOOK_VECTORS) {
    const matchedKeywords = entry.runbook.keywords.filter((kw) => lower.includes(kw));
    const vecSim = cosineSimilarity(queryVec, entry.vector);
    // Combine keyword precision with vector similarity for high-signal scoring
    const kwBoost = Math.min(0.6, matchedKeywords.length * 0.24);
    const combined = Math.min(0.96, vecSim * 0.65 + kwBoost);

    if (!best || combined > best.score) {
      best = { runbook: entry.runbook, score: Number(combined.toFixed(3)), matchedKeywords };
    }
  }

  if (!best || (best.matchedKeywords.length === 0 && best.score < 0.42)) {
    return null;
  }
  return best;
}

export function formatRunbookResolution(
  runbook: BuiltinRunbook,
  platform = 'win32'
): string {
  const isWin = platform === 'win32' || platform === 'windows';
  const cmds = isWin ? runbook.suggestedCommandsWin : runbook.suggestedCommandsUnix;
  const numbered = runbook.steps.map((s, i) => `${i + 1}. ${s}`).join('\n');
  const cmdBlock =
    cmds.length > 0
      ? `\n\nAllowlisted diagnostics IT can run:\n${cmds.map((c) => `- \`${c}\``).join('\n')}`
      : '';
  return `**${runbook.title}** (${runbook.id})\n\n${numbered}\n\n**Verification:** ${runbook.verifyStep}${cmdBlock}\n\nReply "still not working" or "escalate" anytime to transfer directly to a human IT engineer.`;
}

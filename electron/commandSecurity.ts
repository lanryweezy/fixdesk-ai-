export interface ValidatedCommand {
  ok: true;
  executable: string;
  args: string[];
}

export interface RejectedCommand {
  ok: false;
  reason: string;
}

export type CommandValidationResult = ValidatedCommand | RejectedCommand;

const FORBIDDEN_PATTERNS = /[;&|><`$()%\^\r\n\0]/;

const PLATFORM_ALLOWLIST: Record<string, string[]> = {
  win32: [
    'ping',
    'ipconfig',
    'netstat',
    'whoami',
    'hostname',
    'systeminfo',
    'tasklist',
    'nslookup',
    'tracert',
  ],
  darwin: [
    'ping',
    'ifconfig',
    'netstat',
    'uptime',
    'whoami',
    'hostname',
    'df',
    'ps',
    'nslookup',
    'scutil',
    'sw_vers',
  ],
  linux: [
    'ping',
    'ifconfig',
    'ip',
    'netstat',
    'ss',
    'uptime',
    'whoami',
    'hostname',
    'df',
    'free',
    'ps',
    'nslookup',
    'uname',
    'systemctl',
    'journalctl',
  ],
};

export function getAllowedCommands(platform: string = process.platform): string[] {
  return PLATFORM_ALLOWLIST[platform] || PLATFORM_ALLOWLIST.linux;
}

export function parseAndValidateCommand(
  rawCommand: string,
  platform: string = process.platform
): CommandValidationResult {
  if (!rawCommand || typeof rawCommand !== 'string') {
    return { ok: false, reason: 'Empty command.' };
  }

  const trimmed = rawCommand.trim();
  if (!trimmed) {
    return { ok: false, reason: 'Empty command.' };
  }

  if (FORBIDDEN_PATTERNS.test(trimmed)) {
    return {
      ok: false,
      reason: 'Security policy violation: command contains forbidden shell metacharacters.',
    };
  }

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    return { ok: false, reason: 'Empty command.' };
  }

  const executable = tokens[0].toLowerCase();
  const args = tokens.slice(1);
  const allowed = getAllowedCommands(platform);

  if (!allowed.includes(executable)) {
    return {
      ok: false,
      reason: `Command '${executable}' is not in the ${platform} diagnostic allowlist.`,
    };
  }

  if (executable === 'systemctl' && args[0] !== 'status') {
    return {
      ok: false,
      reason: "Only read-only 'systemctl status <unit>' is permitted in the diagnostic shell.",
    };
  }

  // Prevent unbounded ping loops on Unix if no -c flag is supplied
  if (executable === 'ping' && platform !== 'win32' && !args.includes('-c')) {
    args.unshift('-c', '4');
  }

  return { ok: true, executable, args };
}

export function scrubPII(text: string): string {
  if (!text) return text;
  let scrubbed = text.replace(
    /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g,
    '[EMAIL_REDACTED]'
  );
  scrubbed = scrubbed.replace(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, '[IP_REDACTED]');
  scrubbed = scrubbed.replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[SSN_REDACTED]');
  scrubbed = scrubbed.replace(/AIza[0-9A-Za-z_-]{35}/g, '[API_KEY_REDACTED]');
  scrubbed = scrubbed.replace(/\bsk-(?:ant-)?[0-9A-Za-z_-]{16,}\b/g, '[API_KEY_REDACTED]');
  scrubbed = scrubbed.replace(
    /(password|secret|api_?key|token|auth)\s*[:=]\s*["']?[^"'\s]+["']?/gi,
    '$1=[REDACTED]'
  );
  return scrubbed;
}

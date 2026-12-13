import { describe, it, expect } from 'vitest';
import {
  getAllowedCommands,
  parseAndValidateCommand,
  scrubPII,
} from '../../electron/commandSecurity';

describe('Command Security & PII Scrubbing', () => {
  it('blocks shell metacharacters and command chaining', () => {
    expect(parseAndValidateCommand('ping 1.1.1.1; rm -rf /', 'linux').ok).toBe(false);
    expect(parseAndValidateCommand('whoami && calc.exe', 'win32').ok).toBe(false);
    expect(parseAndValidateCommand('ipconfig | findstr IPv4', 'win32').ok).toBe(false);
    expect(parseAndValidateCommand('ping $(whoami)', 'linux').ok).toBe(false);
    expect(parseAndValidateCommand('whoami\ncalc', 'win32').ok).toBe(false);
  });

  it('enforces platform-specific allowlists', () => {
    const winIpconfig = parseAndValidateCommand('ipconfig /all', 'win32');
    expect(winIpconfig.ok).toBe(true);
    if (winIpconfig.ok) {
      expect(winIpconfig.executable).toBe('ipconfig');
      expect(winIpconfig.args).toEqual(['/all']);
    }

    expect(parseAndValidateCommand('ipconfig /all', 'linux').ok).toBe(false);
    expect(parseAndValidateCommand('pkill chrome', 'linux').ok).toBe(false);
    expect(parseAndValidateCommand('systemctl restart sshd', 'linux').ok).toBe(false);
    expect(parseAndValidateCommand('systemctl status sshd', 'linux').ok).toBe(true);
  });

  it('adds bounded count flag to unix ping commands without -c', () => {
    const res = parseAndValidateCommand('ping 1.1.1.1', 'linux');
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.args).toEqual(['-c', '4', '1.1.1.1']);
    }
  });

  it('scrubs emails, IPs, API keys, and credential assignments', () => {
    const input =
      'User john.doe@acme.com at 192.168.1.42 failed with token=supersecret123 and AIzaSyA12345678901234567890123456789012';
    const scrubbed = scrubPII(input);
    expect(scrubbed).not.toContain('john.doe@acme.com');
    expect(scrubbed).not.toContain('192.168.1.42');
    expect(scrubbed).not.toContain('supersecret123');
    expect(scrubbed).not.toContain('AIzaSyA');
    expect(scrubbed).toContain('[EMAIL_REDACTED]');
    expect(scrubbed).toContain('[IP_REDACTED]');
    expect(scrubbed).toContain('token=[REDACTED]');
    expect(scrubbed).toContain('[API_KEY_REDACTED]');
  });

  it('returns non-empty command lists for Windows, macOS, and Linux', () => {
    expect(getAllowedCommands('win32').length).toBeGreaterThan(0);
    expect(getAllowedCommands('darwin').length).toBeGreaterThan(0);
    expect(getAllowedCommands('linux').length).toBeGreaterThan(0);
  });
});

export interface RemediationPlaybook {
  id: string;
  name: string;
  category: 'Network' | 'System' | 'Security' | 'Performance';
  description: string;
  risk: 'low' | 'medium';
  commandsByPlatform: Partial<Record<'win32' | 'darwin' | 'linux', string[]>>;
}

export const BUILTIN_PLAYBOOKS: RemediationPlaybook[] = [
  {
    id: 'pb-net-diag',
    name: 'Full Network & DNS Diagnostic',
    category: 'Network',
    description: 'Collects IP adapter configuration, active routing/sockets, DNS lookup, and ICMP reachability.',
    risk: 'low',
    commandsByPlatform: {
      win32: ['ipconfig /all', 'nslookup google.com', 'ping -n 4 1.1.1.1'],
      darwin: ['ifconfig', 'nslookup google.com', 'ping -c 4 1.1.1.1'],
      linux: ['ip addr', 'nslookup google.com', 'ping -c 4 1.1.1.1'],
    },
  },
  {
    id: 'pb-sys-health',
    name: 'System Uptime & Process Snapshot',
    category: 'Performance',
    description: 'Captures OS health, running processes, and storage/memory summary.',
    risk: 'low',
    commandsByPlatform: {
      win32: ['whoami', 'hostname', 'tasklist'],
      darwin: ['whoami', 'uptime', 'df -h', 'ps aux'],
      linux: ['whoami', 'uptime', 'free -m', 'df -h'],
    },
  },
  {
    id: 'pb-socket-audit',
    name: 'Active Network Sockets Check',
    category: 'Security',
    description: 'Lists listening ports and active TCP/UDP connections for VPN or firewall troubleshooting.',
    risk: 'low',
    commandsByPlatform: {
      win32: ['netstat -an'],
      darwin: ['netstat -nr'],
      linux: ['ss -tuln'],
    },
  },
  {
    id: 'pb-route-trace',
    name: 'Upstream Gateway Trace',
    category: 'Network',
    description: 'Checks route hops and DNS resolution to diagnose VPN split-tunnel or proxy drops.',
    risk: 'low',
    commandsByPlatform: {
      win32: ['nslookup cloudflare.com', 'ping -n 4 8.8.8.8'],
      darwin: ['scutil --dns', 'ping -c 4 8.8.8.8'],
      linux: ['nslookup cloudflare.com', 'ping -c 4 8.8.8.8'],
    },
  },
  {
    id: 'pb-patch-audit',
    name: 'OS Build & Patch Inventory Audit',
    category: 'System',
    description: 'Collects OS build version, installed hotfix summary, and host identity for patch compliance.',
    risk: 'low',
    commandsByPlatform: {
      win32: ['systeminfo'],
      darwin: ['sw_vers', 'uptime'],
      linux: ['uname -a', 'uptime', 'df -h'],
    },
  },
  {
    id: 'pb-dns-repair',
    name: 'DNS Cache Flush & Resolver Repair',
    category: 'Network',
    description: 'Flushes stale OS DNS cache entries and verifies external name resolution cleanly.',
    risk: 'low',
    commandsByPlatform: {
      win32: ['ipconfig /flushdns', 'nslookup google.com'],
      darwin: ['dscacheutil -flushcache', 'scutil --dns'],
      linux: ['resolvectl status', 'nslookup google.com'],
    },
  },
  {
    id: 'pb-printer-spooler',
    name: 'Print Spooler & Queue Check',
    category: 'System',
    description: 'Inspects OS print spooler service health and active print queues.',
    risk: 'low',
    commandsByPlatform: {
      win32: ['sc query spooler'],
      darwin: ['lpstat -p'],
      linux: ['lpstat -p'],
    },
  },
  {
    id: 'pb-software-inventory',
    name: 'Installed Software Inventory',
    category: 'System',
    description: 'Enumerates installed packages cleanly for troubleshooting version mismatches.',
    risk: 'low',
    commandsByPlatform: {
      win32: ['winget list'],
      darwin: ['brew list', 'sw_vers'],
      linux: ['uname -a', 'df -h'],
    },
  },
];

export function getPlaybookCommandsForPlatform(
  playbookId: string,
  platform: string
): { playbook: RemediationPlaybook; commands: string[] } | null {
  const playbook = BUILTIN_PLAYBOOKS.find((p) => p.id === playbookId);
  if (!playbook) return null;
  const key = (platform === 'win32' || platform === 'darwin' || platform === 'linux'
    ? platform
    : 'linux') as 'win32' | 'darwin' | 'linux';
  const commands = playbook.commandsByPlatform[key] || [];
  return { playbook, commands };
}


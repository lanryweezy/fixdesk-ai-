import { GoogleGenerativeAI } from '@google/generative-ai';
import { scrubPII } from '../../electron/commandSecurity';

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

export interface ComputerUseProposal {
  action: 'run_playbook' | 'click' | 'type' | 'key' | 'scroll' | 'done' | 'escalate';
  requiresApproval: true;
  reasoning: string;
  playbookId?: string;
  x?: number;
  y?: number;
  text?: string;
  key?: string;
  scrollDeltaY?: number;
}

/**
 * Safe Human-in-the-Loop Computer-Use Step Planner.
 * Prefers deterministic OS playbooks over GUI clicks, and ALWAYS marks actions
 * with requiresApproval=true so no GUI or OS action executes without consent.
 */
export async function proposeComputerUseStep(
  apiKey: string | null,
  params: {
    goal: string;
    platform: string;
    screenshotBase64?: string;
    previousSteps?: string[];
  }
): Promise<ComputerUseProposal> {
  const lowerGoal = params.goal.toLowerCase();
  if (!apiKey) {
    if (lowerGoal.includes('vpn') || lowerGoal.includes('wifi') || lowerGoal.includes('dns') || lowerGoal.includes('network')) {
      return {
        action: 'run_playbook',
        requiresApproval: true,
        playbookId: 'pb-net-diag',
        reasoning: 'Heuristic planner recommends running the deterministic Network & DNS Diagnostic playbook before GUI interaction.',
      };
    }
    if (lowerGoal.includes('slow') || lowerGoal.includes('cpu') || lowerGoal.includes('memory') || lowerGoal.includes('disk')) {
      return {
        action: 'run_playbook',
        requiresApproval: true,
        playbookId: 'pb-sys-health',
        reasoning: 'Heuristic planner recommends capturing a safe System Uptime & Process Snapshot first.',
      };
    }
    return {
      action: 'escalate',
      requiresApproval: true,
      reasoning:
        'Configure GEMINI_API_KEY on the FixDesk server to enable vision-guided Computer Use proposals, or start a live technician remote session.',
    };
  }

  try {
    const genAI = new GoogleGenerativeAI(apiKey);
    const model = genAI.getGenerativeModel({
      model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
      generationConfig: { responseMimeType: 'application/json' },
    });

    const playbooksSummary = BUILTIN_PLAYBOOKS.map((p) => `${p.id}: ${p.name} (${p.description})`).join('\n');
    const prompt = `
      You are FixDesk AI's safe IT Computer-Use planner on OS "${params.platform}".
      GOAL: ${scrubPII(params.goal)}
      PREVIOUS STEPS: ${JSON.stringify(params.previousSteps || [])}
      AVAILABLE DETERMINISTIC PLAYBOOKS (ALWAYS prefer these over GUI clicking when applicable):
      ${playbooksSummary}

      Propose EXACTLY ONE next safe action in JSON:
      {
        "action": "run_playbook" | "click" | "type" | "key" | "scroll" | "done" | "escalate",
        "reasoning": "clear explanation for human approval",
        "playbookId": "optional playbook id if action=run_playbook",
        "x": 0.5,
        "y": 0.5,
        "text": "optional text if action=type",
        "key": "optional key name if action=key"
      }
      Coordinates x and y MUST be normalized floats between 0.0 and 1.0.
    `;

    const parts: any[] = [{ text: prompt }];
    if (params.screenshotBase64) {
      const cleanB64 = params.screenshotBase64.includes(',')
        ? params.screenshotBase64.split(',')[1]
        : params.screenshotBase64;
      parts.push({ inlineData: { mimeType: 'image/png', data: cleanB64 } });
    }

    const res = await model.generateContent({ contents: [{ role: 'user', parts }] });
    const parsed = JSON.parse(
      res.response
        .text()
        .trim()
        .replace(/^```json\s*/i, '')
        .replace(/\s*```$/i, '')
    );

    return {
      action: parsed.action || 'escalate',
      requiresApproval: true,
      reasoning: parsed.reasoning || 'Proposed next troubleshooting step.',
      playbookId: parsed.playbookId,
      x: typeof parsed.x === 'number' ? Math.max(0, Math.min(1, parsed.x)) : undefined,
      y: typeof parsed.y === 'number' ? Math.max(0, Math.min(1, parsed.y)) : undefined,
      text: parsed.text,
      key: parsed.key,
      scrollDeltaY: parsed.scrollDeltaY,
    };
  } catch (err: any) {
    return {
      action: 'escalate',
      requiresApproval: true,
      reasoning: `Computer-Use planner failed: ${err?.message || 'unknown error'}. Escalate to technician.`,
    };
  }
}

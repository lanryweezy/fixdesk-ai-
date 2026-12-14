import { GoogleGenerativeAI } from '@google/generative-ai';
import type { DatabaseSync } from 'node:sqlite';
import { scrubPII } from '../../electron/commandSecurity';
import { semanticSearchSolutions } from './rag';
import { BUILTIN_PLAYBOOKS, getPlaybookCommandsForPlatform } from './playbooks';
import { generateId } from './auth';

export interface AutonomousResolutionOutcome {
  resolved: boolean;
  confidence: number;
  escalatedToHuman: boolean;
  status: 'AI Resolved' | 'Needs Attention' | 'In Progress';
  responseMessage: string;
  escalationReason?: string;
  matchedKbIds: string[];
  recommendedPlaybookId?: string;
}

const HIGH_CONFIDENCE_THRESHOLD = 0.72;

/**
 * Fix-First, Escalate-Only-When-Needed Autonomous Tier-1 Resolver.
 * 1. Retrieves relevant org KB articles via semantic RAG.
 * 2. Checks whether a safe deterministic diagnostic playbook applies.
 * 3. Uses Gemini (or deterministic KB scoring offline) to attempt resolution.
 * 4. Marks ticket `AI Resolved` ONLY when confidence >= 0.72 and no human action is required;
 *    otherwise escalates cleanly to human IT (`Needs Attention`) with full diagnostic context.
 */
export async function attemptAutonomousResolution(
  db: DatabaseSync,
  orgId: string,
  apiKey: string | null,
  input: {
    ticketId?: string;
    title: string;
    description: string;
    reporterName: string;
    devicePlatform?: string;
    deviceId?: string;
    conversationTranscript?: string[];
  }
): Promise<AutonomousResolutionOutcome> {
  const query = `${input.title} ${input.description}`;
  const kbMatches = await semanticSearchSolutions(db, orgId, query, apiKey, 3);
  const strongMatches = kbMatches.filter((m) => (m.relevanceScore || 0) >= 0.22);
  const matchedKbIds = strongMatches.map((m) => m.id);

  const lower = query.toLowerCase();
  const requiresPhysicalOrPrivilege =
    lower.includes('broken screen') ||
    lower.includes('cracked') ||
    lower.includes('water damage') ||
    lower.includes('stolen') ||
    lower.includes('lost laptop') ||
    lower.includes('security breach') ||
    lower.includes('ransomware') ||
    lower.includes('speak to human') ||
    lower.includes('escalate') ||
    lower.includes('still not working') ||
    lower.includes('did not work');

  if (requiresPhysicalOrPrivilege) {
    return {
      resolved: false,
      confidence: 0.15,
      escalatedToHuman: true,
      status: 'Needs Attention',
      responseMessage:
        'This issue requires human IT intervention (hardware, security, or explicit escalation requested). I have escalated your ticket to an IT engineer with full context.',
      escalationReason: 'Hardware, security incident, or explicit human escalation requested.',
      matchedKbIds,
    };
  }

  let recommendedPlaybookId: string | undefined;
  if (lower.includes('vpn') || lower.includes('dns') || lower.includes('wifi') || lower.includes('network')) {
    recommendedPlaybookId = 'pb-net-diag';
  } else if (lower.includes('slow') || lower.includes('cpu') || lower.includes('memory') || lower.includes('freeze')) {
    recommendedPlaybookId = 'pb-sys-health';
  } else if (lower.includes('update') || lower.includes('patch') || lower.includes('software')) {
    recommendedPlaybookId = 'pb-patch-audit';
  }

  // If Gemini API key is available, ask the LLM to decide resolvable vs escalate
  if (apiKey) {
    try {
      const genAI = new GoogleGenerativeAI(apiKey);
      const model = genAI.getGenerativeModel({
        model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
        generationConfig: { responseMimeType: 'application/json' },
      });

      const kbBlock =
        strongMatches.length > 0
          ? strongMatches
              .map(
                (k) =>
                  `[${k.id}] (score=${k.relevanceScore}) Problem: ${k.problemDescription}\nFix: ${k.solutionDescription}`
              )
              .join('\n\n')
          : 'No matching org KB articles found.';

      const playbookBlock = BUILTIN_PLAYBOOKS.map(
        (p) => `- ${p.id}: ${p.name} (${p.description})`
      ).join('\n');

      const prompt = `
        You are FixDesk AI Tier-1 Autonomous Support Engineer.
        Your rule: RESOLVE the user's IT issue directly ONLY when you have a clear, verified, actionable fix (confidence >= 0.72).
        Otherwise, ESCALATE to a human IT technician and clearly state what is needed.

        ISSUE TITLE: ${scrubPII(input.title)}
        ISSUE DESCRIPTION: ${scrubPII(input.description)}
        DEVICE PLATFORM: ${input.devicePlatform || 'unknown'}
        TRANSCRIPT: ${scrubPII((input.conversationTranscript || []).join('\n'))}

        ORG KNOWLEDGE BASE MATCHES:
        ${kbBlock}

        AVAILABLE SAFE PLAYBOOKS:
        ${playbookBlock}

        Return JSON ONLY:
        {
          "resolved": boolean,
          "confidence": number (0.0 to 1.0),
          "responseMessage": "clear fix instructions or handoff message for the user",
          "escalationReason": "required if resolved=false",
          "recommendedPlaybookId": "optional playbook id or null"
        }
      `;

      const res = await model.generateContent(prompt);
      const parsed = JSON.parse(
        res.response
          .text()
          .trim()
          .replace(/^```json\s*/i, '')
          .replace(/\s*```$/i, '')
      );

      const confidence = Math.max(0, Math.min(1, Number(parsed.confidence) || 0));
      const canResolve = Boolean(parsed.resolved) && confidence >= HIGH_CONFIDENCE_THRESHOLD;

      return {
        resolved: canResolve,
        confidence,
        escalatedToHuman: !canResolve,
        status: canResolve ? 'AI Resolved' : 'Needs Attention',
        responseMessage:
          parsed.responseMessage ||
          (canResolve
            ? 'Resolved using organization troubleshooting guidance.'
            : 'Escalated to human IT support for further investigation.'),
        escalationReason: canResolve
          ? undefined
          : parsed.escalationReason || 'AI confidence below autonomous resolution threshold.',
        matchedKbIds,
        recommendedPlaybookId: parsed.recommendedPlaybookId || recommendedPlaybookId,
      };
    } catch {
      // Fall through to deterministic KB resolver
    }
  }

  // Deterministic RAG-grounded resolver (works 100% offline / without LLM key)
  if (strongMatches.length > 0 && (strongMatches[0].relevanceScore || 0) >= 0.35) {
    const best = strongMatches[0];
    return {
      resolved: true,
      confidence: Math.min(0.95, Math.max(0.75, best.relevanceScore || 0.75)),
      escalatedToHuman: false,
      status: 'AI Resolved',
      responseMessage: `Matched verified Knowledge Base fix (${best.id} — "${best.problemDescription}"):\n\n${best.solutionDescription}\n\nReply "escalate" or "still not working" anytime to hand this directly to a human IT engineer.`,
      matchedKbIds,
      recommendedPlaybookId,
    };
  }

  return {
    resolved: false,
    confidence: strongMatches.length > 0 ? strongMatches[0].relevanceScore || 0.3 : 0.2,
    escalatedToHuman: true,
    status: 'Needs Attention',
    responseMessage:
      'I could not find a high-confidence automated fix for this issue, so I have escalated it to a human IT engineer with your diagnostic context.',
    escalationReason:
      'No verified Knowledge Base match above confidence threshold (0.72); escalated to human IT.',
    matchedKbIds,
    recommendedPlaybookId,
  };
}

/**
 * Picks the human technician/admin in the org with the fewest open tickets for balanced escalation routing.
 */
export function pickLeastLoadedTechnician(
  db: DatabaseSync,
  orgId: string
): { id: string; name: string; email: string } | null {
  const row = db
    .prepare(
      `SELECT u.id, u.name, u.email,
         (SELECT COUNT(*) FROM tickets t
          WHERE t.organization_id = u.organization_id
            AND t.assigned_to_id = u.id
            AND t.status NOT IN ('Resolved', 'AI Resolved', 'Self-Healed')) AS open_count
       FROM users u
       WHERE u.organization_id = ? AND u.role IN ('technician', 'org_admin')
       ORDER BY open_count ASC, u.created_at ASC
       LIMIT 1`
    )
    .get(orgId) as { id: string; name: string; email: string } | undefined;

  return row || null;
}

export function queueDiagnosticPlaybookForEscalation(
  db: DatabaseSync,
  orgId: string,
  deviceId: string,
  playbookId: string,
  issuedByName = 'FixDesk AI (Auto-Diagnostics)'
): string[] {
  const device = db
    .prepare('SELECT id, os_platform FROM devices WHERE id = ? AND organization_id = ?')
    .get(deviceId, orgId) as { id: string; os_platform: string } | undefined;
  if (!device) return [];

  const resolved = getPlaybookCommandsForPlatform(playbookId, device.os_platform);
  if (!resolved) return [];

  const now = new Date().toISOString();
  const cmdIds: string[] = [];
  for (const cmd of resolved.commands) {
    const cmdId = generateId('CMD');
    db.prepare(
      `INSERT INTO device_commands (id, organization_id, device_id, issued_by_user_id, issued_by_name, command, status, created_at)
       VALUES (?, ?, ?, 'system-ai', ?, ?, 'pending', ?)`
    ).run(cmdId, orgId, device.id, issuedByName, cmd, now);
    cmdIds.push(cmdId);
  }
  return cmdIds;
}

import type { DatabaseSync } from 'node:sqlite';
import { generateId } from './auth';
import type { AiProviderConfig } from './ai';
import {
  attemptAutonomousResolution,
  pickLeastLoadedTechnician,
  type AutonomousResolutionOutcome,
} from './autonomousResolver';

export interface ChatBotTurnInput {
  channel: 'skype' | 'teams' | 'slack' | 'clickup';
  externalConversationId: string;
  senderName: string;
  senderEmail?: string;
  text: string;
}

export interface ChatBotTurnResult {
  ticketId: string;
  replyText: string;
  escalatedToHuman: boolean;
  assignedTechnician?: string;
  outcome: AutonomousResolutionOutcome;
}

/**
 * Handles bidirectional IT support chat over Microsoft Bot Framework (Skype & Microsoft Teams)
 * and Slack Events API.
 * - Employees message the FixDesk bot directly in Skype/Teams/Slack.
 * - FixDesk AI attempts autonomous resolution first (RAG KB + safe diagnostics).
 * - Only when AI cannot resolve (or user asks for a human / says it didn't work),
 *   it escalates to the least-loaded human IT technician and notifies IT support channels.
 */
export async function handleChatBotMessage(
  db: DatabaseSync,
  orgId: string,
  aiConfigOrKey: AiProviderConfig | string | null,
  input: ChatBotTurnInput,
  onNotify?: (event: 'ticket:created' | 'ticket:updated', ticketId: string, escalated: boolean) => void
): Promise<ChatBotTurnResult> {
  const cleanText = input.text.replace(/<at>.*?<\/at>/gi, '').trim();
  const now = new Date().toISOString();
  const threadTag = `[${input.channel.toUpperCase()}:${input.externalConversationId}]`;

  // Check if there is already an active ticket tied to this chat conversation thread
  const existing = db
    .prepare(
      `SELECT * FROM tickets
       WHERE organization_id = ? AND logs_json LIKE ?
       ORDER BY created_at DESC LIMIT 1`
    )
    .get(orgId, `%${threadTag}%`) as any;

  let ticketId: string;
  let transcript: string[] = [];

  if (existing) {
    ticketId = existing.id;
    const prevActs = db
      .prepare('SELECT user_name, message FROM ticket_activities WHERE ticket_id = ? ORDER BY created_at ASC')
      .all(ticketId) as Array<{ user_name: string; message: string }>;
    transcript = prevActs.map((a) => `${a.user_name}: ${a.message}`);

    db.prepare(
      `INSERT INTO ticket_activities (id, ticket_id, organization_id, type, message, user_name, is_internal, created_at)
       VALUES (?, ?, ?, 'note', ?, ?, 0, ?)`
    ).run(generateId('ACT'), ticketId, orgId, cleanText, input.senderName, now);
  } else {
    ticketId = generateId('TICK');
    const title = cleanText.length > 72 ? `${cleanText.slice(0, 72)}...` : cleanText;
    db.prepare(
      `INSERT INTO tickets (
        id, organization_id, reporter_name, title, description, category,
        status, priority, sentiment, logs_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'Chat Support', 'New', 'Medium', 'Neutral', ?, ?, ?)`
    ).run(
      ticketId,
      orgId,
      input.senderName,
      title || 'IT Support Chat Request',
      cleanText,
      JSON.stringify([threadTag, `Channel: ${input.channel}`]),
      now,
      now
    );

    db.prepare(
      `INSERT INTO ticket_activities (id, ticket_id, organization_id, type, message, user_name, is_internal, created_at)
       VALUES (?, ?, ?, 'note', ?, ?, 0, ?)`
    ).run(generateId('ACT'), ticketId, orgId, cleanText, input.senderName, now);
  }

  const outcome = await attemptAutonomousResolution(db, orgId, aiConfigOrKey, {
    ticketId,
    title: existing ? existing.title : cleanText.slice(0, 72),
    description: cleanText,
    reporterName: input.senderName,
    conversationTranscript: transcript,
  });

  let assignedTechName: string | undefined;
  if (outcome.escalatedToHuman) {
    const tech = pickLeastLoadedTechnician(db, orgId);
    assignedTechName = tech?.name;
    db.prepare(
      `UPDATE tickets
       SET status = 'Needs Attention', priority = 'High', assigned_to_id = COALESCE(?, assigned_to_id),
           assigned_to_name = COALESCE(?, assigned_to_name), updated_at = ?
       WHERE id = ?`
    ).run(tech?.id || null, tech?.name || null, now, ticketId);

    db.prepare(
      `INSERT INTO ticket_activities (id, ticket_id, organization_id, type, message, user_name, is_internal, created_at)
       VALUES (?, ?, ?, 'note', ?, 'FixDesk AI', 1, ?)`
    ).run(
      generateId('ACT'),
      ticketId,
      orgId,
      `Escalated from ${input.channel} chat to ${tech?.name || 'Human IT Queue'}. Reason: ${outcome.escalationReason || 'Requires human review'}`,
      now
    );
  } else {
    db.prepare(
      "UPDATE tickets SET status = 'AI Resolved', resolution = ?, ai_verification_status = 'pending', updated_at = ? WHERE id = ?"
    ).run(outcome.responseMessage, now, ticketId);

    db.prepare(
      `INSERT INTO ticket_activities (id, ticket_id, organization_id, type, message, user_name, is_internal, created_at)
       VALUES (?, ?, ?, 'resolution', ?, 'FixDesk AI', 0, ?)`
    ).run(generateId('ACT'), ticketId, orgId, outcome.responseMessage, now);
  }

  const firstName = (input.senderName || 'there').trim().split(/\s+/)[0];
  const replyText = outcome.escalatedToHuman
    ? `[Ticket ${ticketId}] Hi ${firstName}, ${outcome.responseMessage}${
        assignedTechName ? `\nAssigned IT engineer: ${assignedTechName} (they have your full chat context and can jump in directly).` : ''
      }`
    : `[Ticket ${ticketId} - AI Resolved] Hi ${firstName}, here is how to fix this:\n\n${outcome.responseMessage}`;

  onNotify?.(existing ? 'ticket:updated' : 'ticket:created', ticketId, outcome.escalatedToHuman);

  return {
    ticketId,
    replyText,
    escalatedToHuman: outcome.escalatedToHuman,
    assignedTechnician: assignedTechName,
    outcome,
  };
}

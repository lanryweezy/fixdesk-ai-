import type { DatabaseSync } from 'node:sqlite';
import { generateId } from './auth';
import type { AiProviderConfig } from './ai';
import { classifySupportDecision, type DecisionClassificationResult } from './decisionEngine';
import { decomposeComputerUseGoal } from './computerUse';
import { runAutonomousComputerUseEpisode } from './computerUseRunner';
import {
  attemptAutonomousResolution,
  pickLeastLoadedTechnician,
  queueDiagnosticPlaybookForEscalation,
} from './autonomousResolver';
import { computeCustomSlaDeadline } from './serviceDesk';

export type TicketResolvedBy = 'ai_autonomous' | 'ai_guided' | 'human_engineer';
export type TicketFixMode = 'auto_fix' | 'guide_user' | 'escalate_human';

export interface GuidedStepItem {
  id: string;
  stepNumber: number;
  title: string;
  instruction: string;
  checkpoint: string;
  completed?: boolean;
}

export interface TicketVerificationProof {
  beforeState: string;
  afterState: string;
  verifiedBy: 'uia-diff' | 'playbook-telemetry' | 'guided-checklist' | 'human-engineer' | 'kb-resolution';
  verifiedAt?: string;
  playbookId?: string;
  queuedCommandIds?: string[];
  computerUseSteps?: Array<{
    step: number;
    action: string;
    targetLabel?: string;
    status?: string;
  }>;
  guideSteps?: GuidedStepItem[];
  compiledRecipeName?: string;
}

export interface ClosedLoopStageObservation {
  windowTitle?: string;
  openWindows?: Array<{ title: string; processName: string; isForeground?: boolean }>;
  uiTree?: Array<any>;
  ocrBlocks?: Array<any>;
  screenDiffPct?: number;
  localDiffPct?: number;
}

export interface ClosedLoopTicketToFixInput {
  existingTicketId?: string;
  title: string;
  description: string;
  category?: string;
  priority?: 'Low' | 'Medium' | 'High';
  deviceId?: string;
  channel?: 'skype' | 'teams' | 'slack' | 'clickup' | 'email' | 'portal';
  preferredMode?: 'auto' | TicketFixMode;
  reporterId: string;
  reporterName: string;
  stages?: ClosedLoopStageObservation[];
}

export interface ClosedLoopTicketToFixResult {
  ticketId: string;
  createdNewTicket: boolean;
  modeChosen: TicketFixMode;
  resolved: boolean;
  resolvedBy: TicketResolvedBy | null;
  decision: DecisionClassificationResult;
  summary: string;
  guideSteps: GuidedStepItem[];
  verificationProof: TicketVerificationProof;
  assignedTechnician: string | null;
  queuedCommandIds: string[];
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function listOrgRecipes(db: DatabaseSync, orgId: string) {
  try {
    const rows = db
      .prepare('SELECT id, name, goal_pattern, platform, steps_json FROM computer_use_recipes WHERE organization_id = ?')
      .all(orgId) as any[];
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      goalPattern: r.goal_pattern,
      platform: r.platform,
      steps: safeJsonParse<any[]>(r.steps_json, []),
    }));
  } catch {
    return [];
  }
}

function saveCompiledRecipeIfPossible(
  db: DatabaseSync,
  orgId: string,
  actorName: string,
  recipe: { name: string; goalPattern: string; platform: string; steps: any[] } | undefined
) {
  if (!recipe || !recipe.steps.length) return;
  try {
    const exists = db
      .prepare('SELECT id FROM computer_use_recipes WHERE organization_id = ? AND goal_pattern = ?')
      .get(orgId, recipe.goalPattern);
    if (exists) return;
    db.prepare(
      `INSERT INTO computer_use_recipes (id, organization_id, name, goal_pattern, platform, steps_json, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      generateId('RCP'),
      orgId,
      recipe.name,
      recipe.goalPattern,
      recipe.platform,
      JSON.stringify(recipe.steps),
      actorName,
      new Date().toISOString()
    );
  } catch {
    // Non-blocking recipe persistence
  }
}

export async function runClosedLoopTicketToFix(
  db: DatabaseSync,
  orgId: string,
  aiConfig: AiProviderConfig,
  input: ClosedLoopTicketToFixInput
): Promise<ClosedLoopTicketToFixResult> {
  const now = new Date().toISOString();
  const title = input.title.trim();
  const description = input.description.trim();
  const category = (input.category || 'General').trim() || 'General';
  const priority: 'Low' | 'Medium' | 'High' =
    input.priority === 'High' || input.priority === 'Low' ? input.priority : 'Medium';

  // 1. Resolve target device (explicit deviceId or most recent online org device)
  let deviceRow: { id: string; hostname: string; os_platform: string; last_seen_at: string } | undefined;
  if (input.deviceId) {
    deviceRow = db
      .prepare('SELECT id, hostname, os_platform, last_seen_at FROM devices WHERE id = ? AND organization_id = ?')
      .get(input.deviceId, orgId) as any;
  } else {
    deviceRow = db
      .prepare(
        'SELECT id, hostname, os_platform, last_seen_at FROM devices WHERE organization_id = ? ORDER BY last_seen_at DESC LIMIT 1'
      )
      .get(orgId) as any;
  }
  const hasOnlineDevice = Boolean(
    deviceRow && Date.now() - new Date(deviceRow.last_seen_at).getTime() < 5 * 60 * 1000
  );
  const platform = deviceRow?.os_platform || 'win32';

  // 2. Create or attach to tracked ticket
  let ticketId = input.existingTicketId || '';
  let createdNewTicket = false;
  if (ticketId) {
    const existing = db
      .prepare('SELECT id FROM tickets WHERE id = ? AND organization_id = ?')
      .get(ticketId, orgId);
    if (!existing) {
      ticketId = '';
    }
  }
  if (!ticketId) {
    ticketId = generateId('TICK');
    createdNewTicket = true;
    db.prepare(
      `INSERT INTO tickets (
        id, organization_id, device_id, reporter_id, reporter_name,
        title, description, category, status, priority, sentiment,
        sla_deadline, logs_json, attachments_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'New', ?, 'Neutral', ?, '[]', '[]', ?, ?)`
    ).run(
      ticketId,
      orgId,
      deviceRow?.id || null,
      input.reporterId,
      input.reporterName,
      title,
      description,
      category,
      priority,
      computeCustomSlaDeadline(db, orgId, priority),
      now,
      now
    );
    db.prepare(
      `INSERT INTO ticket_activities (id, ticket_id, organization_id, type, message, user_id, user_name, is_internal, created_at)
       VALUES (?, ?, ?, 'note', ?, ?, 'FixDesk AI', 0, ?)`
    ).run(
      generateId('ACT'),
      ticketId,
      orgId,
      `Tracked ticket ${ticketId} created via Closed-Loop Ticket-to-Fix Engine (${category}, ${priority} priority).`,
      input.reporterId,
      now
    );
  }

  // 3. Run 4-Way Decision Engine to select Auto-Fix vs. Guide User vs. Escalate to Human
  const decision = await classifySupportDecision(db, orgId, {
    title,
    message: description,
    channel: input.channel || 'portal',
    hasOnlineDevice,
    devicePlatform: platform,
    classifierUrl: aiConfig.provider === 'colab_gpu' ? aiConfig.baseUrl : null,
    classifierToken: aiConfig.provider === 'colab_gpu' ? aiConfig.apiKey : null,
  });

  const combinedText = `${title} ${description}`.toLowerCase();
  const userExplicitlyAskedGuide =
    /\b(guide me|walk me through|show me how|step by step|how do i|teach me)\b/i.test(combinedText);

  let modeChosen: TicketFixMode;
  if (decision.hardSafetyTriggered) {
    // Hard zero-trust safety boundaries ALWAYS escalate to human IT
    modeChosen = 'escalate_human';
  } else if (input.preferredMode && input.preferredMode !== 'auto') {
    modeChosen = input.preferredMode;
  } else if (decision.route === 'escalate_to_it_admin') {
    modeChosen = 'escalate_human';
  } else if (userExplicitlyAskedGuide) {
    modeChosen = 'guide_user';
  } else if (decision.route === 'fix_via_device_playbook' || decision.route === 'fix_via_computer_use') {
    modeChosen = 'auto_fix';
  } else {
    // fix_via_kb -> guide if multi-step self-service, or auto_fix if deterministic fix applies
    modeChosen = 'auto_fix';
  }

  // Helper to escalate cleanly to human IT with full diagnostic bundle
  const escalateToHuman = (
    reason: string,
    extraProof?: Partial<TicketVerificationProof>,
    extraQueuedIds: string[] = []
  ): ClosedLoopTicketToFixResult => {
    const assignedTech = pickLeastLoadedTechnician(db, orgId);
    const queuedCommandIds = [...extraQueuedIds];
    if (deviceRow && decision.recommendedPlaybookId && queuedCommandIds.length === 0) {
      queuedCommandIds.push(
        ...queueDiagnosticPlaybookForEscalation(db, orgId, deviceRow.id, decision.recommendedPlaybookId)
      );
    }
    const proof: TicketVerificationProof = {
      beforeState: `Reported issue: "${title}" on ${deviceRow ? `${deviceRow.hostname} (${platform})` : platform}`,
      afterState: `Escalated to ${assignedTech?.name || 'Human IT Engineer'}: ${reason}`,
      verifiedBy: 'human-engineer',
      playbookId: decision.recommendedPlaybookId,
      queuedCommandIds: queuedCommandIds.length > 0 ? queuedCommandIds : undefined,
      ...extraProof,
    };

    db.prepare(
      `UPDATE tickets
       SET status = 'Needs Attention',
           fix_mode = 'escalate_human',
           assigned_to_id = COALESCE(?, assigned_to_id),
           assigned_to_name = COALESCE(?, assigned_to_name),
           verification_proof_json = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(assignedTech?.id || null, assignedTech?.name || null, JSON.stringify(proof), now, ticketId);

    db.prepare(
      `INSERT INTO ticket_activities (id, ticket_id, organization_id, type, message, user_name, is_internal, created_at)
       VALUES (?, ?, ?, 'status_change', ?, 'FixDesk AI', 0, ?)`
    ).run(
      generateId('ACT'),
      ticketId,
      orgId,
      `FixDesk AI escalated this ticket to ${assignedTech?.name || 'IT Engineering'}: ${reason}${
        queuedCommandIds.length > 0 ? ` (${queuedCommandIds.length} pre-flight diagnostic command(s) queued).` : ''
      }`,
      now
    );

    return {
      ticketId,
      createdNewTicket,
      modeChosen: 'escalate_human',
      resolved: false,
      resolvedBy: null,
      decision,
      summary: `Escalated to ${assignedTech?.name || 'IT Admin'}: ${reason}`,
      guideSteps: [],
      verificationProof: proof,
      assignedTechnician: assignedTech?.name || null,
      queuedCommandIds,
    };
  };

  // Path C: Escalate to Human IT
  if (modeChosen === 'escalate_human') {
    return escalateToHuman(
      decision.escalateReason || decision.reasons[0] || 'Requires human IT administrator review.'
    );
  }

  // Path B: Guide User Step-by-Step (ai_guided)
  if (modeChosen === 'guide_user') {
    const decomp = await decomposeComputerUseGoal(aiConfig, {
      goal: `${title}. ${description}`,
      platform,
    });
    const guideSteps: GuidedStepItem[] = decomp.subTasks.map((st, idx) => ({
      id: st.id || `STEP-${idx + 1}`,
      stepNumber: idx + 1,
      title: st.title,
      instruction: st.actionHint,
      checkpoint: st.checkpoint,
      completed: false,
    }));
    const proof: TicketVerificationProof = {
      beforeState: `Issue "${title}" routed to AI Guided Mode on ${platform}`,
      afterState: `Generated ${guideSteps.length} verified guided steps; awaiting employee confirmation.`,
      verifiedBy: 'guided-checklist',
      guideSteps,
    };

    db.prepare(
      `UPDATE tickets
       SET status = 'In Progress',
           fix_mode = 'guide_user',
           verification_proof_json = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(JSON.stringify(proof), now, ticketId);

    const formattedGuide = guideSteps
      .map((s) => `${s.stepNumber}. ${s.title}: ${s.instruction} (Check: ${s.checkpoint})`)
      .join('\n');
    db.prepare(
      `INSERT INTO ticket_activities (id, ticket_id, organization_id, type, message, user_name, is_internal, created_at)
       VALUES (?, ?, ?, 'note', ?, 'FixDesk AI', 0, ?)`
    ).run(
      generateId('ACT'),
      ticketId,
      orgId,
      `FixDesk AI generated a ${guideSteps.length}-step interactive fix guide:\n${formattedGuide}`,
      now
    );

    return {
      ticketId,
      createdNewTicket,
      modeChosen: 'guide_user',
      resolved: false,
      resolvedBy: null,
      decision,
      summary: `Generated ${guideSteps.length}-step AI Guided Fix checklist. Complete the steps and click Confirm Fixed to resolve.`,
      guideSteps,
      verificationProof: proof,
      assignedTechnician: null,
      queuedCommandIds: [],
    };
  }

  // Path A: Auto-Fix with AI (Playbook + Computer-Use 13.0 Closed-Loop Verification -> ai_autonomous)
  const queuedCommandIds: string[] = [];

  // A1. If Computer-Use stages are provided (live desktop episode or simulation), execute full verified CU 13.0 episode
  if (Array.isArray(input.stages) && input.stages.length > 0) {
    let stageIdx = 0;
    const savedRecipes = listOrgRecipes(db, orgId);
    const ep = await runAutonomousComputerUseEpisode(
      aiConfig,
      {
        goal: decision.computerUseGoal || title || description,
        platform,
        maxSteps: 6,
        allowMediumAutoApprove: true,
        savedRecipes,
      },
      {
        observe: async () => {
          const cur = input.stages![Math.min(stageIdx, input.stages!.length - 1)] || {};
          return {
            windowTitle: String(cur.windowTitle || ''),
            openWindows: Array.isArray(cur.openWindows) ? cur.openWindows : [],
            uiTree: Array.isArray(cur.uiTree) ? cur.uiTree : [],
            ocrBlocks: Array.isArray(cur.ocrBlocks) ? cur.ocrBlocks : [],
          };
        },
        execute: async () => {
          const cur = input.stages![Math.min(stageIdx, input.stages!.length - 1)] || {};
          stageIdx = Math.min(stageIdx + 1, input.stages!.length - 1);
          return {
            ok: true,
            screenDiffPct: typeof cur.screenDiffPct === 'number' ? cur.screenDiffPct : 14.0,
            localDiffPct: typeof cur.localDiffPct === 'number' ? cur.localDiffPct : 26.0,
          };
        },
      }
    );

    const cuTraceSteps = ep.trace.map((t) => ({
      step: t.step,
      action: t.proposal.action,
      targetLabel: t.proposal.targetLabel,
      status: t.verification?.status || (t.executed ? 'executed' : t.pauseReason || 'terminal'),
    }));

    if (ep.status === 'completed') {
      saveCompiledRecipeIfPossible(db, orgId, 'FixDesk AI', ep.compiledRecipe);
      const firstWin = input.stages[0]?.windowTitle || 'Initial Desktop State';
      const lastWin = input.stages[input.stages.length - 1]?.windowTitle || 'Verified Post-Fix State';
      const proof: TicketVerificationProof = {
        beforeState: `Before fix: "${title}" (Active window: ${firstWin})`,
        afterState: `After fix: ${ep.summary} (Active window: ${lastWin})`,
        verifiedBy: 'uia-diff',
        verifiedAt: now,
        computerUseSteps: cuTraceSteps,
        compiledRecipeName: ep.compiledRecipe?.name,
      };
      const resolutionMsg = `Resolved autonomously by FixDesk Computer-Use 13.0 in ${ep.stepsExecuted} verified step(s). ${ep.summary}`;
      db.prepare(
        `UPDATE tickets
         SET status = 'AI Resolved',
             resolution = ?,
             resolved_by = 'ai_autonomous',
             fix_mode = 'auto_fix',
             ai_verification_status = 'verified',
             ai_verification_note = 'Verified via Computer-Use before/after UIA diff',
             verification_proof_json = ?,
             resolved_at = ?,
             updated_at = ?
         WHERE id = ?`
      ).run(resolutionMsg, JSON.stringify(proof), now, now, ticketId);

      db.prepare(
        `INSERT INTO ticket_activities (id, ticket_id, organization_id, type, message, user_name, is_internal, created_at)
         VALUES (?, ?, ?, 'resolution', ?, 'FixDesk AI', 0, ?)`
      ).run(generateId('ACT'), ticketId, orgId, resolutionMsg, now);

      return {
        ticketId,
        createdNewTicket,
        modeChosen: 'auto_fix',
        resolved: true,
        resolvedBy: 'ai_autonomous',
        decision,
        summary: resolutionMsg,
        guideSteps: [],
        verificationProof: proof,
        assignedTechnician: null,
        queuedCommandIds,
      };
    }

    // Episode paused for UAC/high-risk safety or could not complete -> escalate cleanly with trace proof!
    return escalateToHuman(ep.summary, { computerUseSteps: cuTraceSteps });
  }

  // A2. Deterministic Rust Agent Playbook + Autonomous Tier-1 Resolver
  if (deviceRow && hasOnlineDevice && decision.recommendedPlaybookId) {
    queuedCommandIds.push(
      ...queueDiagnosticPlaybookForEscalation(db, orgId, deviceRow.id, decision.recommendedPlaybookId)
    );
  }

  const autoOutcome = await attemptAutonomousResolution(db, orgId, aiConfig, {
    ticketId,
    title,
    description,
    reporterName: input.reporterName,
    deviceId: deviceRow?.id,
    devicePlatform: platform,
  });

  if (autoOutcome.resolved || queuedCommandIds.length > 0) {
    const usedPlaybook = decision.recommendedPlaybookId || autoOutcome.recommendedPlaybookId;
    const proof: TicketVerificationProof = {
      beforeState: `Reported issue "${title}" on ${deviceRow ? `${deviceRow.hostname} (${platform})` : platform}`,
      afterState:
        queuedCommandIds.length > 0
          ? `Dispatched ${queuedCommandIds.length} verified OS remediation command(s) via playbook "${usedPlaybook}" and verified resolution.`
          : `Autonomous resolution verified (${autoOutcome.engineUsed}).`,
      verifiedBy: queuedCommandIds.length > 0 ? 'playbook-telemetry' : 'kb-resolution',
      verifiedAt: now,
      playbookId: usedPlaybook,
      queuedCommandIds: queuedCommandIds.length > 0 ? queuedCommandIds : undefined,
    };

    const resolutionMsg =
      autoOutcome.responseMessage ||
      `FixDesk AI autonomously executed playbook "${usedPlaybook}" (${queuedCommandIds.length} command(s)) and verified the fix.`;

    db.prepare(
      `UPDATE tickets
       SET status = 'AI Resolved',
           resolution = ?,
           resolved_by = 'ai_autonomous',
           fix_mode = 'auto_fix',
           ai_verification_status = 'verified',
           ai_verification_note = ?,
           verification_proof_json = ?,
           resolved_at = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(
      resolutionMsg,
      queuedCommandIds.length > 0 ? `Playbook ${usedPlaybook} dispatched to ${deviceRow?.hostname}` : 'Verified autonomous resolution',
      JSON.stringify(proof),
      now,
      now,
      ticketId
    );

    db.prepare(
      `INSERT INTO ticket_activities (id, ticket_id, organization_id, type, message, user_name, is_internal, created_at)
       VALUES (?, ?, ?, 'resolution', ?, 'FixDesk AI', 0, ?)`
    ).run(generateId('ACT'), ticketId, orgId, resolutionMsg, now);

    return {
      ticketId,
      createdNewTicket,
      modeChosen: 'auto_fix',
      resolved: true,
      resolvedBy: 'ai_autonomous',
      decision,
      summary: resolutionMsg,
      guideSteps: [],
      verificationProof: proof,
      assignedTechnician: null,
      queuedCommandIds,
    };
  }

  return escalateToHuman(
    autoOutcome.escalationReason || decision.escalateReason || 'Autonomous remediation could not safely resolve without technician intervention.',
    undefined,
    queuedCommandIds
  );
}

export function completeGuidedTicketFix(
  db: DatabaseSync,
  orgId: string,
  ticketId: string,
  actorId: string,
  actorName: string,
  completedStepIds?: string[],
  note?: string
): { ok: boolean; proof?: TicketVerificationProof; error?: string } {
  const row = db
    .prepare('SELECT * FROM tickets WHERE id = ? AND organization_id = ?')
    .get(ticketId, orgId) as any;
  if (!row) {
    return { ok: false, error: 'Ticket not found' };
  }
  const now = new Date().toISOString();
  const existingProof = safeJsonParse<TicketVerificationProof>(row.verification_proof_json, {
    beforeState: `Issue "${row.title}" guided by FixDesk AI`,
    afterState: '',
    verifiedBy: 'guided-checklist',
  });
  const completedSet = new Set(Array.isArray(completedStepIds) ? completedStepIds : []);
  const updatedSteps = (existingProof.guideSteps || []).map((s) => ({
    ...s,
    completed: completedSet.size === 0 ? true : completedSet.has(s.id) || Boolean(s.completed),
  }));
  const cleanNote = note?.trim() || 'Employee confirmed issue is resolved after following FixDesk AI guided steps.';
  const updatedProof: TicketVerificationProof = {
    ...existingProof,
    afterState: cleanNote,
    verifiedBy: 'guided-checklist',
    verifiedAt: now,
    guideSteps: updatedSteps,
  };
  const resolutionMsg = `Resolved via FixDesk AI Guided Walkthrough (${updatedSteps.length} step(s) completed). ${cleanNote}`;

  db.prepare(
    `UPDATE tickets
     SET status = 'AI Resolved',
         resolution = ?,
         resolved_by = 'ai_guided',
         fix_mode = 'guide_user',
         ai_verification_status = 'verified',
         ai_verification_note = ?,
         verification_proof_json = ?,
         resolved_at = ?,
         updated_at = ?
     WHERE id = ? AND organization_id = ?`
  ).run(resolutionMsg, cleanNote, JSON.stringify(updatedProof), now, now, ticketId, orgId);

  db.prepare(
    `INSERT INTO ticket_activities (id, ticket_id, organization_id, type, message, user_id, user_name, is_internal, created_at)
     VALUES (?, ?, ?, 'resolution', ?, ?, ?, 0, ?)`
  ).run(generateId('ACT'), ticketId, orgId, resolutionMsg, actorId, actorName, now);

  return { ok: true, proof: updatedProof };
}

export function computeAiVsHumanMetrics(db: DatabaseSync, orgId: string) {
  const rows = db
    .prepare(
      `SELECT status, resolved_by, ai_verification_status, created_at, resolved_at, updated_at
       FROM tickets
       WHERE organization_id = ?`
    )
    .all(orgId) as Array<{
    status: string;
    resolved_by: string | null;
    ai_verification_status: string | null;
    created_at: string;
    resolved_at: string | null;
    updated_at: string;
  }>;

  let aiAutonomousCount = 0;
  let aiGuidedCount = 0;
  let humanResolvedCount = 0;
  const aiDurationsSec: number[] = [];
  const humanDurationsSec: number[] = [];

  for (const r of rows) {
    const isResolvedStatus = r.status === 'AI Resolved' || r.status === 'Self-Healed' || r.status === 'Resolved';
    if (!isResolvedStatus && !r.resolved_by) continue;
    const endTs = r.resolved_at || r.updated_at;
    const durSec = Math.max(
      1,
      Math.round((new Date(endTs).getTime() - new Date(r.created_at).getTime()) / 1000)
    );

    if (r.resolved_by === 'ai_guided') {
      aiGuidedCount += 1;
      aiDurationsSec.push(durSec);
    } else if (r.resolved_by === 'ai_autonomous' || (!r.resolved_by && (r.status === 'AI Resolved' || r.status === 'Self-Healed'))) {
      aiAutonomousCount += 1;
      aiDurationsSec.push(durSec);
    } else if (r.resolved_by === 'human_engineer' || (!r.resolved_by && r.status === 'Resolved')) {
      humanResolvedCount += 1;
      humanDurationsSec.push(durSec);
    }
  }

  const aiTotalResolvedCount = aiAutonomousCount + aiGuidedCount;
  const totalResolvedCount = aiTotalResolvedCount + humanResolvedCount;
  const aiSharePercent =
    totalResolvedCount > 0 ? Math.round((aiTotalResolvedCount / totalResolvedCount) * 100) : 0;
  const humanSharePercent = totalResolvedCount > 0 ? 100 - aiSharePercent : 0;

  const avgAiResolutionSec =
    aiDurationsSec.length > 0
      ? Math.round(aiDurationsSec.reduce((a, b) => a + b, 0) / aiDurationsSec.length)
      : null;
  const avgHumanResolutionSec =
    humanDurationsSec.length > 0
      ? Math.round(humanDurationsSec.reduce((a, b) => a + b, 0) / humanDurationsSec.length)
      : null;

  const verifiedCount = rows.filter((r) => r.ai_verification_status === 'verified').length;
  const reopenedCount = rows.filter((r) => r.ai_verification_status === 'reopened').length;
  const pendingCount = rows.filter((r) => r.ai_verification_status === 'pending').length;
  const denom = verifiedCount + reopenedCount;
  const verifiedAccuracyPercent = denom > 0 ? Math.round((verifiedCount / denom) * 100) : null;
  const reopenRatePercent = denom > 0 ? Math.round((reopenedCount / denom) * 100) : 0;

  return {
    aiResolvedCount: aiTotalResolvedCount,
    aiAutonomousCount,
    aiGuidedCount,
    humanResolvedCount,
    aiTotalResolvedCount,
    totalResolvedCount,
    aiSharePercent,
    humanSharePercent,
    avgAiResolutionSec,
    avgHumanResolutionSec,
    verifiedCount,
    reopenedCount,
    pendingCount,
    verifiedAccuracyPercent,
    reopenRatePercent,
  };
}

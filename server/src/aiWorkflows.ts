import type { DatabaseSync } from 'node:sqlite';
import { generateId } from './auth';
import { indexSolutionEmbedding } from './rag';

export interface ComputerUseRecipe {
  id: string;
  name: string;
  goalPattern: string;
  platform: string;
  steps: Array<{
    type: string;
    label?: string;
    x?: number;
    y?: number;
    key?: string;
    text?: string;
  }>;
  successCount: number;
  createdBy: string;
  createdAt: string;
}

export function ensureAiWorkflowTables(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS computer_use_recipes (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      name TEXT NOT NULL,
      goal_pattern TEXT NOT NULL,
      platform TEXT NOT NULL DEFAULT 'win32',
      steps_json TEXT NOT NULL DEFAULT '[]',
      success_count INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_cu_recipes_org ON computer_use_recipes(organization_id);
  `);
}

export function createComputerUseRecipe(
  db: DatabaseSync,
  orgId: string,
  input: {
    name: string;
    goalPattern: string;
    platform?: string;
    steps: Array<Record<string, any>>;
    createdBy: string;
  }
): ComputerUseRecipe {
  const id = generateId('RCP');
  const now = new Date().toISOString();
  const normalizedSteps = (input.steps || []).slice(0, 50).map((s, idx) => ({
    type: String(s.type || 'click'),
    label: s.label ? String(s.label) : `Step ${idx + 1}`,
    x: typeof s.x === 'number' ? Number(s.x.toFixed(4)) : typeof s.payload?.x === 'number' ? Number(s.payload.x.toFixed(4)) : undefined,
    y: typeof s.y === 'number' ? Number(s.y.toFixed(4)) : typeof s.payload?.y === 'number' ? Number(s.payload.y.toFixed(4)) : undefined,
    key: s.key || s.payload?.key,
    text: s.text || s.payload?.text,
  }));

  db.prepare(
    `INSERT INTO computer_use_recipes (
      id, organization_id, name, goal_pattern, platform, steps_json, success_count, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`
  ).run(
    id,
    orgId,
    input.name.trim(),
    input.goalPattern.trim(),
    input.platform || 'win32',
    JSON.stringify(normalizedSteps),
    input.createdBy,
    now
  );

  return {
    id,
    name: input.name.trim(),
    goalPattern: input.goalPattern.trim(),
    platform: input.platform || 'win32',
    steps: normalizedSteps,
    successCount: 0,
    createdBy: input.createdBy,
    createdAt: now,
  };
}

export function listComputerUseRecipes(db: DatabaseSync, orgId: string): ComputerUseRecipe[] {
  const rows = db
    .prepare('SELECT * FROM computer_use_recipes WHERE organization_id = ? ORDER BY created_at DESC')
    .all(orgId) as any[];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    goalPattern: r.goal_pattern,
    platform: r.platform,
    steps: JSON.parse(r.steps_json || '[]'),
    successCount: r.success_count,
    createdBy: r.created_by,
    createdAt: r.created_at,
  }));
}

/**
 * Automated Ticket Deflection Analytics & Executive ROI Calculator (Item #16).
 */
export function computeOrgRoiMetrics(
  db: DatabaseSync,
  orgId: string,
  options?: { minutesPerTicket?: number; hourlyItCostUsd?: number }
) {
  const minutesPerTicket = Math.max(5, Math.min(180, options?.minutesPerTicket ?? 28));
  const hourlyItCostUsd = Math.max(10, Math.min(500, options?.hourlyItCostUsd ?? 65));

  const allTickets = db
    .prepare('SELECT status, ai_verification_status, created_at FROM tickets WHERE organization_id = ?')
    .all(orgId) as Array<{ status: string; ai_verification_status: string | null; created_at: string }>;

  const totalTickets = allTickets.length;
  const aiResolvedTickets = allTickets.filter(
    (t) => t.status === 'AI Resolved' || t.status === 'Self-Healed'
  ).length;
  const verifiedAiTickets = allTickets.filter((t) => t.ai_verification_status === 'verified').length;
  const deflectionRatePercent =
    totalTickets > 0 ? Math.round((aiResolvedTickets / totalTickets) * 100) : 0;

  const hoursSaved = Number(((aiResolvedTickets * minutesPerTicket) / 60).toFixed(1));
  const costSavedUsd = Math.round(hoursSaved * hourlyItCostUsd);
  const projectedAnnualSavingsUsd = costSavedUsd * 12;

  return {
    totalTickets,
    aiResolvedTickets,
    verifiedAiTickets,
    deflectionRatePercent,
    hoursSaved,
    costSavedUsd,
    projectedAnnualSavingsUsd,
    assumptions: { minutesPerTicket, hourlyItCostUsd },
  };
}

/**
 * Document / SOP Ingestion into Semantic RAG Knowledge Base (Item #18).
 * Splits uploaded Markdown / Text / extracted PDF or Confluence SOPs into clean section chunks
 * and indexes each chunk into the org's vector RAG table.
 */
export async function ingestSopDocument(
  db: DatabaseSync,
  orgId: string,
  embedApiKey: string | null,
  params: {
    title: string;
    content: string;
    tags?: string[];
  }
): Promise<{ documentTitle: string; chunksCreated: number; solutionIds: string[] }> {
  const cleanTitle = params.title.trim() || 'IT SOP Document';
  const raw = (params.content || '').replace(/\r\n/g, '\n').trim();
  if (!raw) {
    throw new Error('Document content is empty.');
  }

  // Split by Markdown headings or double newlines, then pack into ~750-char chunks
  const paragraphs = raw
    .split(/\n(?=#{1,3}\s)|\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 20);

  const chunks: Array<{ heading: string; body: string }> = [];
  let currentHeading = cleanTitle;
  let buffer = '';

  const flush = () => {
    const trimmed = buffer.trim();
    if (trimmed.length >= 25) {
      chunks.push({ heading: currentHeading, body: trimmed });
    }
    buffer = '';
  };

  for (const para of paragraphs) {
    const headingMatch = para.match(/^#{1,3}\s+(.+)/);
    if (headingMatch) {
      flush();
      currentHeading = `${cleanTitle} — ${headingMatch[1].trim().slice(0, 80)}`;
      const rest = para.replace(/^#{1,3}\s+.+\n?/, '').trim();
      if (rest) buffer = rest;
      continue;
    }
    if ((buffer + '\n\n' + para).length > 850 && buffer.length > 0) {
      flush();
    }
    buffer = buffer ? `${buffer}\n\n${para}` : para;
  }
  flush();

  if (chunks.length === 0) {
    chunks.push({ heading: cleanTitle, body: raw.slice(0, 1200) });
  }

  const now = new Date().toISOString();
  const baseTags = Array.from(
    new Set(['SOP', ...(params.tags || []).map((t) => String(t).trim()).filter(Boolean)])
  );
  const solutionIds: string[] = [];

  for (let i = 0; i < chunks.slice(0, 40).length; i++) {
    const ch = chunks[i];
    const id = generateId('SOL');
    const problemDesc =
      chunks.length > 1 ? `${ch.heading} (Part ${i + 1}/${chunks.length})` : ch.heading;
    db.prepare(
      `INSERT INTO solutions (
        id, organization_id, source_ticket_id, problem_description, solution_description,
        tags_json, actions_json, executable_actions_json, created_at
      ) VALUES (?, ?, NULL, ?, ?, ?, '[]', '[]', ?)`
    ).run(id, orgId, problemDesc, ch.body, JSON.stringify(baseTags), now);

    await indexSolutionEmbedding(
      db,
      orgId,
      id,
      `${problemDesc} ${ch.body} ${baseTags.join(' ')}`,
      embedApiKey
    );
    solutionIds.push(id);
  }

  return {
    documentTitle: cleanTitle,
    chunksCreated: solutionIds.length,
    solutionIds,
  };
}

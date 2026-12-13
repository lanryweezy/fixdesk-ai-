import { GoogleGenerativeAI } from '@google/generative-ai';
import type { DatabaseSync } from 'node:sqlite';

const LOCAL_DIM = 128;

function fnv1aHash(str: string): number {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash);
}

/**
 * Deterministic local character-trigram + word-token hashed embedding vector.
 * Works 100% offline with zero external API keys, providing fast semantic-like similarity
 * when Gemini embeddings are not configured.
 */
export function computeLocalEmbedding(text: string): number[] {
  const vec = new Array<number>(LOCAL_DIM).fill(0);
  const normalized = (text || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').trim();
  if (!normalized) return vec;

  const words = normalized.split(/\s+/).filter((w) => w.length > 1);
  for (const word of words) {
    vec[fnv1aHash(`w:${word}`) % LOCAL_DIM] += 2.0;
    for (let i = 0; i <= word.length - 3; i++) {
      const tri = word.slice(i, i + 3);
      vec[fnv1aHash(`t:${tri}`) % LOCAL_DIM] += 0.5;
    }
  }

  const norm = Math.sqrt(vec.reduce((acc, v) => acc + v * v, 0));
  return norm > 0 ? vec.map((v) => v / norm) : vec;
}

export async function computeEmbedding(
  text: string,
  apiKey: string | null
): Promise<{ provider: 'gemini' | 'local'; vector: number[] }> {
  if (apiKey) {
    try {
      const genAI = new GoogleGenerativeAI(apiKey);
      const model = genAI.getGenerativeModel({ model: 'text-embedding-004' });
      const res = await model.embedContent(text.slice(0, 8000));
      if (res.embedding?.values?.length) {
        return { provider: 'gemini', vector: res.embedding.values };
      }
    } catch {
      // Fall back cleanly to local embeddings
    }
  }
  return { provider: 'local', vector: computeLocalEmbedding(text) };
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  const denom = Math.sqrt(magA) * Math.sqrt(magB);
  return denom > 0 ? dot / denom : 0;
}

export function ensureRagTable(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS solution_embeddings (
      solution_id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      vector_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (solution_id) REFERENCES solutions(id) ON DELETE CASCADE
    );
  `);
}

export async function indexSolutionEmbedding(
  db: DatabaseSync,
  orgId: string,
  solutionId: string,
  text: string,
  apiKey: string | null
) {
  const { provider, vector } = await computeEmbedding(text, apiKey);
  db.prepare(
    `INSERT INTO solution_embeddings (solution_id, organization_id, provider, vector_json, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(solution_id) DO UPDATE SET
       provider = excluded.provider,
       vector_json = excluded.vector_json,
       updated_at = excluded.updated_at`
  ).run(solutionId, orgId, provider, JSON.stringify(vector), new Date().toISOString());
}

export async function semanticSearchSolutions(
  db: DatabaseSync,
  orgId: string,
  query: string,
  apiKey: string | null,
  topK = 5
) {
  const solutions = db
    .prepare('SELECT * FROM solutions WHERE organization_id = ?')
    .all(orgId) as any[];
  if (solutions.length === 0) return [];

  const queryEmbed = await computeEmbedding(query, apiKey);
  const scored: Array<{ solution: any; score: number }> = [];

  for (const sol of solutions) {
    let embRow = db
      .prepare('SELECT provider, vector_json FROM solution_embeddings WHERE solution_id = ?')
      .get(sol.id) as { provider: string; vector_json: string } | undefined;

    let solVec: number[];
    if (embRow && embRow.provider === queryEmbed.provider) {
      solVec = JSON.parse(embRow.vector_json);
    } else {
      const fullText = `${sol.problem_description} ${sol.solution_description} ${sol.tags_json || ''}`;
      const computed =
        queryEmbed.provider === 'local'
          ? { provider: 'local' as const, vector: computeLocalEmbedding(fullText) }
          : await computeEmbedding(fullText, apiKey);
      solVec = computed.vector;
      db.prepare(
        `INSERT INTO solution_embeddings (solution_id, organization_id, provider, vector_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(solution_id) DO UPDATE SET provider = excluded.provider, vector_json = excluded.vector_json, updated_at = excluded.updated_at`
      ).run(sol.id, orgId, computed.provider, JSON.stringify(solVec), new Date().toISOString());
    }

    const score = cosineSimilarity(queryEmbed.vector, solVec);
    scored.push({
      solution: {
        id: sol.id,
        workspaceId: sol.organization_id,
        sourceTicketId: sol.source_ticket_id || undefined,
        problemDescription: sol.problem_description,
        solutionDescription: sol.solution_description,
        tags: JSON.parse(sol.tags_json || '[]'),
        actions: JSON.parse(sol.actions_json || '[]'),
        executableActions: JSON.parse(sol.executable_actions_json || '[]'),
        relevanceScore: Math.round(score * 1000) / 1000,
      },
      score,
    });
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, topK)
    .map((entry) => entry.solution);
}

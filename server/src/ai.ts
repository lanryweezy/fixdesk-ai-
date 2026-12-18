import { GoogleGenerativeAI } from '@google/generative-ai';
import { scrubPII } from '../../electron/commandSecurity';
import {
  checkHardEscalationBoundary,
  formatRunbookResolution,
  matchBuiltinRunbook,
} from './builtinEngine';

export type AiProviderType =
  | 'builtin'
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'ollama'
  | 'colab_gpu'
  | 'openai_compatible';

export interface AiProviderConfig {
  provider: AiProviderType;
  apiKey: string | null;
  model: string;
  baseUrl?: string | null;
}

export const DEFAULT_MODELS: Record<AiProviderType, string> = {
  builtin: 'fixdesk-builtin-v1',
  openai: 'gpt-4o-mini',
  anthropic: 'claude-3-5-haiku-latest',
  gemini: 'gemini-2.5-flash',
  ollama: 'llama3.2',
  colab_gpu: 'ByteDance-Seed/UI-TARS-1.5-7B',
  openai_compatible: 'gpt-4o-mini',
};

export const DEFAULT_BASE_URLS: Partial<Record<AiProviderType, string>> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  ollama: 'http://localhost:11434/v1',
};

function parseJsonResponse<T>(text: string): T {
  const cleaned = text
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  const slice = start !== -1 && end > start ? cleaned.slice(start, end + 1) : cleaned;
  return JSON.parse(slice) as T;
}

export function resolveApiKey(orgDecryptedKey?: string | null): string | null {
  const key = (orgDecryptedKey || process.env.GEMINI_API_KEY || '').trim();
  return key.length > 0 ? key : null;
}

export function resolveProviderConfig(orgRow?: {
  ai_provider?: string | null;
  ai_model?: string | null;
  ai_base_url?: string | null;
  ai_api_key_decrypted?: string | null;
  gemini_api_key_decrypted?: string | null;
}): AiProviderConfig {
  const explicitProvider = (orgRow?.ai_provider || process.env.AI_PROVIDER || '').toLowerCase() as AiProviderType;
  const validProviders: AiProviderType[] = [
    'builtin',
    'openai',
    'anthropic',
    'gemini',
    'ollama',
    'colab_gpu',
    'openai_compatible',
  ];

  // Pick provider from org config, or auto-detect from environment variables, or default to builtin
  let provider: AiProviderType = validProviders.includes(explicitProvider)
    ? explicitProvider
    : orgRow?.gemini_api_key_decrypted || process.env.GEMINI_API_KEY
    ? 'gemini'
    : process.env.OPENAI_API_KEY
    ? 'openai'
    : process.env.ANTHROPIC_API_KEY
    ? 'anthropic'
    : process.env.OLLAMA_BASE_URL
    ? 'ollama'
    : 'builtin';

  let apiKey: string | null = orgRow?.ai_api_key_decrypted?.trim() || null;
  if (!apiKey) {
    if (provider === 'gemini') {
      apiKey = orgRow?.gemini_api_key_decrypted?.trim() || process.env.GEMINI_API_KEY?.trim() || null;
    } else if (provider === 'openai') {
      apiKey = process.env.OPENAI_API_KEY?.trim() || null;
    } else if (provider === 'anthropic') {
      apiKey = process.env.ANTHROPIC_API_KEY?.trim() || null;
    } else if (provider === 'openai_compatible') {
      apiKey = process.env.AI_API_KEY?.trim() || process.env.OPENAI_API_KEY?.trim() || null;
    }
  }

  const model =
    orgRow?.ai_model?.trim() ||
    (provider === 'gemini' ? process.env.GEMINI_MODEL : process.env.AI_MODEL) ||
    DEFAULT_MODELS[provider];

  const baseUrl =
    orgRow?.ai_base_url?.trim() ||
    (provider === 'ollama' ? process.env.OLLAMA_BASE_URL : process.env.AI_BASE_URL) ||
    DEFAULT_BASE_URLS[provider] ||
    null;

  return { provider, apiKey, model, baseUrl };
}

export function normalizeAiConfig(input: AiProviderConfig | string | null | undefined): AiProviderConfig {
  if (!input) {
    return { provider: 'builtin', apiKey: null, model: DEFAULT_MODELS.builtin, baseUrl: null };
  }
  if (typeof input === 'string') {
    return {
      provider: 'gemini',
      apiKey: input,
      model: process.env.GEMINI_MODEL || DEFAULT_MODELS.gemini,
      baseUrl: null,
    };
  }
  return input;
}

export function isExternalProviderReady(config: AiProviderConfig): boolean {
  if (config.provider === 'builtin') return false;
  if (config.provider === 'ollama') return Boolean(config.baseUrl || DEFAULT_BASE_URLS.ollama);
  if (config.provider === 'colab_gpu' || config.provider === 'openai_compatible') return Boolean(config.baseUrl);
  return Boolean(config.apiKey);
}

/**
 * Unified text/vision completion call across OpenAI, Anthropic, Gemini, Ollama, and OpenAI-compatible APIs.
 */
export async function invokeExternalLlm(
  config: AiProviderConfig,
  options: {
    systemPrompt?: string;
    userPrompt: string;
    history?: Array<{ role: 'user' | 'assistant'; content: string }>;
    jsonMode?: boolean;
    imageBase64?: string;
    imagesBase64?: string[];
    videoBase64?: string;
    timeoutMs?: number;
  }
): Promise<string> {
  if (!isExternalProviderReady(config)) {
    throw new Error(`Provider "${config.provider}" is not configured.`);
  }

  const allImages: string[] = [];
  if (options.imageBase64) allImages.push(options.imageBase64);
  if (Array.isArray(options.imagesBase64)) {
    for (const img of options.imagesBase64) {
      if (img && typeof img === 'string') allImages.push(img);
    }
  }

  const parseImageData = (raw: string): { mimeType: string; data: string; dataUrl: string } => {
    const match = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.*)$/s);
    if (match) {
      return { mimeType: match[1], data: match[2], dataUrl: raw };
    }
    return { mimeType: 'image/png', data: raw, dataUrl: `data:image/png;base64,${raw}` };
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || 25_000);

  try {
    if (config.provider === 'gemini') {
      const genAI = new GoogleGenerativeAI(config.apiKey!);
      const model = genAI.getGenerativeModel({
        model: config.model || DEFAULT_MODELS.gemini,
        ...(options.systemPrompt ? { systemInstruction: options.systemPrompt } : {}),
        ...(options.jsonMode ? { generationConfig: { responseMimeType: 'application/json' } } : {}),
      } as any);

      const contents: any[] = (options.history || []).map((h) => ({
        role: h.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: h.content }],
      }));
      const parts: any[] = [{ text: options.userPrompt }];
      for (const img of allImages) {
        const parsed = parseImageData(img);
        parts.push({ inlineData: { mimeType: parsed.mimeType, data: parsed.data } });
      }
      if (options.videoBase64 && options.videoBase64.length <= 20_000_000) {
        parts.push({ inlineData: { mimeType: 'video/webm', data: options.videoBase64 } });
      }
      contents.push({ role: 'user', parts });

      const result = await model.generateContent({ contents });
      return result.response.text();
    }

    if (config.provider === 'anthropic') {
      const base = (config.baseUrl || DEFAULT_BASE_URLS.anthropic!).replace(/\/$/, '');
      const messages: any[] = (options.history || []).map((h) => ({
        role: h.role,
        content: h.content,
      }));
      const contentBlocks: any[] = [];
      for (const img of allImages) {
        const parsed = parseImageData(img);
        contentBlocks.push({
          type: 'image',
          source: { type: 'base64', media_type: parsed.mimeType, data: parsed.data },
        });
      }
      contentBlocks.push({ type: 'text', text: options.userPrompt });
      messages.push({ role: 'user', content: contentBlocks });

      const res = await fetch(`${base}/messages`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': config.apiKey!,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: config.model || DEFAULT_MODELS.anthropic,
          max_tokens: 1536,
          ...(options.systemPrompt ? { system: options.systemPrompt } : {}),
          messages,
        }),
      });
      const data: any = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error?.message || `Anthropic API error (${res.status})`);
      }
      const textBlock = (data.content || []).find((c: any) => c.type === 'text');
      return textBlock?.text || '';
    }

    // OpenAI, Ollama, and any OpenAI-compatible endpoint (Groq, OpenRouter, Together, vLLM, LM Studio, DeepSeek)
    const base = (
      config.baseUrl ||
      (config.provider === 'ollama' ? DEFAULT_BASE_URLS.ollama! : DEFAULT_BASE_URLS.openai!)
    ).replace(/\/$/, '');

    const messages: any[] = [];
    if (options.systemPrompt) {
      messages.push({ role: 'system', content: options.systemPrompt });
    }
    for (const h of options.history || []) {
      messages.push({ role: h.role, content: h.content });
    }

    if (allImages.length > 0) {
      const contentParts: any[] = [{ type: 'text', text: options.userPrompt }];
      for (const img of allImages) {
        const parsed = parseImageData(img);
        contentParts.push({
          type: 'image_url',
          image_url: { url: parsed.dataUrl, detail: 'high' },
        });
      }
      messages.push({
        role: 'user',
        content: contentParts,
      });
    } else {
      messages.push({ role: 'user', content: options.userPrompt });
    }

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;

    const body: Record<string, any> = {
      model: config.model || DEFAULT_MODELS[config.provider],
      messages,
      temperature: 0.2,
    };
    if (options.jsonMode && config.provider === 'openai') {
      body.response_format = { type: 'json_object' };
    }

    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers,
      body: JSON.stringify(body),
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error?.message || `${config.provider} API error (${res.status})`);
    }
    return data?.choices?.[0]?.message?.content || '';
  } finally {
    clearTimeout(timer);
  }
}

export async function testAiProviderConnection(config: AiProviderConfig): Promise<{
  ok: boolean;
  provider: AiProviderType;
  model: string;
  latencyMs: number;
  reply?: string;
  error?: string;
}> {
  const started = Date.now();
  if (config.provider === 'builtin') {
    const sample = matchBuiltinRunbook('WireGuard VPN drops every 5 minutes');
    return {
      ok: true,
      provider: 'builtin',
      model: DEFAULT_MODELS.builtin,
      latencyMs: Date.now() - started,
      reply: `FixDesk Built-in Engine active (12 IT runbooks + local 128-dim vector RAG). Sample match: ${sample?.runbook.id || 'ready'}.`,
    };
  }

  try {
    const reply = await invokeExternalLlm(config, {
      systemPrompt: 'You are FixDesk AI health probe. Reply concisely in one short sentence.',
      userPrompt: 'Confirm connection is active by replying with "FixDesk AI ready."',
      timeoutMs: 12_000,
    });
    return {
      ok: true,
      provider: config.provider,
      model: config.model,
      latencyMs: Date.now() - started,
      reply: reply.trim().slice(0, 160),
    };
  } catch (err: any) {
    return {
      ok: false,
      provider: config.provider,
      model: config.model,
      latencyMs: Date.now() - started,
      error: err?.message || 'Connection test failed',
    };
  }
}

export function heuristicTriage(title: string, description: string) {
  const combined = `${title} ${description}`.toLowerCase();
  const hardBoundary = checkHardEscalationBoundary(combined);
  const runbook = matchBuiltinRunbook(combined);

  let category = hardBoundary.categoryOverride || runbook?.runbook.category || 'General';
  if (category === 'General') {
    if (combined.includes('vpn') || combined.includes('wifi') || combined.includes('network') || combined.includes('dns')) {
      category = 'Network';
    } else if (combined.includes('email') || combined.includes('outlook') || combined.includes('gmail')) {
      category = 'Email';
    } else if (combined.includes('password') || combined.includes('login') || combined.includes('sso') || combined.includes('locked')) {
      category = 'Account';
    } else if (combined.includes('printer') || combined.includes('screen') || combined.includes('battery') || combined.includes('keyboard')) {
      category = 'Hardware';
    } else if (combined.includes('install') || combined.includes('crash') || combined.includes('update') || combined.includes('app')) {
      category = 'Software';
    }
  }

  let priority: 'Low' | 'Medium' | 'High' = hardBoundary.priorityOverride || 'Medium';
  if (
    priority !== 'High' &&
    (combined.includes('urgent') ||
      combined.includes('down') ||
      combined.includes('blocked') ||
      combined.includes('cannot work') ||
      combined.includes('outage') ||
      combined.includes('locked out') ||
      combined.includes('ransomware') ||
      combined.includes('cracked'))
  ) {
    priority = 'High';
  } else if (
    priority !== 'High' &&
    (combined.includes('minor') || combined.includes('question') || combined.includes('when you have time'))
  ) {
    priority = 'Low';
  }

  let sentiment: 'Frustrated' | 'Neutral' | 'Positive' = 'Neutral';
  if (
    combined.includes('frustrated') ||
    combined.includes('unacceptable') ||
    combined.includes('again') ||
    combined.includes('broken') ||
    combined.includes('keeps ') ||
    combined.includes('urgent')
  ) {
    sentiment = 'Frustrated';
  } else if (combined.includes('thanks') || combined.includes('great')) {
    sentiment = 'Positive';
  }

  return { priority, category, sentiment };
}

export async function aiTriageTicket(
  configOrKey: AiProviderConfig | string | null,
  title: string,
  description: string
): Promise<{ priority: 'Low' | 'Medium' | 'High'; category: string; sentiment: 'Frustrated' | 'Neutral' | 'Positive' }> {
  const config = normalizeAiConfig(configOrKey);
  if (!isExternalProviderReady(config)) {
    return heuristicTriage(title, description);
  }

  try {
    const text = await invokeExternalLlm(config, {
      jsonMode: true,
      userPrompt: `Analyze this IT support request and return JSON only:
{ "priority": "Low" | "Medium" | "High", "category": "VPN" | "Network" | "Email" | "Hardware" | "Software" | "Account" | "Security" | "General", "sentiment": "Frustrated" | "Neutral" | "Positive" }

TITLE: ${scrubPII(title)}
DESCRIPTION: ${scrubPII(description)}`,
    });
    return parseJsonResponse(text);
  } catch {
    return heuristicTriage(title, description);
  }
}

export async function aiChat(
  configOrKey: AiProviderConfig | string | null,
  message: string,
  history: any[] = [],
  screenshot?: string
): Promise<string> {
  const config = normalizeAiConfig(configOrKey);

  if (isExternalProviderReady(config)) {
    try {
      const normalizedHistory = Array.isArray(history)
        ? history
            .map((h) => ({
              role: (h.role === 'model' || h.role === 'assistant' ? 'assistant' : 'user') as 'user' | 'assistant',
              content: typeof h.content === 'string' ? h.content : h.parts?.[0]?.text || '',
            }))
            .filter((h) => h.content)
        : [];

      return await invokeExternalLlm(config, {
        systemPrompt:
          'You are FixDesk AI, an enterprise IT support engineer. Provide concise, safe, OS-aware troubleshooting steps. Never suggest destructive shell commands.',
        userPrompt: scrubPII(message),
        history: normalizedHistory,
        imageBase64: screenshot,
      });
    } catch {
      // Fall through cleanly to Built-in FixDesk AI engine
    }
  }

  // Built-in FixDesk AI Engine (works with ZERO external API keys)
  const boundary = checkHardEscalationBoundary(message);
  if (boundary.mustEscalate) {
    return `**Human IT Escalation Recommended**\n\n${boundary.reason}\n\nPlease open a ticket (or click **New Ticket** in the sidebar) so an IT engineer can handle this directly.`;
  }

  const matched = matchBuiltinRunbook(message);
  if (matched) {
    return formatRunbookResolution(matched.runbook);
  }

  return `I am running on the **FixDesk Built-in IT Engine** (no external LLM configured). I can immediately troubleshoot VPN/Wi-Fi, Outlook/email sync, MFA/SSO logins, slow CPU/disk space, printers, Teams/Zoom audio/camera, USB-C monitors, app crashes, and OneDrive sync.\n\nDescribe the specific symptom or error message—or connect OpenAI, Anthropic Claude, Gemini, or local Ollama in **Settings -> AI Engine** for open-ended reasoning.`;
}

export async function aiTicketAssist(
  configOrKey: AiProviderConfig | string | null,
  action: 'ask' | 'draft' | 'summarize' | 'rca' | 'kb',
  ticket: any,
  question?: string
): Promise<string> {
  const config = normalizeAiConfig(configOrKey);
  const queryText = `${ticket.title || ''} ${ticket.description || ''} ${question || ''}`;
  const matched = matchBuiltinRunbook(queryText);
  const boundary = checkHardEscalationBoundary(queryText);

  if (isExternalProviderReady(config)) {
    try {
      const safeTicket = scrubPII(JSON.stringify(ticket));
      const prompts: Record<typeof action, string> = {
        ask: `You are an IT engineer. Answer this question about the ticket:\nTICKET: ${safeTicket}\nQUESTION: ${scrubPII(question || '')}`,
        draft: `Draft a professional, concise IT support reply for this ticket:\n${safeTicket}`,
        summarize: `Summarize this IT ticket in 3 concise sentences:\n${safeTicket}`,
        rca: `Perform a structured Root Cause Analysis in Markdown (Hypothesis, Mechanism, Prevention, Confidence) for:\n${safeTicket}`,
        kb: `Convert this resolved ticket into a clean Markdown Knowledge Base article (Problem Summary, Symptoms, Resolution):\n${safeTicket}`,
      };
      return await invokeExternalLlm(config, { userPrompt: prompts[action] });
    } catch {
      // Fall through to Built-in FixDesk Engine
    }
  }

  // Built-in Engine outputs (genuinely useful offline)
  if (action === 'summarize') {
    const noteCount = (ticket.activities || []).length;
    return `**${ticket.id} — ${ticket.title}** (${ticket.priority} priority, currently **${ticket.status}**). Reported by ${ticket.reportedBy || 'user'} with ${noteCount} logged timeline event(s).${
      matched
        ? ` Matches built-in runbook **${matched.runbook.id}** (${matched.runbook.title}).`
        : boundary.mustEscalate
        ? ` Flagged for human IT: ${boundary.reason}`
        : ''
    }`;
  }

  if (action === 'draft') {
    if (boundary.mustEscalate) {
      return `Hi ${ticket.reportedBy || 'there'},\n\nI have reviewed ticket ${ticket.id} ("${ticket.title}"). Because this requires direct IT engineer involvement (${boundary.reason}), I have prioritized it for our team and will follow up shortly to coordinate next steps.`;
    }
    if (matched) {
      const firstTwo = matched.runbook.steps.slice(0, 2).map((s, i) => `${i + 1}. ${s}`).join('\n');
      return `Hi ${ticket.reportedBy || 'there'},\n\nThanks for reporting "${ticket.title}" (${ticket.id}). Please try these initial steps:\n${firstTwo}\n\nLet us know if this resolves the issue or if you would like us to start a quick remote session.`;
    }
    return `Hi ${ticket.reportedBy || 'there'},\n\nWe have received ticket ${ticket.id} ("${ticket.title}") and are investigating. Could you share any error code or recent system change so we can resolve this quickly?`;
  }

  if (action === 'kb') {
    return `## Problem Summary\n${ticket.title}\n\n## Reported Symptoms\n${ticket.description}\n\n## Verified Resolution\n${ticket.resolution || (matched ? matched.runbook.steps.map((s, i) => `${i + 1}. ${s}`).join('\n') : 'Documented by IT support.')}`;
  }

  if (action === 'rca') {
    return `## Root Cause Analysis (${ticket.id})\n- **Hypothesis:** ${matched ? matched.runbook.title : boundary.reason || 'Requires endpoint diagnostic telemetry.'}\n- **Recommended Diagnostics:** ${matched ? matched.runbook.suggestedCommandsWin.join(', ') : 'Collect systeminfo and network logs.'}\n- **Prevention:** Add verified fix to organization Knowledge Base and schedule proactive health playbook.`;
  }

  // action === 'ask'
  if (boundary.mustEscalate) {
    return `**Escalation Advisory:** ${boundary.reason}\n\nRecommend assigning directly to a human IT engineer or starting a live remote session.`;
  }
  if (matched) {
    return formatRunbookResolution(matched.runbook);
  }
  return `No built-in runbook matched "${ticket.title}" directly. Inspect the Diagnostics Log, or connect OpenAI / Anthropic / Gemini / Ollama in **Settings -> AI Engine** for open-ended reasoning.`;
}

export async function aiSystemHealth(
  configOrKey: AiProviderConfig | string | null,
  tickets: any[]
): Promise<{ status: string; summary: string; risks: string[] }> {
  const openTickets = tickets.filter(
    (t) => t.status !== 'Resolved' && t.status !== 'AI Resolved' && t.status !== 'Self-Healed'
  );
  const openHigh = openTickets.filter((t) => t.priority === 'High').length;

  const categoryCounts: Record<string, number> = {};
  for (const t of openTickets) {
    const cat = t.category || 'General';
    categoryCounts[cat] = (categoryCounts[cat] || 0) + 1;
  }
  const topCat = Object.entries(categoryCounts).sort((a, b) => b[1] - a[1])[0];

  const fallback = {
    status: openHigh >= 5 ? 'Critical' : openHigh >= 2 ? 'Warning' : 'Healthy',
    summary:
      openHigh > 0
        ? `${openHigh} high-priority open ticket(s) across ${openTickets.length} active incident(s).${
            topCat ? ` Top recurring area: ${topCat[0]} (${topCat[1]} open).` : ''
          }`
        : `${openTickets.length} open ticket(s) with no high-priority escalations pending.`,
    risks: [
      ...(openHigh > 0 ? [`${openHigh} open High-priority incident(s)`] : ['No high-priority backlog']),
      ...(topCat && topCat[1] >= 2 ? [`Cluster in ${topCat[0]} (${topCat[1]} open)`] : []),
    ],
  };

  const config = normalizeAiConfig(configOrKey);
  if (!isExternalProviderReady(config) || tickets.length === 0) return fallback;

  try {
    const text = await invokeExternalLlm(config, {
      jsonMode: true,
      userPrompt: `Analyze these IT support tickets and respond ONLY with JSON:
{ "status": "Healthy" | "Warning" | "Critical", "summary": "1-2 concise sentences", "risks": ["2-3 short items"] }
TICKETS: ${scrubPII(JSON.stringify(tickets.slice(0, 40)))}`,
    });
    return parseJsonResponse(text);
  } catch {
    return fallback;
  }
}

export async function aiDiagnoseIssue(
  configOrKey: AiProviderConfig | string | null,
  promptText: string,
  history: Array<{ role: string; text: string }> = [],
  videoBase64?: string
): Promise<{
  type: 'analysis' | 'question' | 'error';
  data?: {
    title: string;
    description: string;
    resolution: string | null;
    suggestedScript?: string[];
    status: string;
    priority: 'Low' | 'Medium' | 'High';
    sentiment: 'Frustrated' | 'Neutral' | 'Positive';
  };
  question?: string;
  message?: string;
}> {
  const config = normalizeAiConfig(configOrKey);
  const triage = heuristicTriage(promptText, promptText);
  const boundary = checkHardEscalationBoundary(promptText);
  const matched = !boundary.mustEscalate ? matchBuiltinRunbook(promptText) : null;

  if (isExternalProviderReady(config)) {
    try {
      const historyBlock =
        history.length > 0
          ? `\nCONVERSATION HISTORY:\n${history
              .map((h) => `${h.role.toUpperCase()}: ${scrubPII(h.text)}`)
              .join('\n')}`
          : '';

      const text = await invokeExternalLlm(config, {
        jsonMode: true,
        videoBase64,
        userPrompt: `You are an IT Support Engineer. Analyze the user's issue and optional recording.
If you have enough info, return JSON:
{"type":"analysis","data":{"title":"string","description":"string","resolution":"step-by-step fix or null","status":"New","priority":"Low"|"Medium"|"High","sentiment":"Frustrated"|"Neutral"|"Positive"}}
If you need 1 critical clarification, return JSON:
{"type":"question","question":"string"}

USER ISSUE: ${scrubPII(promptText)}${historyBlock}`,
      });
      return parseJsonResponse(text);
    } catch {
      // Fall through cleanly to Built-in Engine
    }
  }

  return {
    type: 'analysis',
    data: {
      title: promptText.slice(0, 80) || 'Reported IT Issue',
      description: promptText,
      resolution: matched ? formatRunbookResolution(matched.runbook) : null,
      suggestedScript: matched ? matched.runbook.suggestedCommandsWin : undefined,
      status: 'New',
      priority: triage.priority,
      sentiment: triage.sentiment,
    },
  };
}

import { GoogleGenerativeAI } from '@google/generative-ai';
import { scrubPII } from '../../electron/commandSecurity';

const DEFAULT_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

function parseJsonResponse<T>(text: string): T {
  const cleaned = text
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '');
  return JSON.parse(cleaned) as T;
}

export function resolveApiKey(orgDecryptedKey?: string | null): string | null {
  const key = (orgDecryptedKey || process.env.GEMINI_API_KEY || '').trim();
  return key.length > 0 ? key : null;
}

function heuristicTriage(title: string, description: string) {
  const combined = `${title} ${description}`.toLowerCase();
  let category = 'General';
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

  let priority: 'Low' | 'Medium' | 'High' = 'Medium';
  if (combined.includes('urgent') || combined.includes('down') || combined.includes('blocked') || combined.includes('cannot work') || combined.includes('outage')) {
    priority = 'High';
  } else if (combined.includes('minor') || combined.includes('question') || combined.includes('when you have time')) {
    priority = 'Low';
  }

  let sentiment: 'Frustrated' | 'Neutral' | 'Positive' = 'Neutral';
  if (combined.includes('frustrated') || combined.includes('unacceptable') || combined.includes('again') || combined.includes('broken')) {
    sentiment = 'Frustrated';
  } else if (combined.includes('thanks') || combined.includes('great')) {
    sentiment = 'Positive';
  }

  return { priority, category, sentiment };
}

export async function aiTriageTicket(
  apiKey: string | null,
  title: string,
  description: string
): Promise<{ priority: 'Low' | 'Medium' | 'High'; category: string; sentiment: 'Frustrated' | 'Neutral' | 'Positive' }> {
  if (!apiKey) return heuristicTriage(title, description);

  try {
    const genAI = new GoogleGenerativeAI(apiKey);
    const model = genAI.getGenerativeModel({
      model: DEFAULT_MODEL,
      generationConfig: { responseMimeType: 'application/json' },
    });
    const prompt = `
      Analyze this IT support request and return JSON only:
      { "priority": "Low" | "Medium" | "High", "category": "VPN" | "Network" | "Email" | "Hardware" | "Software" | "Account" | "General", "sentiment": "Frustrated" | "Neutral" | "Positive" }

      TITLE: ${scrubPII(title)}
      DESCRIPTION: ${scrubPII(description)}
    `;
    const result = await model.generateContent(prompt);
    return parseJsonResponse(result.response.text());
  } catch {
    return heuristicTriage(title, description);
  }
}

export async function aiChat(
  apiKey: string | null,
  message: string,
  history: any[] = [],
  screenshot?: string
): Promise<string> {
  if (!apiKey) {
    return 'AI gateway is running in heuristic mode (no GEMINI_API_KEY configured on the FixDesk server yet). You can still report tickets and search the Knowledge Base.';
  }

  const genAI = new GoogleGenerativeAI(apiKey);
  const model = genAI.getGenerativeModel({
    model: DEFAULT_MODEL,
    systemInstruction:
      'You are FixDesk AI, an enterprise IT support assistant. Provide concise, safe, OS-aware troubleshooting steps. Never suggest destructive shell commands.',
  } as any);

  const contents = Array.isArray(history) ? [...history] : [];
  const parts: any[] = [{ text: scrubPII(message) }];
  if (screenshot && typeof screenshot === 'string') {
    const data = screenshot.includes(',') ? screenshot.split(',')[1] : screenshot;
    parts.push({ inlineData: { mimeType: 'image/png', data } });
  }
  contents.push({ role: 'user', parts });

  const result = await model.generateContent({ contents });
  return result.response.text();
}

export async function aiTicketAssist(
  apiKey: string | null,
  action: 'ask' | 'draft' | 'summarize' | 'rca' | 'kb',
  ticket: any,
  question?: string
): Promise<string> {
  if (!apiKey) {
    if (action === 'summarize') return `${ticket.title} (${ticket.priority} priority, status: ${ticket.status}).`;
    if (action === 'draft') return `Hello ${ticket.reportedBy || 'there'}, we have received your ticket (${ticket.id}) and are investigating the issue.`;
    if (action === 'kb') return `## Problem Summary\n${ticket.title}\n\n## Resolution\n${ticket.resolution || 'Resolved.'}`;
    return 'Configure GEMINI_API_KEY on the FixDesk server (or in Org Settings) to enable full AI ticket analysis.';
  }

  const genAI = new GoogleGenerativeAI(apiKey);
  const model = genAI.getGenerativeModel({ model: DEFAULT_MODEL });
  const safeTicket = scrubPII(JSON.stringify(ticket));

  const prompts: Record<typeof action, string> = {
    ask: `You are an IT engineer. Answer this question about the ticket:\nTICKET: ${safeTicket}\nQUESTION: ${scrubPII(question || '')}`,
    draft: `Draft a professional, empathetic IT support reply for this ticket:\n${safeTicket}`,
    summarize: `Summarize this IT ticket in 3 concise sentences:\n${safeTicket}`,
    rca: `Perform a structured Root Cause Analysis in Markdown (Hypothesis, Mechanism, Prevention, Confidence) for:\n${safeTicket}`,
    kb: `Convert this resolved ticket into a clean Markdown Knowledge Base article (Problem Summary, Symptoms, Resolution):\n${safeTicket}`,
  };

  const result = await model.generateContent(prompts[action]);
  return result.response.text();
}

export async function aiSystemHealth(
  apiKey: string | null,
  tickets: any[]
): Promise<{ status: string; summary: string; risks: string[] }> {
  const openHigh = tickets.filter(
    (t) => t.priority === 'High' && t.status !== 'Resolved' && t.status !== 'AI Resolved'
  ).length;

  const fallback = {
    status: openHigh >= 5 ? 'Critical' : openHigh >= 2 ? 'Warning' : 'Healthy',
    summary:
      openHigh > 0
        ? `${openHigh} high-priority ticket(s) currently require attention across the organization.`
        : 'Ticket queue is stable with no high-priority escalations open.',
    risks:
      openHigh > 0
        ? [`${openHigh} open High-priority incident(s)`]
        : ['No critical trends detected'],
  };

  if (!apiKey || tickets.length === 0) return fallback;

  try {
    const genAI = new GoogleGenerativeAI(apiKey);
    const model = genAI.getGenerativeModel({
      model: DEFAULT_MODEL,
      generationConfig: { responseMimeType: 'application/json' },
    });
    const prompt = `
      Analyze these IT support tickets and respond ONLY with JSON:
      { "status": "Healthy" | "Warning" | "Critical", "summary": "1-2 sentences", "risks": ["2-3 items"] }
      TICKETS: ${scrubPII(JSON.stringify(tickets.slice(0, 40)))}
    `;
    const result = await model.generateContent(prompt);
    return parseJsonResponse(result.response.text());
  } catch {
    return fallback;
  }
}

export async function aiDiagnoseIssue(
  apiKey: string | null,
  promptText: string,
  history: Array<{ role: string; text: string }> = [],
  videoBase64?: string
) {
  const triage = heuristicTriage(promptText, promptText);
  if (!apiKey) {
    return {
      type: 'analysis',
      data: {
        title: promptText.slice(0, 80) || 'Reported IT Issue',
        description: promptText,
        resolution: null,
        status: 'New',
        priority: triage.priority,
        sentiment: triage.sentiment,
      },
    };
  }

  try {
    const genAI = new GoogleGenerativeAI(apiKey);
    const model = genAI.getGenerativeModel({
      model: DEFAULT_MODEL,
      generationConfig: { responseMimeType: 'application/json' },
    });

    const historyBlock =
      history.length > 0
        ? `\nCONVERSATION HISTORY:\n${history
            .map((h) => `${h.role.toUpperCase()}: ${scrubPII(h.text)}`)
            .join('\n')}`
        : '';

    const parts: any[] = [
      {
        text: `You are an IT Support Engineer. Analyze the user's issue and optional recording.
If you have enough info, return JSON:
{"type":"analysis","data":{"title":"string","description":"string","resolution":"step-by-step fix or null","status":"New","priority":"Low"|"Medium"|"High","sentiment":"Frustrated"|"Neutral"|"Positive"}}
If you need 1 critical clarification, return JSON:
{"type":"question","question":"string"}`,
      },
      { text: `USER ISSUE: ${scrubPII(promptText)}${historyBlock}` },
    ];

    if (videoBase64 && videoBase64.length <= 20_000_000) {
      parts.push({ inlineData: { mimeType: 'video/webm', data: videoBase64 } });
    }

    const result = await model.generateContent({ contents: [{ role: 'user', parts }] });
    return parseJsonResponse(result.response.text());
  } catch (error: any) {
    return {
      type: 'error',
      message: error?.message || 'AI diagnosis failed. You can still submit this ticket.',
    };
  }
}

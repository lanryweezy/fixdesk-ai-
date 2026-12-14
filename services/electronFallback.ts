import type { ElectronApi } from '../electron.d';
import type {
  Ticket,
  Solution,
  RemoteSession,
  AutomationRule,
  AuditLog,
  AppSettings,
  UpdateSettingsPayload,
} from '../types';
import { TicketStatus } from '../types';

const STORAGE_KEY = 'fixdesk_browser_preview_state_v1';

interface BrowserState {
  tickets: Ticket[];
  solutions: Solution[];
  remoteSessions: RemoteSession[];
  automationRules: AutomationRule[];
  auditLogs: AuditLog[];
  settings: AppSettings;
}

function loadState(): BrowserState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    // Ignore storage read errors
  }
  return {
    tickets: [],
    solutions: [],
    remoteSessions: [],
    automationRules: [],
    auditLogs: [],
    settings: {
      role: 'admin',
      isDarkMode: false,
      userName: 'Alex Smith',
      userAvatar: 'AS',
      activeWorkspaceId: 'DEFAULT',
      aiOpsPolicy: 'manual',
      autoLaunch: false,
      hasGeminiApiKey: false,
      platform: 'browser',
      allowedCommands: [],
    },
  };
}

function saveState(state: BrowserState) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage write errors
  }
}

/**
 * Installs a localStorage-backed fallback ONLY when running in a standard browser
 * (e.g., `npm run dev` without Electron). Never overwrites Electron's contextBridge API.
 */
export function installBrowserElectronFallback(): void {
  if (typeof window === 'undefined' || window.electronAPI) {
    return;
  }

  const state = loadState();

  const fallbackApi: ElectronApi = {
    getScreenSources: async () => [],
    send: () => {},

    getTickets: async () =>
      state.tickets.filter((t) => (t.workspaceId || 'DEFAULT') === state.settings.activeWorkspaceId),
    createTicket: async (ticket) => {
      const created = { ...ticket, workspaceId: state.settings.activeWorkspaceId };
      state.tickets.unshift(created);
      saveState(state);
      return created;
    },
    updateTicketStatus: async (id, status) => {
      const found = state.tickets.find((t) => t.id === id);
      if (!found) throw new Error('Ticket not found');
      found.status = status;
      saveState(state);
      return found;
    },
    updateTicket: async (ticket) => {
      const idx = state.tickets.findIndex((t) => t.id === ticket.id);
      if (idx === -1) throw new Error('Ticket not found');
      state.tickets[idx] = ticket;
      saveState(state);
      return ticket;
    },
    getTicketById: async (id) => state.tickets.find((t) => t.id === id),

    getSolutions: async () =>
      state.solutions.filter((s) => (s.workspaceId || 'DEFAULT') === state.settings.activeWorkspaceId),
    createSolution: async (solution) => {
      const created: Solution = {
        ...solution,
        id: `SOL-${Math.random().toString(36).slice(2, 11).toUpperCase()}`,
        workspaceId: state.settings.activeWorkspaceId,
      };
      state.solutions.unshift(created);
      saveState(state);
      return created;
    },
    findSolutions: async (problemDescription) => {
      const terms = (problemDescription || '').toLowerCase().split(/\s+/).filter(Boolean);
      if (terms.length === 0) return [];
      return state.solutions.filter((s) =>
        terms.some((term) => (s.problemDescription || '').toLowerCase().includes(term))
      );
    },

    upsertRemoteSession: async (session) => {
      const idx = state.remoteSessions.findIndex((s) => s.ticketId === session.ticketId);
      const next = { ...session, updatedAt: new Date().toISOString() };
      if (idx !== -1) state.remoteSessions[idx] = { ...state.remoteSessions[idx], ...next };
      else state.remoteSessions.push(next);
      saveState(state);
      return next;
    },
    getRemoteSession: async (ticketId) => state.remoteSessions.find((s) => s.ticketId === ticketId),
    deleteRemoteSession: async (ticketId) => {
      state.remoteSessions = state.remoteSessions.filter((s) => s.ticketId !== ticketId);
      saveState(state);
    },

    getSettings: async () => ({ ...state.settings }),
    updateSettings: async (partial: UpdateSettingsPayload) => {
      const { geminiApiKey, ...rest } = partial;
      state.settings = {
        ...state.settings,
        ...rest,
        hasGeminiApiKey: geminiApiKey ? true : state.settings.hasGeminiApiKey,
      };
      saveState(state);
      return { ...state.settings };
    },
    generateMockData: async () => {
      const issues = ['VPN', 'Email', 'Hardware', 'Software', 'Network'];
      const priorities: Array<'Low' | 'Medium' | 'High'> = ['Low', 'Medium', 'High'];
      const statuses = [
        TicketStatus.NEW,
        TicketStatus.IN_PROGRESS,
        TicketStatus.RESOLVED,
        TicketStatus.AI_RESOLVED,
        TicketStatus.NEEDS_ATTENTION,
      ];
      for (let i = 0; i < 15; i++) {
        const issue = issues[i % issues.length];
        const status = statuses[i % statuses.length];
        state.tickets.push({
          id: `TICK-DEMO-${Date.now()}-${i}`,
          workspaceId: state.settings.activeWorkspaceId,
          title: `${issue}: Sample issue ${i + 1}`,
          description: `Generated sample ticket for ${issue} troubleshooting.`,
          category: issue,
          status,
          priority: priorities[i % priorities.length],
          reportedBy: state.settings.userName,
          createdAt: new Date(Date.now() - i * 86400000).toISOString(),
          activities: [],
        });
      }
      saveState(state);
      return true;
    },
    exportSupportBundle: async () => false,
    exportAuditReport: async () => false,
    getAuditLogs: async () => [...state.auditLogs],
    getAutomationRules: async () =>
      state.automationRules.filter((r) => r.workspaceId === state.settings.activeWorkspaceId),
    createAutomationRule: async (rule) => {
      const created: AutomationRule = {
        ...rule,
        id: `rule-${Math.random().toString(36).slice(2, 11)}`,
        workspaceId: state.settings.activeWorkspaceId,
        executionCount: 0,
      };
      state.automationRules.unshift(created);
      saveState(state);
      return created;
    },
    updateAutomationRule: async (rule) => {
      const idx = state.automationRules.findIndex((r) => r.id === rule.id);
      if (idx === -1) throw new Error('Rule not found');
      state.automationRules[idx] = rule;
      saveState(state);
      return rule;
    },
    deleteAutomationRule: async (id) => {
      state.automationRules = state.automationRules.filter((r) => r.id !== id);
      saveState(state);
      return true;
    },

    executeCommand: async () => ({
      stdout: '',
      stderr: 'Shell command execution is only available in the FixDesk desktop app.',
    }),
    getSystemDiagnostics: async () => ({
      platform: 'browser',
      distro: 'Web Preview',
      release: '',
      arch: '',
      totalMemory: 'N/A',
      freeMemory: 'N/A',
      cpuModel: 'Browser Runtime',
      uptime: 'N/A',
      timestamp: new Date().toISOString(),
    }),
    getSystemMetrics: async () => ({ cpuUsage: 0, memUsage: 0, diskUsage: 0 }),
    getAgentStatus: async () => ({ enrolled: false }),
    enrollAgent: async () => {
      throw new Error('Device enrollment is only available inside the FixDesk desktop agent.');
    },
    getInputDriverStatus: async () => ({
      name: 'browser-view-only',
      available: false,
      armed: false,
      platform: 'browser',
    }),
    setRemoteControlArmed: async () => ({
      name: 'browser-view-only',
      available: false,
      armed: false,
      platform: 'browser',
    }),
    executeInputAction: async () => ({
      ok: false,
      error: 'Native input control requires the FixDesk Electron desktop agent.',
    }),

    aiChat: async () => 'AI features require running the FixDesk Electron desktop app with a configured Gemini API key.',
    categorizeAndPrioritize: async () => ({
      priority: 'Medium',
      category: 'General',
      sentiment: 'Neutral',
    }),
    askAboutTicket: async () => 'AI features require the FixDesk desktop app with a configured Gemini API key.',
    draftAiResponse: async () => 'Hello, we have received your ticket and are investigating the issue.',
    summarizeTicket: async (ticket) => `Summary for ${ticket.id}: ${ticket.title}.`,
    generateKbArticle: async (ticket) => `## Problem Summary\n${ticket.title}\n\n## Resolution\n${ticket.resolution || 'Resolved.'}`,
    getSystemHealth: async () => ({
      status: 'Healthy',
      summary: 'Browser preview mode active. Launch the Electron app for live diagnostics and AI analysis.',
      risks: ['Running in browser preview mode'],
    }),
    rootCauseAnalysis: async () => 'Root cause analysis requires the FixDesk desktop app.',
    parseSearchQuery: async (query) => ({
      status: null,
      priority: null,
      category: null,
      timeRange: null,
      keyword: query,
    }),
    semanticSearchKb: async (_query, solutions) => solutions,
    analyzeSupportBundle: async () => null,
    startConversation: async (_video, prompt) => ({
      type: 'analysis',
      data: {
        title: prompt.slice(0, 80) || 'Reported Issue',
        description: prompt || 'User reported an issue in browser preview mode.',
        resolution: null,
        status: TicketStatus.NEW,
        priority: 'Medium',
        sentiment: 'Neutral',
      },
    }),

    onAIOpsNotification: () => () => {},
    onNavigate: () => () => {},
    onRemoteKillSwitch: () => () => {},
  };

  window.electronAPI = fallbackApi;
}

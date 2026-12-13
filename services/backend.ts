import type { FixDeskApiClient } from './apiClient';
import type { Ticket, TicketStatus, Solution, AutomationRule, AuditLog } from '../types';

let activeClient: FixDeskApiClient | null = null;

export function setActiveApiClient(client: FixDeskApiClient | null) {
  activeClient = client;
}

export function getActiveApiClient(): FixDeskApiClient | null {
  return activeClient;
}

export const backend = {
  isCloudMode: () => Boolean(activeClient),

  getTickets: (): Promise<Ticket[]> =>
    activeClient ? activeClient.getTickets() : window.electronAPI.getTickets(),

  createTicket: (ticket: Ticket): Promise<Ticket> =>
    activeClient ? activeClient.createTicket(ticket) : window.electronAPI.createTicket(ticket),

  updateTicketStatus: async (id: string, status: TicketStatus): Promise<Ticket> =>
    activeClient
      ? activeClient.updateTicket(id, { status })
      : window.electronAPI.updateTicketStatus(id, status),

  updateTicket: (ticket: Ticket): Promise<Ticket> =>
    activeClient
      ? activeClient.updateTicket(ticket.id, ticket)
      : window.electronAPI.updateTicket(ticket),

  addComment: (ticketId: string, message: string, isInternal = false): Promise<Ticket> => {
    if (activeClient) return activeClient.addComment(ticketId, message, isInternal);
    throw new Error('Comments API requires server mode');
  },

  getSolutions: (): Promise<Solution[]> =>
    activeClient ? activeClient.getSolutions() : window.electronAPI.getSolutions(),

  createSolution: (solution: Omit<Solution, 'id'>): Promise<Solution> =>
    activeClient
      ? activeClient.createSolution(solution)
      : window.electronAPI.createSolution(solution),

  findSolutions: async (query: string): Promise<Solution[]> => {
    if (!activeClient) return window.electronAPI.findSolutions(query);
    const all = await activeClient.getSolutions();
    const terms = (query || '').toLowerCase().split(/\s+/).filter((t) => t.length > 2);
    if (terms.length === 0) return [];
    return all.filter((s) =>
      terms.some((t) =>
        `${s.problemDescription} ${(s.tags || []).join(' ')}`.toLowerCase().includes(t)
      )
    );
  },

  getAutomationRules: (): Promise<AutomationRule[]> =>
    activeClient ? activeClient.getAutomationRules() : window.electronAPI.getAutomationRules(),

  createAutomationRule: (
    rule: Omit<AutomationRule, 'id' | 'executionCount'>
  ): Promise<AutomationRule> =>
    activeClient
      ? activeClient.createAutomationRule(rule)
      : window.electronAPI.createAutomationRule(rule),

  updateAutomationRule: async (rule: AutomationRule): Promise<AutomationRule> => {
    if (activeClient) {
      await activeClient.updateAutomationRule(rule);
      return rule;
    }
    return window.electronAPI.updateAutomationRule(rule);
  },

  deleteAutomationRule: async (id: string): Promise<boolean> => {
    if (activeClient) {
      await activeClient.deleteAutomationRule(id);
      return true;
    }
    return window.electronAPI.deleteAutomationRule(id);
  },

  getAuditLogs: (): Promise<AuditLog[]> =>
    activeClient ? activeClient.getAuditLogs() : window.electronAPI.getAuditLogs(),

  aiChat: (message: string, history: any[], screenshot?: string): Promise<string> =>
    activeClient
      ? activeClient.aiChat(message, history, screenshot)
      : window.electronAPI.aiChat(message, history, screenshot),

  categorizeAndPrioritize: (title: string, description: string) =>
    activeClient
      ? activeClient.aiTriage(title, description)
      : window.electronAPI.categorizeAndPrioritize(title, description),

  askAboutTicket: (ticket: Ticket, question: string) =>
    activeClient
      ? activeClient.aiTicketAssist('ask', ticket, question)
      : window.electronAPI.askAboutTicket(ticket, question),

  draftAiResponse: (ticket: Ticket) =>
    activeClient
      ? activeClient.aiTicketAssist('draft', ticket)
      : window.electronAPI.draftAiResponse(ticket),

  summarizeTicket: (ticket: Ticket) =>
    activeClient
      ? activeClient.aiTicketAssist('summarize', ticket)
      : window.electronAPI.summarizeTicket(ticket),

  generateKbArticle: (ticket: Ticket) =>
    activeClient
      ? activeClient.aiTicketAssist('kb', ticket)
      : window.electronAPI.generateKbArticle(ticket),

  getSystemHealth: (tickets: Ticket[]) =>
    activeClient ? activeClient.aiSystemHealth() : window.electronAPI.getSystemHealth(tickets),

  startConversation: (
    videoBase64: string,
    prompt: string,
    history?: Array<{ role: 'user' | 'assistant'; text: string }>
  ) =>
    activeClient
      ? activeClient.aiDiagnose(prompt, history, videoBase64)
      : window.electronAPI.startConversation(videoBase64, prompt, history),
};

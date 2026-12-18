import type {
  Ticket,
  TicketStatus,
  Solution,
  RemoteSession,
  AutomationRule,
  AuditLog,
  AppSettings,
  UpdateSettingsPayload,
  SystemDiagnostics,
  SystemMetrics,
  ConversationResult,
  SearchFilterCriteria,
  SupportBundleAnalysis,
} from './types';

export interface DesktopCapturerSourceLike {
  id: string;
  name: string;
}

export interface ElectronApi {
  getScreenSources: (opts: { types: Array<'screen' | 'window'> }) => Promise<DesktopCapturerSourceLike[]>;
  send: (channel: string, data: any) => void;

  // Tickets & Knowledge Base
  getTickets: () => Promise<Ticket[]>;
  createTicket: (ticket: Ticket) => Promise<Ticket>;
  updateTicketStatus: (id: string, status: TicketStatus) => Promise<Ticket>;
  updateTicket: (ticket: Ticket) => Promise<Ticket>;
  getTicketById: (id: string) => Promise<Ticket | undefined>;
  getSolutions: () => Promise<Solution[]>;
  createSolution: (solution: Omit<Solution, 'id'>) => Promise<Solution>;
  findSolutions: (problemDescription: string) => Promise<Solution[]>;

  // Remote Sessions
  upsertRemoteSession: (session: RemoteSession) => Promise<RemoteSession>;
  getRemoteSession: (ticketId: string) => Promise<RemoteSession | undefined>;
  deleteRemoteSession: (ticketId: string) => Promise<void>;

  // Settings, Automation & Audit
  getSettings: () => Promise<AppSettings>;
  updateSettings: (settings: UpdateSettingsPayload) => Promise<AppSettings>;
  generateMockData: () => Promise<boolean>;
  exportSupportBundle: () => Promise<boolean>;
  exportAuditReport: (format?: 'json' | 'csv') => Promise<boolean>;
  getAuditLogs: () => Promise<AuditLog[]>;
  getAutomationRules: () => Promise<AutomationRule[]>;
  createAutomationRule: (rule: Omit<AutomationRule, 'id' | 'executionCount'>) => Promise<AutomationRule>;
  updateAutomationRule: (rule: AutomationRule) => Promise<AutomationRule>;
  deleteAutomationRule: (id: string) => Promise<boolean>;

  // System & Commands
  executeCommand: (commands: string[]) => Promise<{ stdout: string; stderr: string }>;
  getSystemDiagnostics: () => Promise<SystemDiagnostics>;
  getSystemMetrics: () => Promise<SystemMetrics>;
  getAgentStatus?: () => Promise<{
    enrolled: boolean;
    serverUrl?: string;
    deviceId?: string;
    organizationName?: string;
    lastHeartbeatAt?: string;
    lastError?: string;
  }>;
  enrollAgent?: (
    serverUrl: string,
    enrollmentToken: string
  ) => Promise<{
    enrolled: boolean;
    serverUrl?: string;
    deviceId?: string;
    organizationName?: string;
  }>;
  getInputDriverStatus?: () => Promise<{
    name: string;
    available: boolean;
    armed: boolean;
    binaryPath?: string;
    platform: string;
  }>;
  setRemoteControlArmed?: (armed: boolean) => Promise<{
    name: string;
    available: boolean;
    armed: boolean;
    platform: string;
  }>;
  executeInputAction?: (action: any) => Promise<{ ok: boolean; error?: string }>;
  getDisplays?: () => Promise<
    Array<{
      id: string;
      index: number;
      label: string;
      primary: boolean;
      bounds: { x: number; y: number; width: number; height: number };
      scaleFactor: number;
    }>
  >;
  setPrivacyCurtain?: (enabled: boolean) => Promise<{ enabled: boolean; monitors: number }>;
  showClickPreview?: (payload: { x: number; y: number; label?: string }) => Promise<{ ok: boolean }>;
  getUiTree?: () => Promise<{
    ok: boolean;
    windowTitle?: string;
    openWindows?: Array<{ title: string; processName: string; isForeground?: boolean }>;
    elements: Array<{
      name: string;
      controlType: string;
      x: number;
      y: number;
      width: number;
      height: number;
      isEnabled?: boolean;
      focused?: boolean;
      value?: string | null;
    }>;
  }>;
  getScreenOcr?: () => Promise<{
    ok: boolean;
    blocks: Array<{ text: string; x: number; y: number; width: number; height: number }>;
  }>;

  // AI Operations
  aiChat: (message: string, history: any[], screenshot?: string) => Promise<string>;
  categorizeAndPrioritize: (
    title: string,
    description: string
  ) => Promise<{ priority: 'Low' | 'Medium' | 'High'; category: string; sentiment?: 'Frustrated' | 'Neutral' | 'Positive' }>;
  askAboutTicket: (ticket: Ticket, question: string) => Promise<string>;
  draftAiResponse: (ticket: Ticket) => Promise<string>;
  summarizeTicket: (ticket: Ticket) => Promise<string>;
  generateKbArticle: (ticket: Ticket) => Promise<string>;
  getSystemHealth: (tickets: Ticket[]) => Promise<{ status: string; summary: string; risks: string[] }>;
  rootCauseAnalysis: (ticket: Ticket) => Promise<string>;
  parseSearchQuery: (query: string) => Promise<SearchFilterCriteria>;
  semanticSearchKb: (query: string, solutions: Solution[]) => Promise<Solution[]>;
  analyzeSupportBundle: () => Promise<SupportBundleAnalysis | null>;
  startConversation: (
    videoBase64: string,
    prompt: string,
    history?: Array<{ role: 'user' | 'assistant'; text: string }>
  ) => Promise<ConversationResult>;

  // Event Listeners (return unsubscribe function)
  onAIOpsNotification: (callback: (data: { title: string; message: string }) => void) => () => void;
  onNavigate: (callback: (page: string) => void) => () => void;
  onRemoteKillSwitch?: (callback: () => void) => () => void;
}

declare global {
  interface Window {
    electronAPI: ElectronApi;
  }
}

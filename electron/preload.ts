import { contextBridge, ipcRenderer } from 'electron';

const validSendChannels = [
  'robot-input-action',
  'robot-mouse-move',
  'robot-mouse-click',
  'robot-key-tap',
];

contextBridge.exposeInMainWorld('electronAPI', {
  // Screen capture
  getScreenSources: (opts: { types: Array<'screen' | 'window'> }) =>
    ipcRenderer.invoke('desktop-capturer-get-sources', opts),

  // Tickets & Knowledge Base
  getTickets: () => ipcRenderer.invoke('db-get-tickets'),
  createTicket: (ticket: any) => ipcRenderer.invoke('db-create-ticket', ticket),
  updateTicketStatus: (id: string, status: string) =>
    ipcRenderer.invoke('db-update-ticket-status', id, status),
  updateTicket: (ticket: any) => ipcRenderer.invoke('db-update-ticket', ticket),
  getTicketById: (id: string) => ipcRenderer.invoke('db-get-ticket-by-id', id),
  getSolutions: () => ipcRenderer.invoke('db-get-solutions'),
  createSolution: (solution: any) => ipcRenderer.invoke('db-create-solution', solution),
  findSolutions: (problemDescription: string) =>
    ipcRenderer.invoke('db-find-solutions', problemDescription),

  // Remote Sessions
  upsertRemoteSession: (session: any) => ipcRenderer.invoke('db-upsert-remote-session', session),
  getRemoteSession: (ticketId: string) => ipcRenderer.invoke('db-get-remote-session', ticketId),
  deleteRemoteSession: (ticketId: string) => ipcRenderer.invoke('db-delete-remote-session', ticketId),

  // Settings, Automation & Audit
  getSettings: () => ipcRenderer.invoke('db-get-settings'),
  updateSettings: (settings: any) => ipcRenderer.invoke('db-update-settings', settings),
  generateMockData: () => ipcRenderer.invoke('db-generate-mock-data'),
  exportSupportBundle: () => ipcRenderer.invoke('export-support-bundle'),
  exportAuditReport: (format: 'json' | 'csv' = 'json') =>
    ipcRenderer.invoke('export-audit-report', format),
  getAuditLogs: () => ipcRenderer.invoke('db-get-audit-logs'),
  getAutomationRules: () => ipcRenderer.invoke('db-get-automation-rules'),
  createAutomationRule: (rule: any) => ipcRenderer.invoke('db-create-automation-rule', rule),
  updateAutomationRule: (rule: any) => ipcRenderer.invoke('db-update-automation-rule', rule),
  deleteAutomationRule: (id: string) => ipcRenderer.invoke('db-delete-automation-rule', id),

  // System & Commands
  executeCommand: (commands: string[]) => ipcRenderer.invoke('execute-command', commands),
  getSystemDiagnostics: () => ipcRenderer.invoke('get-system-diagnostics'),
  getSystemMetrics: () => ipcRenderer.invoke('get-system-metrics'),
  getAgentStatus: () => ipcRenderer.invoke('agent-get-status'),
  enrollAgent: (serverUrl: string, enrollmentToken: string) =>
    ipcRenderer.invoke('agent-enroll', { serverUrl, enrollmentToken }),
  getInputDriverStatus: () => ipcRenderer.invoke('input-get-status'),
  setRemoteControlArmed: (armed: boolean) => ipcRenderer.invoke('input-set-armed', armed),
  executeInputAction: (action: any) => ipcRenderer.invoke('input-execute', action),
  getDisplays: () => ipcRenderer.invoke('get-displays'),
  setPrivacyCurtain: (enabled: boolean) => ipcRenderer.invoke('set-privacy-curtain', enabled),
  showClickPreview: (payload: { x: number; y: number; label?: string }) =>
    ipcRenderer.invoke('show-click-preview', payload),
  getUiTree: () => ipcRenderer.invoke('get-ui-tree'),
  getScreenOcr: () => ipcRenderer.invoke('get-screen-ocr'),

  // AI Operations
  aiChat: (message: string, history: any[], screenshot?: string) =>
    ipcRenderer.invoke('ai-chat', { message, history, screenshot }),
  categorizeAndPrioritize: (title: string, description: string) =>
    ipcRenderer.invoke('ai-categorize-prioritize', { title, description }),
  askAboutTicket: (ticket: any, question: string) =>
    ipcRenderer.invoke('ai-ask-about-ticket', { ticket, question }),
  draftAiResponse: (ticket: any) => ipcRenderer.invoke('ai-draft-response', ticket),
  summarizeTicket: (ticket: any) => ipcRenderer.invoke('ai-summarize-ticket', ticket),
  generateKbArticle: (ticket: any) => ipcRenderer.invoke('ai-generate-kb-article', ticket),
  getSystemHealth: (tickets: any) => ipcRenderer.invoke('ai-get-system-health', tickets),
  rootCauseAnalysis: (ticket: any) => ipcRenderer.invoke('ai-root-cause-analysis', ticket),
  parseSearchQuery: (query: string) => ipcRenderer.invoke('ai-parse-search-query', query),
  semanticSearchKb: (query: string, solutions: any[]) =>
    ipcRenderer.invoke('ai-semantic-search-kb', { query, solutions }),
  analyzeSupportBundle: () => ipcRenderer.invoke('ai-analyze-support-bundle'),
  startConversation: (
    videoBase64: string,
    prompt: string,
    history?: Array<{ role: 'user' | 'assistant'; text: string }>
  ) => ipcRenderer.invoke('ai-start-conversation', { videoBase64, prompt, history }),

  // Event Listeners
  onAIOpsNotification: (callback: (data: { title: string; message: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { title: string; message: string }) =>
      callback(data);
    ipcRenderer.on('aiops-notification', listener);
    return () => ipcRenderer.removeListener('aiops-notification', listener);
  },
  onNavigate: (callback: (page: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, page: string) => callback(page);
    ipcRenderer.on('navigate-to', listener);
    return () => ipcRenderer.removeListener('navigate-to', listener);
  },
  onRemoteKillSwitch: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('remote-kill-switch', listener);
    return () => ipcRenderer.removeListener('remote-kill-switch', listener);
  },

  // Remote control input actions
  send: (channel: string, data: any) => {
    if (validSendChannels.includes(channel)) {
      ipcRenderer.send(channel, data);
    }
  },
});

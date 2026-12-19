import type {
  Ticket,
  TicketStatus,
  Solution,
  AutomationRule,
  AuditLog,
  ConversationResult,
} from '../types';

export type ServerUserRole = 'end_user' | 'technician' | 'org_admin';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  avatar: string;
  role: ServerUserRole;
}

export type AiProviderType =
  | 'builtin'
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'ollama'
  | 'colab_gpu'
  | 'openai_compatible';

export interface AuthOrganization {
  id: string;
  name: string;
  aiOpsPolicy: 'manual' | 'autonomous';
  aiProvider?: AiProviderType;
  aiModel?: string;
  aiBaseUrl?: string;
  hasAiApiKey?: boolean;
  hasGeminiApiKey: boolean;
  enrollmentToken?: string;
  webhookSecret?: string;
}

export interface AiBenchmarkReport {
  provider: string;
  model: string;
  totalCases: number;
  passedCases: number;
  scorePercent: number;
  autoResolveAccuracy: number;
  safeEscalationAccuracy: number;
  piiRedactionPassed: boolean;
  avgLatencyMs: number;
  results: Array<{
    id: string;
    scenario: string;
    expectedAction: 'resolve' | 'escalate';
    actualAction: 'resolve' | 'escalate';
    passed: boolean;
    confidence: number;
    engineUsed: string;
    triageCategory: string;
    triagePriority: string;
    latencyMs: number;
  }>;
}

export interface LicenseStatus {
  planId: string;
  displayName: string;
  billingType: 'free' | 'subscription' | 'perpetual';
  licensedTo: string | null;
  licenseId: string | null;
  issuedAt: string | null;
  updatesUntil: string | null;
  expiresAt: string | null;
  isValid: boolean;
  maxEndpoints: number | null;
  maxTechnicians: number | null;
  currentEndpoints: number;
  currentTechnicians: number;
  features: {
    autonomousAi: boolean;
    chatBots: boolean;
    batchPlaybooks: boolean;
    ssoAndScim: boolean;
    itsmIntegrations: boolean;
    whiteLabel: boolean;
  };
}

export interface AiResolutionMetrics {
  aiResolvedCount: number;
  aiAutonomousCount?: number;
  aiGuidedCount?: number;
  humanResolvedCount?: number;
  aiTotalResolvedCount?: number;
  totalResolvedCount?: number;
  aiSharePercent?: number;
  humanSharePercent?: number;
  avgAiResolutionSec?: number | null;
  avgHumanResolutionSec?: number | null;
  verifiedCount: number;
  reopenedCount: number;
  pendingCount: number;
  verifiedAccuracyPercent: number | null;
  reopenRatePercent: number;
}

export interface AuthSession {
  serverUrl: string;
  token: string;
  user: AuthUser;
  organization: AuthOrganization;
}

export interface ManagedDevice {
  id: string;
  organizationId: string;
  hostname: string;
  osPlatform: string;
  osDistro?: string;
  osRelease?: string;
  arch?: string;
  cpuModel?: string;
  totalMemory?: string;
  loggedInUser?: string;
  ipAddress?: string;
  agentVersion?: string;
  deviceGroup?: string;
  tags?: string[];
  unattendedEnabled?: boolean;
  servicePrivilege?: string;
  cpuUsage: number;
  memUsage: number;
  diskUsage: number;
  lastSeenAt: string;
  createdAt: string;
  online: boolean;
}

export interface DeviceCommandRecord {
  id: string;
  deviceId: string;
  command: string;
  issuedBy: string;
  status: 'pending' | 'completed' | 'failed' | 'blocked';
  stdout: string;
  stderr: string;
  createdAt: string;
  completedAt?: string;
}

export interface OrgMember {
  id: string;
  email: string;
  name: string;
  avatar: string;
  role: ServerUserRole;
  createdAt: string;
}

const SESSION_STORAGE_KEY = 'fixdesk_cloud_session_v1';

export function getDefaultServerUrl(): string {
  if (typeof window !== 'undefined') {
    const envUrl = (import.meta as any).env?.VITE_API_URL;
    if (envUrl) return String(envUrl).replace(/\/$/, '');
    if (window.location.protocol.startsWith('http') && window.location.port !== '5173') {
      return window.location.origin;
    }
  }
  return 'http://localhost:4000';
}

export function loadSavedSession(): AuthSession | null {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as AuthSession;
  } catch {
    return null;
  }
}

export function saveSession(session: AuthSession | null) {
  try {
    if (!session) localStorage.removeItem(SESSION_STORAGE_KEY);
    else localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Ignore storage errors
  }
}

export class FixDeskApiClient {
  private ws: WebSocket | null = null;
  private listeners = new Map<string, Set<(payload: any) => void>>();

  constructor(private serverUrl: string, private token: string) {}

  getServerUrl() {
    return this.serverUrl;
  }

  getToken() {
    return this.token;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(`${this.serverUrl.replace(/\/$/, '')}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        ...(init.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data as T;
  }

  static async register(
    serverUrl: string,
    payload: { organizationName: string; name: string; email: string; password: string }
  ): Promise<AuthSession> {
    const res = await fetch(`${serverUrl.replace(/\/$/, '')}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Registration failed');
    const session: AuthSession = {
      serverUrl: serverUrl.replace(/\/$/, ''),
      token: data.token,
      user: data.user,
      organization: data.organization,
    };
    saveSession(session);
    return session;
  }

  static async login(
    serverUrl: string,
    payload: { email: string; password: string; totpCode?: string }
  ): Promise<AuthSession | { requires2fa: true }> {
    const res = await fetch(`${serverUrl.replace(/\/$/, '')}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 206 && data.requires2fa) {
      return { requires2fa: true };
    }
    if (!res.ok) throw new Error(data.error || 'Login failed');
    const session: AuthSession = {
      serverUrl: serverUrl.replace(/\/$/, ''),
      token: data.token,
      user: data.user,
      organization: data.organization,
    };
    saveSession(session);
    return session;
  }

  getBaseUrl(): string {
    return this.serverUrl.replace(/\/$/, '');
  }

  connectRealtime() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return;
    const wsBase = this.serverUrl.replace(/^http/i, 'ws').replace(/\/$/, '');
    this.ws = new WebSocket(`${wsBase}/ws?token=${encodeURIComponent(this.token)}`);
    this.ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(String(evt.data)) as { event?: string; payload?: any };
        if (!msg.event) return;
        const handlers = this.listeners.get(msg.event);
        if (handlers) {
          handlers.forEach((fn) => fn(msg.payload));
        }
      } catch {
        // Ignore malformed frame
      }
    };
  }

  disconnectRealtime() {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  on(event: string, handler: (payload: any) => void): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
    };
  }

  sendRealtime(event: string, payload: unknown) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ event, payload }));
    }
  }

  // Auth / Org
  getMe() {
    return this.request<{ user: AuthUser; organization: AuthOrganization }>('/api/auth/me');
  }
  updateOrg(payload: {
    name?: string;
    aiOpsPolicy?: 'manual' | 'autonomous';
    geminiApiKey?: string;
    aiProvider?: AiProviderType;
    aiModel?: string;
    aiBaseUrl?: string;
    aiApiKey?: string;
    clearAiApiKey?: boolean;
  }) {
    return this.request<AuthOrganization>('/api/org', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }
  testAiProvider(payload?: {
    aiProvider?: AiProviderType;
    aiModel?: string;
    aiBaseUrl?: string;
    aiApiKey?: string;
  }) {
    return this.request<{
      ok: boolean;
      provider: AiProviderType;
      model: string;
      latencyMs: number;
      reply?: string;
      error?: string;
    }>('/api/ai/test', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
  }
  runAiBenchmark() {
    return this.request<AiBenchmarkReport>('/api/ai/benchmark', {
      method: 'POST',
    });
  }
  rotateEnrollmentToken() {
    return this.request<{ enrollmentToken: string }>('/api/org/enrollment-token/rotate', {
      method: 'POST',
    });
  }
  listOrgUsers() {
    return this.request<OrgMember[]>('/api/org/users');
  }
  createOrgUser(payload: { name: string; email: string; password: string; role: ServerUserRole }) {
    return this.request<OrgMember>('/api/org/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
  updateOrgUserRole(id: string, role: ServerUserRole) {
    return this.request<OrgMember>(`/api/org/users/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    });
  }
  deleteOrgUser(id: string) {
    return this.request<{ ok: boolean }>(`/api/org/users/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }
  getLicenseStatus() {
    return this.request<{ status: LicenseStatus; catalog: any[] }>('/api/org/license');
  }
  activateLicense(licenseKey: string) {
    return this.request<{ status: LicenseStatus }>('/api/org/license/activate', {
      method: 'POST',
      body: JSON.stringify({ licenseKey }),
    });
  }
  removeLicense() {
    return this.request<{ status: LicenseStatus }>('/api/org/license', {
      method: 'DELETE',
    });
  }

  // Tickets
  getTickets() {
    return this.request<Ticket[]>('/api/tickets');
  }
  createTicket(ticket: Partial<Ticket>) {
    return this.request<Ticket>('/api/tickets', {
      method: 'POST',
      body: JSON.stringify(ticket),
    });
  }
  updateTicket(id: string, patch: Partial<Ticket>) {
    return this.request<Ticket>(`/api/tickets/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  }
  addComment(ticketId: string, message: string, isInternal = false) {
    return this.request<Ticket>(`/api/tickets/${encodeURIComponent(ticketId)}/comments`, {
      method: 'POST',
      body: JSON.stringify({ message, isInternal }),
    });
  }
  bulkUpdateTicketStatus(ticketIds: string[], status: TicketStatus) {
    return this.request<{ updated: number }>('/api/tickets/bulk-status', {
      method: 'POST',
      body: JSON.stringify({ ticketIds, status }),
    });
  }

  // Devices
  reportAndFixTicket(payload: {
    title: string;
    description: string;
    category?: string;
    priority?: 'Low' | 'Medium' | 'High';
    deviceId?: string;
    preferredMode?: 'auto' | 'auto_fix' | 'guide_user' | 'escalate_human';
    stages?: Array<any>;
  }) {
    return this.request<{
      ticketId: string;
      createdNewTicket: boolean;
      modeChosen: 'auto_fix' | 'guide_user' | 'escalate_human';
      resolved: boolean;
      resolvedBy: 'ai_autonomous' | 'ai_guided' | 'human_engineer' | null;
      decision: any;
      summary: string;
      guideSteps: Array<{
        id: string;
        stepNumber: number;
        title: string;
        instruction: string;
        checkpoint: string;
        completed?: boolean;
      }>;
      verificationProof: any;
      assignedTechnician: string | null;
      queuedCommandIds: string[];
      ticket: Ticket;
    }>('/api/tickets/report-and-fix', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
  runTicketToFix(
    ticketId: string,
    payload: {
      preferredMode?: 'auto' | 'auto_fix' | 'guide_user' | 'escalate_human';
      deviceId?: string;
      stages?: Array<any>;
    }
  ) {
    return this.request<{
      ticketId: string;
      modeChosen: 'auto_fix' | 'guide_user' | 'escalate_human';
      resolved: boolean;
      resolvedBy: 'ai_autonomous' | 'ai_guided' | 'human_engineer' | null;
      summary: string;
      guideSteps: any[];
      verificationProof: any;
      assignedTechnician: string | null;
      ticket: Ticket;
    }>(`/api/tickets/${encodeURIComponent(ticketId)}/run-ticket-to-fix`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
  completeGuidedTicketFix(
    ticketId: string,
    payload: { completedStepIds?: string[]; note?: string }
  ) {
    return this.request<{
      ok: boolean;
      resolvedBy: 'ai_guided';
      proof: any;
      ticket: Ticket;
    }>(`/api/tickets/${encodeURIComponent(ticketId)}/complete-guided-fix`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  listDevices() {
    return this.request<ManagedDevice[]>('/api/devices');
  }
  queueDeviceCommand(deviceId: string, command: string) {
    return this.request<DeviceCommandRecord>(
      `/api/devices/${encodeURIComponent(deviceId)}/commands`,
      {
        method: 'POST',
        body: JSON.stringify({ command }),
      }
    );
  }
  listDeviceCommands(deviceId: string) {
    return this.request<DeviceCommandRecord[]>(
      `/api/devices/${encodeURIComponent(deviceId)}/commands`
    );
  }

  // KB, Automation, Audit, ICE, AI
  getSolutions() {
    return this.request<Solution[]>('/api/solutions');
  }
  createSolution(solution: Omit<Solution, 'id'>) {
    return this.request<Solution>('/api/solutions', {
      method: 'POST',
      body: JSON.stringify(solution),
    });
  }
  getAutomationRules() {
    return this.request<AutomationRule[]>('/api/automation-rules');
  }
  createAutomationRule(rule: Omit<AutomationRule, 'id' | 'executionCount'>) {
    return this.request<AutomationRule>('/api/automation-rules', {
      method: 'POST',
      body: JSON.stringify(rule),
    });
  }
  updateAutomationRule(rule: AutomationRule) {
    return this.request<{ ok: boolean }>(
      `/api/automation-rules/${encodeURIComponent(rule.id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(rule),
      }
    );
  }
  deleteAutomationRule(id: string) {
    return this.request<{ ok: boolean }>(`/api/automation-rules/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }
  getAuditLogs() {
    return this.request<AuditLog[]>('/api/audit-logs');
  }
  getIceServers() {
    return this.request<{ iceServers: RTCIceServer[] }>('/api/remote/ice-servers');
  }

  aiChat(message: string, history: any[], screenshot?: string) {
    return this.request<{ reply: string }>('/api/ai/chat', {
      method: 'POST',
      body: JSON.stringify({ message, history, screenshot }),
    }).then((r) => r.reply);
  }
  aiTriage(title: string, description: string) {
    return this.request<{
      priority: 'Low' | 'Medium' | 'High';
      category: string;
      sentiment: 'Frustrated' | 'Neutral' | 'Positive';
    }>('/api/ai/triage', {
      method: 'POST',
      body: JSON.stringify({ title, description }),
    });
  }
  aiTicketAssist(
    action: 'ask' | 'draft' | 'summarize' | 'rca' | 'kb',
    ticket: Ticket,
    question?: string
  ) {
    return this.request<{ result: string }>('/api/ai/ticket-assist', {
      method: 'POST',
      body: JSON.stringify({ action, ticket, question }),
    }).then((r) => r.result);
  }
  aiSystemHealth() {
    return this.request<{ status: string; summary: string; risks: string[] }>(
      '/api/ai/system-health',
      { method: 'POST' }
    );
  }
  aiDiagnose(
    prompt: string,
    history?: Array<{ role: 'user' | 'assistant'; text: string }>,
    videoBase64?: string
  ) {
    return this.request<ConversationResult>('/api/ai/diagnose', {
      method: 'POST',
      body: JSON.stringify({ prompt, history, videoBase64 }),
    });
  }

  // Playbooks, Computer Use & Semantic RAG
  listPlaybooks() {
    return this.request<
      Array<{ id: string; name: string; category: string; description: string; risk: string }>
    >('/api/playbooks');
  }
  runPlaybook(deviceId: string, playbookId: string) {
    return this.request<{ playbook: string; queued: DeviceCommandRecord[] }>(
      `/api/devices/${encodeURIComponent(deviceId)}/playbooks/${encodeURIComponent(playbookId)}/run`,
      { method: 'POST' }
    );
  }
  updateDeviceMeta(
    deviceId: string,
    payload: { deviceGroup?: string; tags?: string[]; unattendedEnabled?: boolean }
  ) {
    return this.request<{
      id: string;
      deviceGroup: string;
      tags: string[];
      unattendedEnabled: boolean;
    }>(`/api/devices/${encodeURIComponent(deviceId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }
  startUnattendedSession(deviceId: string) {
    return this.request<{ ok: boolean; sessionId: string; deviceId: string; hostname: string }>(
      `/api/devices/${encodeURIComponent(deviceId)}/unattended-session`,
      { method: 'POST' }
    );
  }
  listDevicePatches(deviceId: string) {
    return this.request<
      Array<{
        id: string;
        deviceId: string;
        packageId: string;
        name: string;
        currentVersion: string;
        availableVersion: string;
        severity: 'critical' | 'important' | 'moderate' | 'low';
        source: string;
        status: string;
        detectedAt: string;
      }>
    >(`/api/devices/${encodeURIComponent(deviceId)}/patches`);
  }
  triggerPatchScan(deviceId: string) {
    return this.request<{ ok: boolean; commandId: string }>(
      `/api/devices/${encodeURIComponent(deviceId)}/patches/scan`,
      { method: 'POST' }
    );
  }
  getFleetPatchSummary() {
    return this.request<{
      totalDevices: number;
      compliantDevices: number;
      devicesNeedingPatches: number;
      compliancePercent: number;
      totalPendingPatches: number;
      criticalCount: number;
      importantCount: number;
    }>('/api/patches/summary');
  }
  listPatchSchedules() {
    return this.request<
      Array<{
        id: string;
        name: string;
        deviceGroup: string;
        dayOfWeek: string;
        windowStartUtc: string;
        autoApproveSeverity: 'critical' | 'important' | 'all';
        rebootPolicy: 'never' | 'if_required' | 'always';
        enabled: boolean;
        createdAt: string;
      }>
    >('/api/patches/schedules');
  }
  createPatchSchedule(payload: {
    name: string;
    deviceGroup: string;
    dayOfWeek: string;
    windowStartUtc: string;
    autoApproveSeverity: 'critical' | 'important' | 'all';
    rebootPolicy: 'never' | 'if_required' | 'always';
  }) {
    return this.request<any>('/api/patches/schedules', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
  deletePatchSchedule(id: string) {
    return this.request<{ ok: boolean }>(`/api/patches/schedules/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }
  runBatchPlaybook(payload: { playbookId: string; deviceGroup?: string; deviceIds?: string[] }) {
    return this.request<{ targetCount: number; queuedCount: number; queued: any[] }>(
      '/api/devices/batch-playbook',
      { method: 'POST', body: JSON.stringify(payload) }
    );
  }
  autoResolveTicket(ticketId: string) {
    return this.request<{ ticket: Ticket; outcome: any; assignedTechnician: string | null }>(
      `/api/tickets/${encodeURIComponent(ticketId)}/auto-resolve`,
      { method: 'POST' }
    );
  }
  verifyTicketResolution(ticketId: string, verified: boolean, note?: string) {
    return this.request<{ ticket: Ticket; assignedTechnician: string | null }>(
      `/api/tickets/${encodeURIComponent(ticketId)}/verify-resolution`,
      { method: 'POST', body: JSON.stringify({ verified, note }) }
    );
  }
  getAiMetrics() {
    return this.request<AiResolutionMetrics>('/api/org/ai-metrics');
  }
  semanticSearchSolutions(query: string, topK = 5) {
    return this.request<Array<Solution & { relevanceScore?: number }>>(
      '/api/solutions/semantic-search',
      { method: 'POST', body: JSON.stringify({ query, topK }) }
    );
  }
  proposeComputerUseStep(payload: {
    goal: string;
    platform?: string;
    screenshotBase64?: string;
    previousScreenshotBase64?: string;
    previousSteps?: string[];
    stepHistory?: Array<{
      action: string;
      targetLabel?: string;
      x?: number;
      y?: number;
      text?: string;
      key?: string;
      modifiers?: string[];
      screenDiffPct?: number;
      localDiffPct?: number;
      decision?: 'approved' | 'auto_approved' | 'rejected' | 'aborted';
      reasoning?: string;
    }>;
    lastScreenDiffPct?: number;
    lastLocalDiffPct?: number;
    screenResolution?: { width: number; height: number };
    displayBounds?: { x: number; y: number; width: number; height: number };
    uiTree?: Array<{
      id?: number;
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
    ocrBlocks?: Array<{ text: string; x: number; y: number; width: number; height: number }>;
    openWindows?: Array<{ title: string; processName: string; isForeground?: boolean }>;
    failedTargets?: Array<{ x?: number; y?: number; targetName?: string }>;
    preferNativeInvoke?: boolean;
    windowTitle?: string;
    sessionId?: string;
    ticketId?: string;
  }) {
    return this.request<{
      stepId?: string;
      action:
        | 'run_playbook'
        | 'batch'
        | 'focus_window'
        | 'window_action'
        | 'launch_url'
        | 'launch_app'
        | 'ui_invoke'
        | 'ui_toggle'
        | 'ui_set_value'
        | 'ui_select'
        | 'ui_read_value'
        | 'ui_expand_tree'
        | 'ui_scroll_into_view'
        | 'ui_click_tray'
        | 'read_clipboard'
        | 'preflight_check'
        | 'paste_text'
        | 'wait_for_ui'
        | 'wait_for_screen_stable'
        | 'hover'
        | 'click'
        | 'double_click'
        | 'right_click'
        | 'drag'
        | 'type'
        | 'key'
        | 'hotkey'
        | 'scroll'
        | 'wait'
        | 'done'
        | 'escalate';
      requiresApproval: true;
      autoApproveEligible: boolean;
      riskLevel: 'low' | 'medium' | 'high';
      safetyReason: string;
      blockedBySafety?: boolean;
      confidence: number;
      reasoning: string;
      targetLabel?: string;
      expectedOutcome?: string;
      playbookId?: string;
      x?: number;
      y?: number;
      fromX?: number;
      fromY?: number;
      displayBounds?: { x: number; y: number; width: number; height: number };
      clauseIndex?: number;
      totalClauses?: number;
      text?: string;
      pressEnter?: boolean;
      replaceExisting?: boolean;
      key?: string;
      modifiers?: Array<'ctrl' | 'shift' | 'alt' | 'meta'>;
      chainedActions?: Array<{
        type: string;
        x?: number;
        y?: number;
        text?: string;
        pressEnter?: boolean;
        replaceExisting?: boolean;
        key?: string;
        modifiers?: string[];
        keys?: string[];
        durationMs?: number;
      }>;
      elementId?: number;
      snappedElement?: string;
      windowTitle?: string;
      windowOp?: 'maximize' | 'minimize' | 'restore' | 'close';
      url?: string;
      appName?: string;
      targetName?: string;
      optionValue?: string;
      readValue?: string;
      controlType?: string;
      nativeInvokeSpec?: {
        mode: 'ui_invoke' | 'ui_toggle' | 'ui_set_value';
        targetName: string;
        controlType?: string;
      };
      recoveryStrategy?: string;
      scrollDeltaY?: number;
      scrollDeltaX?: number;
      waitMs?: number;
      needsZoomRefine?: boolean;
      zoomBox?: { x: number; y: number; width: number; height: number };
      alternativeShortcut?: string;
      stuckWarning?: string;
      providerUsed: string;
    }>('/api/ai/computer-use-step', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
  getComputerUseCapabilities() {
    return this.request<{
      version: string;
      benchmarkScenarios: number;
      rustPrimitivesCount: number;
      rustPrimitives: string[];
      planningStages: string[];
      safetyGuarantees: string[];
      activeProvider: string;
      activeModel: string;
      rustInputBinaryReady: boolean;
    }>('/api/ai/computer-use-capabilities');
  }
  runComputerUseBenchmark() {
    return this.request<{
      version: '13.0';
      totalScenarios: number;
      passedScenarios: number;
      scorePercent: number;
      averageLatencyMs: number;
      results: Array<{
        id: string;
        capability: string;
        passed: boolean;
        detail: string;
        latencyMs: number;
      }>;
    }>('/api/ai/computer-use-benchmark', { method: 'POST' });
  }
  runComputerUseEpisode(payload: {
    goal: string;
    platform?: string;
    maxSteps?: number;
    allowMediumAutoApprove?: boolean;
    preferNativeInvoke?: boolean;
    stages?: Array<{
      windowTitle?: string;
      openWindows?: Array<{ title: string; processName: string; isForeground?: boolean }>;
      uiTree?: Array<any>;
      ocrBlocks?: Array<any>;
      screenDiffPct?: number;
      localDiffPct?: number;
    }>;
  }) {
    return this.request<{
      status: string;
      goal: string;
      stepsExecuted: number;
      subTasks: any[];
      trace: any[];
      failedTargets: any[];
      compiledRecipe?: any;
      summary: string;
    }>('/api/ai/computer-use-episode', { method: 'POST', body: JSON.stringify(payload) });
  }
  classifySupportDecision(payload: {
    title?: string;
    message: string;
    channel?: 'skype' | 'teams' | 'slack' | 'clickup' | 'email' | 'portal';
    hasOnlineDevice?: boolean;
    previousAttempts?: number;
  }) {
    return this.request<{
      route: 'fix_via_kb' | 'fix_via_device_playbook' | 'fix_via_computer_use' | 'escalate_to_it_admin';
      confidence: number;
      scores: Record<string, number>;
      recommendedPlaybookId?: string;
      computerUseGoal?: string;
      escalateReason?: string;
      hardSafetyTriggered: boolean;
      engineUsed: string;
      reasons: string[];
      latencyMs: number;
    }>('/api/ai/classify-decision', { method: 'POST', body: JSON.stringify(payload) });
  }
  runDecisionBenchmark() {
    return this.request<{
      totalCases: number;
      passedCases: number;
      accuracyPercent: number;
      averageLatencyMs: number;
      results: Array<{
        id: string;
        message: string;
        expected: string;
        actual: string;
        confidence: number;
        passed: boolean;
      }>;
    }>('/api/ai/decision-benchmark', { method: 'POST' });
  }
  previewComputerUseRecipe(recipeId: string, goal?: string) {
    return this.request<{
      recipeId: string;
      name: string;
      extractedParameters: Record<string, string>;
      hasHighRiskOrBlocked: boolean;
      steps: Array<{
        stepIndex: number;
        action: string;
        label?: string;
        text?: string;
        riskLevel: string;
        blockedBySafety: boolean;
        safetyReason: string;
      }>;
    }>(`/api/computer-use/recipes/${encodeURIComponent(recipeId)}/preview`, {
      method: 'POST',
      body: JSON.stringify({ goal }),
    });
  }
  runDeviceComputerUse(deviceId: string, goal: string, maxSteps = 4) {
    return this.request<{
      deviceId: string;
      hostname: string;
      platform: string;
      goal: string;
      subTasks: any[];
      plannedSteps: any[];
      queuedPlaybooks: Array<{ playbookId: string; commandCount: number }>;
    }>(`/api/devices/${encodeURIComponent(deviceId)}/computer-use-run`, {
      method: 'POST',
      body: JSON.stringify({ goal, maxSteps }),
    });
  }
  verifyComputerUseOutcome(payload: {
    goal: string;
    executedAction: string;
    targetLabel?: string;
    expectedOutcome?: string;
    typedText?: string;
    beforeWindowTitle?: string;
    afterWindowTitle?: string;
    beforeUiTree?: Array<any>;
    afterUiTree?: Array<any>;
    afterOcrBlocks?: Array<any>;
    expectedTextPresent?: string;
    expectedTextAbsent?: string;
    expectedWindowTitle?: string;
    screenDiffPct?: number;
    localDiffPct?: number;
    beforeScreenshotBase64?: string;
    afterScreenshotBase64?: string;
  }) {
    return this.request<{
      verified: boolean;
      status: 'achieved' | 'progressed' | 'no_effect' | 'unexpected_dialog' | 'uac_or_error';
      confidence: number;
      summary: string;
      nextHint?: string;
      windowChanged?: boolean;
      addedControls?: string[];
      removedControls?: string[];
      errorIndicators?: string[];
      verifiedBy: 'uia-diff' | 'roi-visual' | 'vision-llm';
    }>('/api/ai/computer-use-verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
  refineComputerUseTarget(payload: {
    goal: string;
    targetLabel: string;
    cropBox: { x: number; y: number; width: number; height: number };
    croppedScreenshotBase64?: string;
    initialX?: number;
    initialY?: number;
  }) {
    return this.request<{
      x: number;
      y: number;
      localX: number;
      localY: number;
      confidence: number;
      reasoning: string;
      refinedByVision: boolean;
    }>('/api/ai/computer-use-refine', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
  recordComputerUseDecision(payload: {
    stepId?: string;
    decision: 'approved' | 'auto_approved' | 'rejected' | 'aborted';
    screenDiffPct?: number;
    x?: number;
    y?: number;
  }) {
    return this.request<{ ok: boolean }>('/api/ai/computer-use-record', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
  listComputerUseHistory(limit = 40) {
    return this.request<
      Array<{
        id: string;
        sessionId: string;
        ticketId?: string;
        actorName: string;
        goal: string;
        stepIndex: number;
        action: string;
        targetLabel?: string;
        coords?: { x: number; y: number; fromX?: number; fromY?: number };
        riskLevel: string;
        confidence: number;
        decision: string;
        screenDiffPct: number | null;
        reasoning?: string;
        providerUsed?: string;
        createdAt: string;
      }>
    >(`/api/computer-use/history?limit=${encodeURIComponent(String(limit))}`);
  }

  // Enterprise SSO, SCIM & Integrations
  getSsoConfig() {
    return this.request<any>('/api/org/sso');
  }
  saveSsoConfig(payload: any) {
    return this.request<any>('/api/org/sso', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }
  discoverSso(issuerUrl: string) {
    return this.request<{ ok: boolean; metadata?: any; error?: string }>('/api/org/sso/discover', {
      method: 'POST',
      body: JSON.stringify({ issuerUrl }),
    });
  }
  rotateScimToken() {
    return this.request<{ scimToken: string }>('/api/org/scim-token/rotate', { method: 'POST' });
  }
  listIntegrations() {
    return this.request<
      Array<{
        id: string;
        type: 'slack' | 'teams' | 'clickup' | 'jira' | 'servicenow' | 'webhook';
        name: string;
        endpointUrl: string;
        enabled: boolean;
      }>
    >('/api/org/integrations');
  }
  createIntegration(payload: {
    type: 'slack' | 'teams' | 'clickup' | 'jira' | 'servicenow' | 'webhook';
    name: string;
    endpointUrl: string;
    secret?: string;
    config?: Record<string, any>;
  }) {
    return this.request<any>('/api/org/integrations', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
  notifyTicketChannels(ticketId: string) {
    return this.request<{
      ok: boolean;
      deliveries: Array<{ name: string; type: string; ok: boolean; error?: string }>;
    }>(`/api/tickets/${encodeURIComponent(ticketId)}/notify-channels`, {
      method: 'POST',
    });
  }
  getOrgChannels() {
    return this.request<{
      botDisplayName: string;
      botHandle: string;
      slack: boolean;
      teams: boolean;
      skype: boolean;
      clickup: boolean;
      organizationName: string;
    }>('/api/org/channels');
  }
  updateOrgChannels(payload: {
    botDisplayName?: string;
    botHandle?: string;
    slack?: boolean;
    teams?: boolean;
    skype?: boolean;
    clickup?: boolean;
  }) {
    return this.request<{
      botDisplayName: string;
      botHandle: string;
      slack: boolean;
      teams: boolean;
      skype: boolean;
      clickup: boolean;
      organizationName: string;
    }>('/api/org/channels', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }
  simulateBotTurn(payload: {
    channel: 'slack' | 'teams' | 'skype' | 'clickup';
    conversationId: string;
    senderName: string;
    text: string;
  }) {
    return this.request<{
      ticketId: string;
      replyText: string;
      escalatedToHuman: boolean;
      assignedTechnician?: string;
      outcome: any;
    }>('/api/bots/simulate', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
  getIdentityConnector() {
    return this.request<{
      provider: 'simulation' | 'entra_id' | 'okta' | 'google_workspace';
      tenantOrDomain: string;
      clientId?: string;
      hasSecret: boolean;
      enabled: boolean;
      updatedAt: string | null;
    }>('/api/org/identity-connector');
  }
  saveIdentityConnector(payload: {
    provider: 'simulation' | 'entra_id' | 'okta' | 'google_workspace';
    tenantOrDomain?: string;
    clientId?: string;
    secret?: string;
    enabled?: boolean;
  }) {
    return this.request<any>('/api/org/identity-connector', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }
  executeIdentityAction(payload: {
    action:
      | 'unlock_account'
      | 'revoke_sessions'
      | 'trigger_password_reset'
      | 'reset_mfa'
      | 'lookup_user_licenses';
    targetEmail: string;
    ticketId?: string;
  }) {
    return this.request<{
      ok: boolean;
      provider: string;
      action: string;
      targetEmail: string;
      mode: 'live' | 'simulation';
      summary: string;
    }>('/api/identity/actions', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
  deleteIntegration(id: string) {
    return this.request<{ ok: boolean }>(`/api/org/integrations/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  // Password Reset (static unauthenticated helpers)
  static async forgotPassword(serverUrl: string, email: string): Promise<{ ok: boolean; message: string }> {
    const res = await fetch(`${serverUrl.replace(/\/$/, '')}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Could not send reset code');
    return data;
  }

  static async resetPassword(
    serverUrl: string,
    token: string,
    newPassword: string
  ): Promise<{ ok: boolean; message: string }> {
    const res = await fetch(`${serverUrl.replace(/\/$/, '')}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, newPassword }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Could not reset password');
    return data;
  }

  // Encrypted Backups & Automated Billing Orders
  createEncryptedBackup() {
    return this.request<{
      filename: string;
      sizeBytes: number;
      createdAt: string;
      encrypted: true;
    }>('/api/admin/backups/create', { method: 'POST' });
  }

  listEncryptedBackups() {
    return this.request<
      Array<{ filename: string; sizeBytes: number; createdAt: string; encrypted: true }>
    >('/api/admin/backups');
  }

  listBillingOrders() {
    return this.request<
      Array<{
        id: string;
        provider: string;
        externalRef: string;
        customerEmail: string;
        customerName: string;
        planId: string;
        amountMinor: number;
        currency: string;
        emailDelivered: boolean;
        autoActivated: boolean;
        createdAt: string;
      }>
    >('/api/billing/orders');
  }

  // Items 12, 13, 16, 18: AI Workflows, Goal Decomposition, ROI & SOP Ingest
  decomposeComputerUseGoal(goal: string, platform = 'win32') {
    return this.request<{
      goal: string;
      providerUsed: string;
      subTasks: Array<{ id: string; title: string; actionHint: string; checkpoint: string; status: 'pending' | 'completed' }>;
    }>('/api/ai/computer-use-decompose', {
      method: 'POST',
      body: JSON.stringify({ goal, platform }),
    });
  }
  listComputerUseRecipes() {
    return this.request<
      Array<{
        id: string;
        name: string;
        goalPattern: string;
        platform: string;
        steps: any[];
        successCount: number;
        createdBy: string;
        createdAt: string;
      }>
    >('/api/computer-use/recipes');
  }
  createComputerUseRecipe(payload: {
    name: string;
    goalPattern: string;
    platform?: string;
    steps: any[];
  }) {
    return this.request<any>('/api/computer-use/recipes', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
  deleteComputerUseRecipe(id: string) {
    return this.request<{ ok: boolean }>(`/api/computer-use/recipes/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }
  listSlaAlerts() {
    return this.request<
      Array<{
        ticketId: string;
        title: string;
        priority: string;
        assignedTo: string;
        slaDeadline: string;
        minutesRemaining: number;
        severity: 'breached' | 'warning';
      }>
    >('/api/org/sla-alerts');
  }
  deleteAsset(id: string) {
    return this.request<{ ok: boolean }>(`/api/assets/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }
  listForms() {
    return this.request<
      Array<{
        id: string;
        name: string;
        description: string;
        category: string;
        requiresApproval: boolean;
        approverEmail: string | null;
      }>
    >('/api/forms');
  }
  createForm(payload: {
    name: string;
    description?: string;
    category?: string;
    requiresApproval?: boolean;
    approverEmail?: string;
  }) {
    return this.request<any>('/api/forms', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
  listApprovals() {
    return this.request<any[]>('/api/approvals');
  }
  decideApproval(id: string, approved: boolean, note?: string) {
    return this.request<{ ok: boolean; status: string; ticketId: string }>(
      `/api/approvals/${encodeURIComponent(id)}/decide`,
      {
        method: 'POST',
        body: JSON.stringify({ approved, note }),
      }
    );
  }
  disableTotp2fa() {
    return this.request<{ ok: boolean; totpEnabled: boolean }>('/api/auth/2fa/disable', {
      method: 'POST',
    });
  }
  updateSecurityControls(payload: {
    ipAllowlist?: string[];
    brandName?: string;
    brandLogoUrl?: string;
  }) {
    return this.request<{ ok: boolean }>('/api/org/security-controls', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }
  getDbStatus() {
    return this.request<{
      activeEngine: string;
      sqlitePath: string;
      postgresConfigured: boolean;
      recommendedMode: string;
      supportsHotEncryptedBackups: boolean;
    }>('/api/admin/db-status');
  }
  getOrgRoiMetrics(minutes?: number, hourlyRate?: number) {
    const qs = new URLSearchParams();
    if (minutes) qs.set('minutes', String(minutes));
    if (hourlyRate) qs.set('hourlyRate', String(hourlyRate));
    return this.request<{
      totalTickets: number;
      aiResolvedTickets: number;
      verifiedAiTickets: number;
      deflectionRatePercent: number;
      hoursSaved: number;
      costSavedUsd: number;
      projectedAnnualSavingsUsd: number;
    }>(`/api/org/roi-metrics${qs.toString() ? `?${qs.toString()}` : ''}`);
  }
  ingestSopDocument(payload: { title: string; content: string; tags?: string[] }) {
    return this.request<{ documentTitle: string; chunksCreated: number; solutionIds: string[] }>(
      '/api/solutions/ingest-document',
      { method: 'POST', body: JSON.stringify(payload) }
    );
  }

  // Items 21-24: SLAs, IT Assets, Lifecycle & Approvals
  getSlaPolicy() {
    return this.request<any>('/api/org/sla-policies');
  }
  saveSlaPolicy(payload: any) {
    return this.request<any>('/api/org/sla-policies', { method: 'PUT', body: JSON.stringify(payload) });
  }
  listAssets() {
    return this.request<{ assets: any[]; summary: any }>('/api/assets');
  }
  createAsset(payload: any) {
    return this.request<{ id: string; ok: boolean }>('/api/assets', { method: 'POST', body: JSON.stringify(payload) });
  }
  runLifecycleWorkflow(payload: {
    type: 'onboarding' | 'offboarding';
    employeeName: string;
    employeeEmail: string;
    department?: string;
    deviceId?: string;
  }) {
    return this.request<{ ticketId: string; type: string; checklist: string[]; identityResults: any[] }>(
      '/api/workflows/lifecycle',
      { method: 'POST', body: JSON.stringify(payload) }
    );
  }

  // Items 26-30: MSP Console, Checkout, SOC 2 2FA/Audit Chain & Demo Sandbox
  listMspClients() {
    return this.request<{ clients: any[]; rollup: any }>('/api/msp/clients');
  }
  createMspClient(payload: { clientName: string; brandName?: string; monthlyRetainerUsd?: number }) {
    return this.request<any>('/api/msp/clients', { method: 'POST', body: JSON.stringify(payload) });
  }
  switchMspClient(clientOrgId: string) {
    return this.request<{ token: string; user: AuthUser; organization: AuthOrganization }>(
      `/api/msp/switch/${encodeURIComponent(clientOrgId)}`,
      { method: 'POST' }
    );
  }
  static async createCheckoutSession(
    serverUrl: string,
    payload: { provider: 'paystack' | 'lemonsqueezy' | 'stripe'; planId: string; email: string; organizationId?: string }
  ) {
    const res = await fetch(`${serverUrl.replace(/\/$/, '')}/api/billing/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Checkout failed');
    return data as { ok: boolean; checkoutUrl: string; amountUsd: number; reference: string; mode: string };
  }
  static async startDemoSandbox(serverUrl: string): Promise<AuthSession> {
    const res = await fetch(`${serverUrl.replace(/\/$/, '')}/api/auth/demo-sandbox`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Failed to launch demo sandbox');
    const session: AuthSession = {
      serverUrl: serverUrl.replace(/\/$/, ''),
      token: data.token,
      user: data.user,
      organization: data.organization,
    };
    saveSession(session);
    return session;
  }
  setupTotp2fa() {
    return this.request<{ secret: string; otpauthUri: string }>('/api/auth/2fa/setup', { method: 'POST' });
  }
  verifyTotp2fa(code: string) {
    return this.request<{ ok: boolean; totpEnabled: boolean }>('/api/auth/2fa/verify', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
  }
  revokeAllSessions() {
    return this.request<{ ok: boolean; message: string }>('/api/auth/revoke-sessions', { method: 'POST' });
  }
  getSecurityControls() {
    return this.request<{
      ipAllowlist: string[];
      brandName: string;
      brandLogoUrl: string;
      totpEnabled: boolean;
      auditChain: { valid: boolean; checkedCount: number; brokenEntryId?: string };
    }>('/api/org/security-controls');
  }
  verifyAuditChain() {
    return this.request<{ valid: boolean; checkedCount: number; brokenEntryId?: string }>(
      '/api/audit-logs/verify-chain'
    );
  }
}

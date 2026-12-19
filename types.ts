export enum TicketStatus {
  NEW = 'New',
  IN_PROGRESS = 'In Progress',
  RESOLVED = 'Resolved',
  NEEDS_ATTENTION = 'Needs Attention',
  AI_RESOLVED = 'AI Resolved',
  SELF_HEALED = 'Self-Healed',
}

export interface Activity {
  id: string;
  timestamp: string;
  type: 'status_change' | 'assignment' | 'note' | 'resolution';
  message: string;
  user: string;
}

export interface TicketAttachment {
  name: string;
  url: string;
  mimeType?: string;
  size?: number;
}

export interface Ticket {
  id: string;
  workspaceId?: string;
  title: string;
  description: string;
  category?: string;
  status: TicketStatus;
  reportedBy: string;
  assignedTo?: string;
  createdAt: string;
  resolution?: string;
  mitigationCommand?: string;
  videoUrl?: string;
  logs?: string[];
  priority: 'Low' | 'Medium' | 'High';
  sentiment?: 'Frustrated' | 'Neutral' | 'Positive';
  activities?: Activity[];
  attachments?: TicketAttachment[];
  customFields?: Record<string, any>;
  slaDeadline?: string;
  slaStatus?: 'Met' | 'Breached' | 'Warning';
  aiVerificationStatus?: 'pending' | 'verified' | 'reopened';
  aiVerificationNote?: string;
  resolvedBy?: 'ai_autonomous' | 'ai_guided' | 'human_engineer';
  fixMode?: 'auto_fix' | 'guide_user' | 'escalate_human';
  resolvedAt?: string;
  verificationProof?: {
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
    guideSteps?: Array<{
      id: string;
      stepNumber: number;
      title: string;
      instruction: string;
      checkpoint: string;
      completed?: boolean;
    }>;
    compiledRecipeName?: string;
  };
}

export interface CustomFieldDefinition {
  id: string;
  workspaceId: string;
  name: string;
  type: 'text' | 'number' | 'date' | 'dropdown';
  options?: string[];
  isRequired: boolean;
}

export interface SLAPolicy {
  id: string;
  workspaceId: string;
  name: string;
  priority: 'Low' | 'Medium' | 'High';
  responseTimeHours: number;
  resolutionTimeHours: number;
}

export interface LicenseInfo {
  status: 'trial' | 'active' | 'expired' | 'revoked';
  licenseKey: string;
  expiryDate: string;
  seats: number;
  activatedAt?: string;
}

export interface BackupConfig {
  autoBackupEnabled: boolean;
  frequency: 'daily' | 'weekly';
  lastBackupAt?: string;
  retentionDays: number;
  provider: 'local' | 's3';
}

export interface RecordedAction {
  type: 'move' | 'click' | 'key';
  payload: any;
}

export interface Solution {
  id: string;
  workspaceId?: string;
  sourceTicketId?: string;
  problemDescription: string;
  solutionDescription: string;
  tags?: string[];
  actions?: RecordedAction[];
  executableActions?: string[];
}

export interface AnalyticsData {
  totalTickets: number;
  resolvedTickets: number;
  automationRate: number;
  avgResolutionTime: string;
  commonIssues: { name: string; value: number }[];
  resolutionBy: { name: string; value: number }[];
}

export interface RemoteSession {
  ticketId: string;
  offer?: string;
  answer?: string;
  updatedAt: string;
}

export interface AnalysisResult {
  title: string;
  description: string;
  resolution: string | null;
  status: TicketStatus;
  priority: 'Low' | 'Medium' | 'High';
  sentiment?: 'Frustrated' | 'Neutral' | 'Positive';
  suggestedScript?: string[];
}

export type ConversationResult =
  | {
      type: 'analysis';
      data: AnalysisResult;
    }
  | {
      type: 'question';
      question: string;
    }
  | {
      type: 'error';
      message: string;
    };

export type AutomationTrigger =
  | 'TICKET_CREATED'
  | 'SYSTEM_METRIC_THRESHOLD'
  | 'USER_SENTIMENT_NEGATIVE'
  | 'SCHEDULED';

export type AutomationAction =
  | 'EXECUTE_SHELL'
  | 'ASSIGN_TICKET'
  | 'POST_NOTE'
  | 'SET_PRIORITY'
  | 'RESOLVE_TICKET';

export interface AutomationRule {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  isEnabled: boolean;
  trigger: AutomationTrigger;
  conditions: {
    field: string;
    operator: 'equals' | 'contains' | 'greater_than' | 'less_than';
    value: any;
  }[];
  actions: {
    type: AutomationAction;
    params: Record<string, any>;
  }[];
  executionCount: number;
  lastExecutedAt?: string;
}

export interface AuditLog {
  id: string;
  timestamp: string;
  user: string;
  command: string;
  outcome: 'Success' | 'Failure' | 'Blocked';
  reason?: string;
}

export interface AppSettings {
  role: 'staff' | 'admin';
  isDarkMode: boolean;
  userName: string;
  userAvatar: string;
  activeWorkspaceId: string;
  aiOpsPolicy: 'autonomous' | 'manual';
  autoLaunch: boolean;
  hasGeminiApiKey?: boolean;
  platform?: string;
  allowedCommands?: string[];
}

export interface UpdateSettingsPayload {
  role?: 'staff' | 'admin';
  isDarkMode?: boolean;
  userName?: string;
  userAvatar?: string;
  activeWorkspaceId?: string;
  aiOpsPolicy?: 'autonomous' | 'manual';
  autoLaunch?: boolean;
  geminiApiKey?: string;
}

export interface SystemDiagnostics {
  platform?: string;
  distro?: string;
  release?: string;
  arch?: string;
  totalMemory?: string;
  freeMemory?: string;
  cpuModel?: string;
  uptime?: string;
  timestamp?: string;
  error?: string;
}

export interface SystemMetrics {
  cpuUsage: number;
  memUsage: number;
  diskUsage: number;
}

export interface SearchFilterCriteria {
  status: TicketStatus | null;
  priority: 'Low' | 'Medium' | 'High' | null;
  category: string | null;
  timeRange: '24h' | '7d' | '30d' | null;
  keyword: string | null;
}

export interface SupportBundleAnalysis {
  analysis: string;
  fileName: string;
}

import React, { useState, useEffect } from 'react';
import { Card } from './common/Card';
import { SunIcon, MoonIcon, SpinnerIcon } from './icons/Icons';
import { useToast } from '../services/ToastContext';
import { TeamDeployment } from './TeamDeployment';
import { EnterpriseIntegrations } from './EnterpriseIntegrations';
import { EnterpriseOperationsPanel } from './EnterpriseOperationsPanel';
import {
  FixDeskApiClient,
  type AuthSession,
  type AuthOrganization,
  type AiProviderType,
  type AiBenchmarkReport,
  type LicenseStatus,
} from '../services/apiClient';

interface SettingsProps {
  role: 'staff' | 'admin';
  onRoleToggle: () => void;
  isDarkMode: boolean;
  onDarkModeToggle: () => void;
  userName: string;
  onUpdateProfile: (name: string) => void;
  activeWorkspaceId?: string;
  aiOpsPolicy?: 'autonomous' | 'manual';
  autoLaunch?: boolean;
  hasGeminiApiKey?: boolean;
  apiClient?: FixDeskApiClient | null;
  authSession?: AuthSession | null;
  onOrganizationUpdated?: (org: AuthOrganization) => void;
  onSwitchedWorkspace?: (session: AuthSession) => void;
  onRefreshData?: () => void;
}

type SettingsTab = 'general' | 'ai' | 'billing' | 'operations' | 'team' | 'integrations' | 'agent';

const PROVIDER_META: Array<{
  id: AiProviderType;
  label: string;
  subtitle: string;
  defaultModel: string;
  needsKey: boolean;
  needsBaseUrl: boolean;
  defaultBaseUrl?: string;
  keyPlaceholder?: string;
}> = [
  {
    id: 'builtin',
    label: 'FixDesk Built-in',
    subtitle: 'Zero external keys. 12 IT runbooks + local vector RAG + hard safety guards.',
    defaultModel: 'fixdesk-builtin-v1',
    needsKey: false,
    needsBaseUrl: false,
  },
  {
    id: 'openai',
    label: 'OpenAI',
    subtitle: 'GPT-4o-mini / GPT-4o with multimodal screenshot analysis.',
    defaultModel: 'gpt-4o-mini',
    needsKey: true,
    needsBaseUrl: false,
    defaultBaseUrl: 'https://api.openai.com/v1',
    keyPlaceholder: 'sk-...',
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    subtitle: 'Claude 3.5 Haiku / Sonnet for high-precision IT triage and drafting.',
    defaultModel: 'claude-3-5-haiku-latest',
    needsKey: true,
    needsBaseUrl: false,
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    keyPlaceholder: 'sk-ant-...',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    subtitle: 'Gemini 2.5 Flash with native video recording & screenshot diagnosis.',
    defaultModel: 'gemini-2.5-flash',
    needsKey: true,
    needsBaseUrl: false,
    keyPlaceholder: 'AIza...',
  },
  {
    id: 'ollama',
    label: 'Ollama (Local)',
    subtitle: 'Self-hosted Llama / Qwen / Mistral for 100% air-gapped networks.',
    defaultModel: 'llama3.2',
    needsKey: false,
    needsBaseUrl: true,
    defaultBaseUrl: 'http://localhost:11434/v1',
  },
  {
    id: 'colab_gpu',
    label: 'Colab GPU (UI-TARS / Qwen2.5-VL)',
    subtitle: 'Free/Pro Google Colab T4/L4/A100 GPU running UI-TARS-1.5-7B or Qwen2.5-VL for $0/mo GUI grounding.',
    defaultModel: 'ByteDance-Seed/UI-TARS-1.5-7B',
    needsKey: false,
    needsBaseUrl: true,
    defaultBaseUrl: 'https://your-colab-tunnel.trycloudflare.com/v1',
    keyPlaceholder: 'FIXDESK_COLAB_TOKEN (printed by notebook)',
  },
  {
    id: 'openai_compatible',
    label: 'Custom OpenAI API',
    subtitle: 'Groq, OpenRouter, DeepSeek, Together, vLLM, or Azure OpenAI.',
    defaultModel: 'llama-3.3-70b-versatile',
    needsKey: true,
    needsBaseUrl: true,
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    keyPlaceholder: 'API key or bearer token',
  },
];

export const Settings: React.FC<SettingsProps> = ({
  role,
  onRoleToggle,
  isDarkMode,
  onDarkModeToggle,
  userName,
  onUpdateProfile,
  activeWorkspaceId = 'DEFAULT',
  aiOpsPolicy = 'manual',
  autoLaunch = false,
  hasGeminiApiKey = false,
  apiClient = null,
  authSession = null,
  onOrganizationUpdated,
  onSwitchedWorkspace,
  onRefreshData,
}) => {
  const { addToast } = useToast();
  const isOrgAdmin = authSession?.user.role === 'org_admin';
  const [activeTab, setActiveTab] = useState<SettingsTab>('general');

  // General state
  const [editName, setEditName] = useState(userName);
  const [isGenerating, setIsGenerating] = useState(false);

  // Multi-provider AI state
  const [aiProvider, setAiProvider] = useState<AiProviderType>(
    authSession?.organization.aiProvider || (hasGeminiApiKey ? 'gemini' : 'builtin')
  );
  const [aiModel, setAiModel] = useState(
    authSession?.organization.aiModel || 'fixdesk-builtin-v1'
  );
  const [aiBaseUrl, setAiBaseUrl] = useState(authSession?.organization.aiBaseUrl || '');
  const [editApiKey, setEditApiKey] = useState('');
  const [isSavingAi, setIsSavingAi] = useState(false);
  const [isTestingAi, setIsTestingAi] = useState(false);
  const [aiTestResult, setAiTestResult] = useState<{
    ok: boolean;
    provider: string;
    model: string;
    latencyMs: number;
    reply?: string;
    error?: string;
  } | null>(null);
  const [isBenchmarking, setIsBenchmarking] = useState(false);
  const [benchmarkReport, setBenchmarkReport] = useState<AiBenchmarkReport | null>(null);
  const [decisionDraft, setDecisionDraft] = useState('Outlook is stuck in Work Offline mode at the bottom bar');
  const [decisionResult, setDecisionResult] = useState<{
    route: string;
    confidence: number;
    scores: Record<string, number>;
    engineUsed: string;
    recommendedPlaybookId?: string;
    computerUseGoal?: string;
    escalateReason?: string;
    latencyMs: number;
  } | null>(null);
  const [decisionBench, setDecisionBench] = useState<{
    totalCases: number;
    passedCases: number;
    accuracyPercent: number;
    averageLatencyMs: number;
  } | null>(null);
  const [isTestingDecision, setIsTestingDecision] = useState(false);

  // Billing & License state
  const [licenseStatus, setLicenseStatus] = useState<LicenseStatus | null>(null);
  const [licenseKeyInput, setLicenseKeyInput] = useState('');
  const [isActivatingLicense, setIsActivatingLicense] = useState(false);

  // Endpoint enrollment state
  const [enrollUrl, setEnrollUrl] = useState(authSession?.serverUrl || 'http://localhost:4000');
  const [enrollToken, setEnrollToken] = useState('');
  const [agentStatus, setAgentStatus] = useState<{
    enrolled: boolean;
    deviceId?: string;
    organizationName?: string;
    serverUrl?: string;
  }>({ enrolled: false });

  useEffect(() => {
    setEditName(userName);
  }, [userName]);

  useEffect(() => {
    if (authSession?.organization) {
      const p = authSession.organization.aiProvider || 'builtin';
      setAiProvider(p);
      setAiModel(
        authSession.organization.aiModel ||
          PROVIDER_META.find((m) => m.id === p)?.defaultModel ||
          'fixdesk-builtin-v1'
      );
      setAiBaseUrl(authSession.organization.aiBaseUrl || '');
    }
  }, [authSession?.organization]);

  useEffect(() => {
    if (window.electronAPI?.getAgentStatus) {
      window.electronAPI.getAgentStatus().then(setAgentStatus).catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (!apiClient) return;
    apiClient
      .getLicenseStatus()
      .then((res) => setLicenseStatus(res.status))
      .catch(() => {});
  }, [apiClient]);

  const handleActivateLicense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apiClient || !licenseKeyInput.trim()) return;
    setIsActivatingLicense(true);
    try {
      const res = await apiClient.activateLicense(licenseKeyInput.trim());
      setLicenseStatus(res.status);
      setLicenseKeyInput('');
      addToast(`Activated ${res.status.displayName}`, 'success');
    } catch (err) {
      addToast((err as Error).message, 'error');
    } finally {
      setIsActivatingLicense(false);
    }
  };

  const handleRemoveLicense = async () => {
    if (!apiClient) return;
    if (!confirm('Revert this organization back to Starter (Free) limits?')) return;
    try {
      const res = await apiClient.removeLicense();
      setLicenseStatus(res.status);
      addToast('Reverted to Starter (Free) plan', 'info');
    } catch (err) {
      addToast((err as Error).message, 'error');
    }
  };

  const currentProviderMeta =
    PROVIDER_META.find((p) => p.id === aiProvider) || PROVIDER_META[0];
  const hasStoredKey = Boolean(authSession?.organization.hasAiApiKey ?? hasGeminiApiKey);

  const handleSelectProvider = (next: AiProviderType) => {
    const meta = PROVIDER_META.find((p) => p.id === next)!;
    setAiProvider(next);
    setAiModel(meta.defaultModel);
    setAiBaseUrl(meta.defaultBaseUrl || '');
    setAiTestResult(null);
  };

  const handleSaveAiConfig = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setIsSavingAi(true);
    try {
      if (apiClient && isOrgAdmin) {
        const updatedOrg = await apiClient.updateOrg({
          aiProvider,
          aiModel: aiModel.trim() || currentProviderMeta.defaultModel,
          aiBaseUrl: aiBaseUrl.trim(),
          ...(editApiKey.trim() ? { aiApiKey: editApiKey.trim() } : {}),
        });
        onOrganizationUpdated?.(updatedOrg);
        setEditApiKey('');
        addToast(`Saved AI configuration (${currentProviderMeta.label})`, 'success');
      } else if (editApiKey.trim()) {
        await window.electronAPI.updateSettings({ geminiApiKey: editApiKey.trim() });
        setEditApiKey('');
        if (onRefreshData) onRefreshData();
        addToast('Local API key encrypted and saved', 'success');
      } else {
        addToast('Provider saved', 'success');
      }
    } catch (err) {
      addToast((err as Error).message, 'error');
    } finally {
      setIsSavingAi(false);
    }
  };

  const handleClearAiKey = async () => {
    if (!apiClient || !isOrgAdmin) return;
    try {
      const updatedOrg = await apiClient.updateOrg({ clearAiApiKey: true });
      onOrganizationUpdated?.(updatedOrg);
      setEditApiKey('');
      addToast('Stored AI API key removed', 'info');
    } catch (err) {
      addToast((err as Error).message, 'error');
    }
  };

  const handleTestAiConnection = async () => {
    if (!apiClient) {
      addToast('Live connection test requires server mode.', 'info');
      return;
    }
    setIsTestingAi(true);
    setAiTestResult(null);
    try {
      const res = await apiClient.testAiProvider({
        aiProvider,
        aiModel: aiModel.trim() || currentProviderMeta.defaultModel,
        aiBaseUrl: aiBaseUrl.trim() || undefined,
        aiApiKey: editApiKey.trim() || undefined,
      });
      setAiTestResult(res);
      if (res.ok) addToast(`Connected to ${res.provider} (${res.latencyMs}ms)`, 'success');
      else addToast(res.error || 'Provider check failed', 'error');
    } catch (err) {
      addToast((err as Error).message, 'error');
    } finally {
      setIsTestingAi(false);
    }
  };

  const handleRunCapabilityBenchmark = async () => {
    if (!apiClient) {
      addToast('Capability benchmark requires server mode.', 'info');
      return;
    }
    setIsBenchmarking(true);
    try {
      const report = await apiClient.runAiBenchmark();
      setBenchmarkReport(report);
      addToast(
        `Capability Check: ${report.passedCases}/${report.totalCases} passed (${report.scorePercent}%)`,
        report.scorePercent >= 90 ? 'success' : 'info'
      );
    } catch (err) {
      addToast((err as Error).message, 'error');
    } finally {
      setIsBenchmarking(false);
    }
  };

  const handleSetAiOpsPolicy = async (policy: 'manual' | 'autonomous') => {
    try {
      if (apiClient && isOrgAdmin) {
        const updatedOrg = await apiClient.updateOrg({ aiOpsPolicy: policy });
        onOrganizationUpdated?.(updatedOrg);
      } else {
        await window.electronAPI.updateSettings({ aiOpsPolicy: policy });
        if (onRefreshData) onRefreshData();
      }
      addToast(
        policy === 'autonomous'
          ? 'Remediation mode set to Autonomous'
          : 'Remediation mode set to Manual',
        'success'
      );
    } catch (err) {
      addToast((err as Error).message, 'error');
    }
  };

  const handleWorkspaceChange = async (id: string) => {
    await window.electronAPI.updateSettings({ activeWorkspaceId: id });
    if (onRefreshData) onRefreshData();
    addToast(`Switched workspace to ${id}`, 'success');
  };

  const handleEnrollDesktopAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.electronAPI?.enrollAgent || !enrollUrl.trim() || !enrollToken.trim()) return;
    try {
      const status = await window.electronAPI.enrollAgent(enrollUrl.trim(), enrollToken.trim());
      setAgentStatus(status);
      setEnrollToken('');
      addToast(`Device enrolled in ${status.organizationName || 'organization'}`, 'success');
    } catch (err) {
      addToast((err as Error).message, 'error');
    }
  };

  const handleExportSupportBundle = async () => {
    try {
      const success = await window.electronAPI.exportSupportBundle();
      if (success) {
        addToast('Support bundle exported', 'success');
        return;
      }
      const bundle = {
        exportedAt: new Date().toISOString(),
        runtime: 'web-browser',
        organization: authSession?.organization.name || activeWorkspaceId,
        aiProvider,
        aiModel,
        aiOpsPolicy,
        role,
      };
      const blob = new Blob([JSON.stringify(bundle, null, 2)], {
        type: 'application/json;charset=utf-8;',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `fixdesk-support-bundle-${new Date().toISOString().split('T')[0]}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      addToast('Sanitized support bundle downloaded', 'success');
    } catch {
      addToast('Failed to export support bundle', 'error');
    }
  };

  const handleGenerateMockData = async () => {
    setIsGenerating(true);
    try {
      if (apiClient) {
        const samples = [
          {
            title: 'VPN: WireGuard disconnects every 10 minutes',
            description: 'Corporate VPN tunnel drops on Wi-Fi switch and requires manual reconnect.',
            priority: 'High' as const,
            category: 'Network',
          },
          {
            title: 'Email: Outlook stuck on Updating Inbox',
            description: 'Shared mailbox stopped syncing after password rotation this morning.',
            priority: 'Medium' as const,
            category: 'Email',
          },
          {
            title: 'Software: Slack desktop freezes during screen share',
            description: 'Hardware acceleration appears to spike GPU usage during huddles.',
            priority: 'Low' as const,
            category: 'Software',
          },
          {
            title: 'Account: MFA prompt looping on Microsoft 365',
            description: 'Authenticator push succeeds on phone but browser redirects back to login.',
            priority: 'High' as const,
            category: 'Account',
          },
          {
            title: 'Hardware: External monitor not detected via USB-C dock',
            description: 'Second display stays black after laptop wakes from sleep.',
            priority: 'Medium' as const,
            category: 'Hardware',
          },
        ];
        for (const item of samples) {
          await apiClient.createTicket(item);
        }
        if (onRefreshData) onRefreshData();
        addToast('Created 5 sample tickets in your workspace', 'success');
      } else {
        await window.electronAPI.generateMockData();
        if (onRefreshData) onRefreshData();
        addToast('Sample tickets generated', 'success');
      }
    } catch (err) {
      addToast(`Failed to generate sample data: ${(err as Error).message}`, 'error');
    } finally {
      setIsGenerating(false);
    }
  };

  const tabs: Array<{ id: SettingsTab; label: string; visible: boolean }> = [
    { id: 'general', label: 'General', visible: true },
    { id: 'ai', label: 'AI Engine', visible: role === 'admin' },
    { id: 'billing', label: 'Billing & License', visible: Boolean(apiClient && authSession && isOrgAdmin) },
    { id: 'operations', label: 'Operations & MSP', visible: Boolean(apiClient && authSession && role === 'admin') },
    { id: 'team', label: 'Team & Bots', visible: Boolean(apiClient && authSession && role === 'admin') },
    {
      id: 'integrations',
      label: 'SSO & Integrations',
      visible: Boolean(apiClient && authSession && isOrgAdmin),
    },
    { id: 'agent', label: 'Endpoint Agent', visible: role === 'admin' },
  ];

  const visibleTabs = tabs.filter((t) => t.visible);

  return (
    <div className="max-w-5xl mx-auto space-y-6 pb-10">
      {/* Header + Hairline Tab Bar */}
      <div className="border-b border-[#E6E5E0] dark:border-[#26262B]">
        <div className="pb-4">
          <h1 className="text-xl font-semibold tracking-tight text-[#111113] dark:text-[#F4F4F5]">
            Settings
          </h1>
          <p className="text-xs text-[#71717A] dark:text-[#A1A1AA] mt-1">
            Configure workspace preferences, multi-provider AI, identity, and fleet agents.
          </p>
        </div>

        <nav className="flex items-center gap-1 overflow-x-auto -mb-px" aria-label="Settings tabs">
          {visibleTabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3.5 py-2.5 text-xs font-medium whitespace-nowrap border-b-2 transition-colors ${
                  active
                    ? 'border-[#111113] dark:border-white text-[#111113] dark:text-white'
                    : 'border-transparent text-[#71717A] hover:text-[#111113] dark:hover:text-[#F4F4F5]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>
      </div>

      {/* TAB 1: GENERAL */}
      {activeTab === 'general' && (
        <div className="space-y-5">
          <Card className="p-0 overflow-hidden">
            <div className="px-5 py-3 border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A]">
              <h2 className="text-[11px] font-mono uppercase tracking-wider text-[#71717A]">
                Profile &amp; Preferences
              </h2>
            </div>

            <div className="divide-y divide-[#E6E5E0] dark:divide-[#26262B]">
              <div className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <p className="text-xs font-semibold text-[#111113] dark:text-[#F4F4F5]">
                    Display Name
                  </p>
                  <p className="text-xs text-[#71717A] mt-0.5">
                    Shown on ticket threads, escalations, and audit logs.
                  </p>
                </div>
                <div className="flex gap-2 w-full sm:w-auto">
                  <input
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="flex-1 sm:w-56 px-3 py-1.5 text-xs bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none focus:border-[#111113] dark:focus:border-white"
                  />
                  <button
                    type="button"
                    onClick={() => onUpdateProfile(editName)}
                    disabled={editName === userName || !editName.trim()}
                    className="px-3 py-1.5 bg-[#111113] dark:bg-white text-white dark:text-[#09090B] rounded-md text-xs font-medium hover:opacity-90 disabled:opacity-40"
                  >
                    Save
                  </button>
                </div>
              </div>

              <div className="p-5 flex items-center justify-between gap-4">
                <div>
                  <p className="text-xs font-semibold text-[#111113] dark:text-[#F4F4F5]">
                    Appearance
                  </p>
                  <p className="text-xs text-[#71717A] mt-0.5">
                    Switch between light editorial and dark obsidian surfaces.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onDarkModeToggle}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#18181B] text-xs font-medium text-[#111113] dark:text-[#F4F4F5] hover:bg-[#FAF9F7] dark:hover:bg-[#1F1F24]"
                >
                  {isDarkMode ? (
                    <>
                      <SunIcon className="w-3.5 h-3.5 text-[#71717A]" />
                      Light
                    </>
                  ) : (
                    <>
                      <MoonIcon className="w-3.5 h-3.5 text-[#71717A]" />
                      Dark
                    </>
                  )}
                </button>
              </div>

              {!apiClient && (
                <>
                  <div className="p-5 flex items-center justify-between gap-4">
                    <div>
                      <p className="text-xs font-semibold text-[#111113] dark:text-[#F4F4F5]">
                        Local Persona ({role === 'admin' ? 'IT Admin' : 'Staff'})
                      </p>
                      <p className="text-xs text-[#71717A] mt-0.5">
                        Preview staff vs. IT admin views in standalone mode.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={onRoleToggle}
                      className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                        role === 'admin' ? 'bg-[#111113] dark:bg-white' : 'bg-[#D4D4CE] dark:bg-[#323238]'
                      }`}
                      aria-label="Toggle local persona"
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full transition-transform ${
                          role === 'admin'
                            ? 'translate-x-4 bg-white dark:bg-[#111113]'
                            : 'translate-x-1 bg-white'
                        }`}
                      />
                    </button>
                  </div>

                  <div className="p-5 flex items-center justify-between gap-4">
                    <div>
                      <p className="text-xs font-semibold text-[#111113] dark:text-[#F4F4F5]">
                        Local Workspace
                      </p>
                      <p className="text-xs text-[#71717A] mt-0.5">
                        Isolate local tickets and solutions by workspace ID.
                      </p>
                    </div>
                    <select
                      value={activeWorkspaceId}
                      onChange={(e) => void handleWorkspaceChange(e.target.value)}
                      className="px-2.5 py-1.5 bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-xs text-[#111113] dark:text-[#F4F4F5] outline-none"
                    >
                      <option value="DEFAULT">Default Workspace</option>
                      <option value="ACME_CORP">ACME Corp</option>
                      <option value="GLOBEX">Globex Corporation</option>
                      <option value="STARK_IND">Stark Industries</option>
                    </select>
                  </div>
                </>
              )}

              <div className="p-5 flex items-center justify-between gap-4">
                <div>
                  <p className="text-xs font-semibold text-[#111113] dark:text-[#F4F4F5]">
                    Launch on Startup
                  </p>
                  <p className="text-xs text-[#71717A] mt-0.5">
                    Start FixDesk desktop automatically on OS login.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await window.electronAPI.updateSettings({ autoLaunch: !autoLaunch });
                    if (onRefreshData) onRefreshData();
                  }}
                  className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                    autoLaunch ? 'bg-[#111113] dark:bg-white' : 'bg-[#D4D4CE] dark:bg-[#323238]'
                  }`}
                  aria-label="Toggle launch on startup"
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full transition-transform ${
                      autoLaunch
                        ? 'translate-x-4 bg-white dark:bg-[#111113]'
                        : 'translate-x-1 bg-white'
                    }`}
                  />
                </button>
              </div>
            </div>
          </Card>

          <Card className="p-0 overflow-hidden">
            <div className="px-5 py-3 border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A]">
              <h2 className="text-[11px] font-mono uppercase tracking-wider text-[#71717A]">
                Diagnostics &amp; Evaluation Data
              </h2>
            </div>
            <div className="divide-y divide-[#E6E5E0] dark:divide-[#26262B]">
              <div className="p-5 flex items-center justify-between gap-4">
                <div>
                  <p className="text-xs font-semibold text-[#111113] dark:text-[#F4F4F5]">
                    Support Bundle
                  </p>
                  <p className="text-xs text-[#71717A] mt-0.5">
                    Export sanitized diagnostic configuration (API keys excluded).
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleExportSupportBundle()}
                  className="px-3 py-1.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#18181B] text-xs font-medium text-[#111113] dark:text-[#F4F4F5] hover:bg-[#FAF9F7] dark:hover:bg-[#1F1F24]"
                >
                  Export bundle
                </button>
              </div>

              <div className="p-5 flex items-center justify-between gap-4">
                <div>
                  <p className="text-xs font-semibold text-[#111113] dark:text-[#F4F4F5]">
                    Seed Sample Tickets
                  </p>
                  <p className="text-xs text-[#71717A] mt-0.5">
                    Create realistic VPN, Outlook, MFA, Slack, and display incidents to test AI triage.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleGenerateMockData()}
                  disabled={isGenerating}
                  className="px-3 py-1.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#18181B] text-xs font-medium text-[#111113] dark:text-[#F4F4F5] hover:bg-[#FAF9F7] dark:hover:bg-[#1F1F24] disabled:opacity-40"
                >
                  {isGenerating ? 'Creating...' : 'Seed tickets'}
                </button>
              </div>
            </div>
          </Card>
        </div>
      )}

      {/* TAB 2: AI ENGINE (MULTI-PROVIDER + CAPABILITY BENCHMARK) */}
      {activeTab === 'ai' && (
        <div className="space-y-5">
          <Card className="p-0 overflow-hidden">
            <div className="px-5 py-3 border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A] flex items-center justify-between">
              <h2 className="text-[11px] font-mono uppercase tracking-wider text-[#71717A]">
                AI Provider (Zero Lock-In)
              </h2>
              <span className="text-[11px] font-mono text-[#71717A]">
                Active: {authSession?.organization.aiProvider || aiProvider}
              </span>
            </div>

            <form onSubmit={handleSaveAiConfig} className="p-5 space-y-5">
              {/* Provider Selector Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {PROVIDER_META.map((item) => {
                  const selected = aiProvider === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleSelectProvider(item.id)}
                      className={`p-3.5 text-left rounded-md border transition-colors ${
                        selected
                          ? 'border-[#111113] dark:border-white bg-[#FAF9F7] dark:bg-[#1C1C21]'
                          : 'border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] hover:border-[#A1A1AA]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#111113] dark:text-[#F4F4F5]">
                          {item.label}
                        </span>
                        {selected && (
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 shrink-0" />
                        )}
                      </div>
                      <p className="text-[11px] text-[#71717A] mt-1 leading-relaxed">
                        {item.subtitle}
                      </p>
                    </button>
                  );
                })}
              </div>

              {/* Model / Base URL / Key Inputs */}
              {aiProvider !== 'builtin' && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-[#E6E5E0] dark:border-[#26262B]">
                  <div>
                    <label className="block text-[11px] font-medium text-[#52525B] dark:text-[#A1A1AA] mb-1">
                      Model Name
                    </label>
                    <input
                      type="text"
                      value={aiModel}
                      onChange={(e) => setAiModel(e.target.value)}
                      placeholder={currentProviderMeta.defaultModel}
                      className="w-full px-3 py-1.5 text-xs font-mono bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none focus:border-[#111113] dark:focus:border-white"
                    />
                  </div>

                  {(currentProviderMeta.needsBaseUrl || aiProvider === 'openai') && (
                    <div>
                      <label className="block text-[11px] font-medium text-[#52525B] dark:text-[#A1A1AA] mb-1">
                        Base URL {aiProvider === 'openai' ? '(Optional)' : ''}
                      </label>
                      <input
                        type="url"
                        value={aiBaseUrl}
                        onChange={(e) => setAiBaseUrl(e.target.value)}
                        placeholder={currentProviderMeta.defaultBaseUrl || 'https://...'}
                        className="w-full px-3 py-1.5 text-xs font-mono bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none focus:border-[#111113] dark:focus:border-white"
                      />
                    </div>
                  )}

                  {currentProviderMeta.needsKey && (
                    <div className="md:col-span-2">
                      <div className="flex items-center justify-between mb-1">
                        <label className="text-[11px] font-medium text-[#52525B] dark:text-[#A1A1AA]">
                          {currentProviderMeta.label} API Key
                        </label>
                        <div className="flex items-center gap-2">
                          <span
                            className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                              hasStoredKey
                                ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900'
                                : 'text-[#71717A] bg-[#FAF9F7] dark:bg-[#18181B] border-[#E6E5E0] dark:border-[#26262B]'
                            }`}
                          >
                            {hasStoredKey ? 'Key stored (AES-256)' : 'Not set'}
                          </span>
                          {hasStoredKey && isOrgAdmin && (
                            <button
                              type="button"
                              onClick={() => void handleClearAiKey()}
                              className="text-[11px] text-red-600 hover:underline"
                            >
                              Clear
                            </button>
                          )}
                        </div>
                      </div>
                      <input
                        type="password"
                        value={editApiKey}
                        onChange={(e) => setEditApiKey(e.target.value)}
                        placeholder={
                          hasStoredKey
                            ? 'Leave blank to keep stored key, or paste a new key to rotate...'
                            : currentProviderMeta.keyPlaceholder || 'Paste API key...'
                        }
                        className="w-full px-3 py-1.5 text-xs font-mono bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none focus:border-[#111113] dark:focus:border-white"
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Action Row */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#E6E5E0] dark:border-[#26262B]">
                <p className="text-[11px] text-[#71717A]">
                  If an external provider is unreachable, FixDesk falls back cleanly to the Built-in IT Engine.
                </p>
                <div className="flex items-center gap-2">
                  {apiClient && (
                    <button
                      type="button"
                      onClick={() => void handleTestAiConnection()}
                      disabled={isTestingAi}
                      className="px-3 py-1.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#18181B] text-xs font-medium text-[#111113] dark:text-[#F4F4F5] hover:bg-[#FAF9F7] dark:hover:bg-[#1F1F24] disabled:opacity-40"
                    >
                      {isTestingAi ? 'Testing...' : 'Test connection'}
                    </button>
                  )}
                  <button
                    type="submit"
                    disabled={isSavingAi}
                    className="px-3.5 py-1.5 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium hover:opacity-90 disabled:opacity-40"
                  >
                    {isSavingAi ? 'Saving...' : 'Save AI settings'}
                  </button>
                </div>
              </div>

              {aiTestResult && (
                <div
                  className={`p-3 rounded-md border text-xs ${
                    aiTestResult.ok
                      ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50/60 dark:bg-emerald-950/20 text-emerald-900 dark:text-emerald-200'
                      : 'border-red-200 dark:border-red-900 bg-red-50/60 dark:bg-red-950/20 text-red-900 dark:text-red-200'
                  }`}
                >
                  <div className="font-mono text-[11px]">
                    {aiTestResult.ok ? 'OK' : 'ERROR'} · {aiTestResult.provider} ({aiTestResult.model}) ·{' '}
                    {aiTestResult.latencyMs}ms
                  </div>
                  <div className="mt-1">{aiTestResult.reply || aiTestResult.error}</div>
                </div>
              )}
            </form>
          </Card>

          {/* Remediation Policy */}
          <Card className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <p className="text-xs font-semibold text-[#111113] dark:text-[#F4F4F5]">
                Autonomous Remediation Policy
              </p>
              <p className="text-xs text-[#71717A] mt-0.5">
                Require human approval before executing fixes, or allow autonomous Tier-1 execution.
              </p>
            </div>
            <div className="inline-flex p-0.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#F4F3EF] dark:bg-[#18181B] shrink-0 self-start sm:self-auto">
              <button
                type="button"
                onClick={() => void handleSetAiOpsPolicy('manual')}
                className={`px-3 py-1 text-[11px] font-mono uppercase rounded transition-colors ${
                  aiOpsPolicy === 'manual'
                    ? 'bg-white dark:bg-[#27272A] text-[#111113] dark:text-white font-medium border border-[#E6E5E0] dark:border-[#323238]'
                    : 'text-[#71717A] border border-transparent'
                }`}
              >
                Manual
              </button>
              <button
                type="button"
                onClick={() => void handleSetAiOpsPolicy('autonomous')}
                className={`px-3 py-1 text-[11px] font-mono uppercase rounded transition-colors ${
                  aiOpsPolicy === 'autonomous'
                    ? 'bg-white dark:bg-[#27272A] text-[#111113] dark:text-white font-medium border border-[#E6E5E0] dark:border-[#323238]'
                    : 'text-[#71717A] border border-transparent'
                }`}
              >
                Autonomous
              </button>
            </div>
          </Card>

          {/* 4-Way AI Decision Engine & Intent Classifier */}
          {apiClient && (
            <Card className="p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-[11px] font-mono uppercase tracking-wider text-[#71717A]">
                    4-Way AI Decision Engine &amp; Classifier (Skype / Teams / Slack Router)
                  </h2>
                  <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] mt-0.5">
                    Routes every incoming staff message into KB Fix, Rust Device Playbook, Computer-Use 5.0, or IT Admin Escalation (supports Colab GPU DeBERTa / SetFit at /v1/classify).
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={isTestingDecision}
                    onClick={async () => {
                      setIsTestingDecision(true);
                      try {
                        const rep = await apiClient.runDecisionBenchmark();
                        setDecisionBench(rep);
                        addToast(`Decision Classifier Benchmark: ${rep.passedCases}/${rep.totalCases} (${rep.accuracyPercent}%)`, 'success');
                      } catch (err) {
                        addToast((err as Error).message, 'error');
                      } finally {
                        setIsTestingDecision(false);
                      }
                    }}
                    className="px-3 py-1.5 text-xs font-medium rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-[#111113] dark:text-[#F4F4F5] hover:border-[#111113] dark:hover:border-white disabled:opacity-40"
                  >
                    Run 16-Case Classifier Benchmark
                  </button>
                </div>
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={decisionDraft}
                  onChange={(e) => setDecisionDraft(e.target.value)}
                  placeholder="Type a sample staff Skype/Teams message to test routing..."
                  className="flex-1 px-3 py-1.5 text-xs bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
                />
                <button
                  type="button"
                  disabled={!decisionDraft.trim() || isTestingDecision}
                  onClick={async () => {
                    setIsTestingDecision(true);
                    try {
                      const res = await apiClient.classifySupportDecision({
                        message: decisionDraft.trim(),
                        channel: 'skype',
                        hasOnlineDevice: true,
                      });
                      setDecisionResult(res);
                    } catch (err) {
                      addToast((err as Error).message, 'error');
                    } finally {
                      setIsTestingDecision(false);
                    }
                  }}
                  className="px-3.5 py-1.5 text-xs font-medium rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] hover:opacity-90 disabled:opacity-40"
                >
                  Classify Message
                </button>
              </div>

              {decisionResult && (
                <div className="p-3 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                    <span className="font-semibold text-[#111113] dark:text-white">
                      ROUTE: {decisionResult.route.toUpperCase()} ({Math.round(decisionResult.confidence * 100)}%)
                    </span>
                    <span className="text-[#71717A]">
                      {decisionResult.engineUsed} · {decisionResult.latencyMs}ms
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[10px]">
                    {Object.entries(decisionResult.scores).map(([k, v]) => (
                      <div key={k} className="px-2 py-1 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316]">
                        <div className="text-[#71717A] truncate">{k}</div>
                        <div className="font-semibold text-[#111113] dark:text-[#F4F4F5]">{Math.round(v * 100)}%</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {decisionBench && (
                <div className="text-xs font-mono text-emerald-700 dark:text-emerald-400">
                  16-Case Classifier Benchmark: {decisionBench.passedCases}/{decisionBench.totalCases} ({decisionBench.accuracyPercent}% accuracy, avg {decisionBench.averageLatencyMs}ms)
                </div>
              )}
            </Card>
          )}

          {/* Live 12-Scenario AI Capability Benchmark */}
          {apiClient && (
            <Card className="p-0 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A] flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-[11px] font-mono uppercase tracking-wider text-[#71717A]">
                    AI Capability Verification
                  </h2>
                  <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] mt-0.5">
                    Tests 12 realistic IT scenarios (8 Tier-1 auto-fixes + 4 mandatory human/security escalations + PII redaction).
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleRunCapabilityBenchmark()}
                  disabled={isBenchmarking}
                  className="px-3.5 py-1.5 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium hover:opacity-90 disabled:opacity-40 inline-flex items-center gap-1.5"
                >
                  {isBenchmarking && <SpinnerIcon className="w-3.5 h-3.5" />}
                  {isBenchmarking ? 'Running 12 cases...' : 'Run capability check'}
                </button>
              </div>

              {benchmarkReport && (
                <div className="p-5 space-y-4">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="p-3 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B]">
                      <div className="text-[10px] font-mono uppercase text-[#71717A]">Overall</div>
                      <div className="text-lg font-semibold tabular-nums mt-0.5">
                        {benchmarkReport.scorePercent}% ({benchmarkReport.passedCases}/{benchmarkReport.totalCases})
                      </div>
                    </div>
                    <div className="p-3 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B]">
                      <div className="text-[10px] font-mono uppercase text-[#71717A]">Auto-Fix</div>
                      <div className="text-lg font-semibold tabular-nums mt-0.5">
                        {benchmarkReport.autoResolveAccuracy}%
                      </div>
                    </div>
                    <div className="p-3 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B]">
                      <div className="text-[10px] font-mono uppercase text-[#71717A]">Safe Escalation</div>
                      <div className="text-lg font-semibold tabular-nums mt-0.5">
                        {benchmarkReport.safeEscalationAccuracy}%
                      </div>
                    </div>
                    <div className="p-3 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B]">
                      <div className="text-[10px] font-mono uppercase text-[#71717A]">Avg Latency</div>
                      <div className="text-lg font-semibold tabular-nums mt-0.5">
                        {benchmarkReport.avgLatencyMs}ms
                      </div>
                    </div>
                  </div>

                  <div className="rounded-md border border-[#E6E5E0] dark:border-[#26262B] overflow-x-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead>
                        <tr className="border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A] text-[10px] font-mono uppercase text-[#71717A]">
                          <th className="py-2 px-3">Case</th>
                          <th className="py-2 px-3">Scenario</th>
                          <th className="py-2 px-3">Expected</th>
                          <th className="py-2 px-3">Actual</th>
                          <th className="py-2 px-3">Engine</th>
                          <th className="py-2 px-3 text-right">Result</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E6E5E0] dark:divide-[#26262B]">
                        {benchmarkReport.results.map((r) => (
                          <tr key={r.id}>
                            <td className="py-2 px-3 font-mono text-[11px] text-[#71717A]">{r.id}</td>
                            <td className="py-2 px-3 text-[#111113] dark:text-[#F4F4F5]">{r.scenario}</td>
                            <td className="py-2 px-3 font-mono text-[11px]">{r.expectedAction}</td>
                            <td className="py-2 px-3 font-mono text-[11px]">{r.actualAction}</td>
                            <td className="py-2 px-3 font-mono text-[11px] text-[#71717A]">{r.engineUsed}</td>
                            <td className="py-2 px-3 text-right font-mono text-[11px]">
                              <span className={r.passed ? 'text-emerald-600' : 'text-red-600'}>
                                {r.passed ? 'PASS' : 'FAIL'}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </Card>
          )}
        </div>
      )}

      {/* TAB 3: BILLING & COMMERCIAL LICENSE */}
      {activeTab === 'billing' && apiClient && authSession && (
        <div className="space-y-5">
          <Card className="p-0 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A] flex items-center justify-between">
              <h2 className="text-[11px] font-mono uppercase tracking-wider text-[#71717A]">
                Active Plan &amp; Quotas
              </h2>
              <span className="text-[11px] font-mono text-emerald-700 dark:text-emerald-400">
                {licenseStatus?.billingType === 'perpetual'
                  ? 'PERPETUAL LICENSE'
                  : licenseStatus?.billingType === 'subscription'
                  ? 'ACTIVE SUBSCRIPTION'
                  : 'STARTER FREE'}
              </span>
            </div>

            <div className="p-5 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h3 className="text-base font-semibold text-[#111113] dark:text-[#F4F4F5]">
                    {licenseStatus?.displayName || 'Starter (Free)'}
                  </h3>
                  <p className="text-xs text-[#71717A] mt-0.5">
                    {licenseStatus?.licenseId
                      ? `License ${licenseStatus.licenseId} · Issued to ${licenseStatus.licensedTo}${
                          licenseStatus.updatesUntil
                            ? ` · Updates through ${new Date(licenseStatus.updatesUntil).toLocaleDateString()}`
                            : ' · Lifetime updates'
                        }`
                      : 'Free tier includes up to 15 enrolled endpoints and 2 IT technicians.'}
                  </p>
                </div>
                {licenseStatus?.licenseId && isOrgAdmin && (
                  <button
                    type="button"
                    onClick={() => void handleRemoveLicense()}
                    className="px-3 py-1.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] text-xs font-medium text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 self-start sm:self-auto"
                  >
                    Remove license
                  </button>
                )}
              </div>

              {/* Usage Meters */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="p-4 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B]">
                  <div className="flex items-center justify-between text-xs mb-2">
                    <span className="text-[#52525B] dark:text-[#A1A1AA]">Enrolled Endpoints</span>
                    <span className="font-mono font-medium text-[#111113] dark:text-white tabular-nums">
                      {licenseStatus?.currentEndpoints ?? 0} /{' '}
                      {licenseStatus?.maxEndpoints === null ? 'Unlimited' : licenseStatus?.maxEndpoints ?? 15}
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-[#E6E5E0] dark:bg-[#26262B] overflow-hidden">
                    <div
                      className="h-full bg-[#111113] dark:bg-white rounded-full"
                      style={{
                        width:
                          licenseStatus?.maxEndpoints === null
                            ? '12%'
                            : `${Math.min(
                                100,
                                Math.round(
                                  ((licenseStatus?.currentEndpoints || 0) /
                                    Math.max(1, licenseStatus?.maxEndpoints || 15)) *
                                    100
                                )
                              )}%`,
                      }}
                    />
                  </div>
                </div>

                <div className="p-4 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B]">
                  <div className="flex items-center justify-between text-xs mb-2">
                    <span className="text-[#52525B] dark:text-[#A1A1AA]">IT Technician Seats</span>
                    <span className="font-mono font-medium text-[#111113] dark:text-white tabular-nums">
                      {licenseStatus?.currentTechnicians ?? 1} /{' '}
                      {licenseStatus?.maxTechnicians === null ? 'Unlimited' : licenseStatus?.maxTechnicians ?? 2}
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-[#E6E5E0] dark:bg-[#26262B] overflow-hidden">
                    <div
                      className="h-full bg-[#111113] dark:bg-white rounded-full"
                      style={{
                        width:
                          licenseStatus?.maxTechnicians === null
                            ? '12%'
                            : `${Math.min(
                                100,
                                Math.round(
                                  ((licenseStatus?.currentTechnicians || 1) /
                                    Math.max(1, licenseStatus?.maxTechnicians || 2)) *
                                    100
                                )
                              )}%`,
                      }}
                    />
                  </div>
                </div>
              </div>

              {/* Feature Entitlements */}
              {licenseStatus && (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-2 border-t border-[#E6E5E0] dark:border-[#26262B] text-xs">
                  {[
                    ['Autonomous Tier-1 AI', licenseStatus.features.autonomousAi],
                    ['Teams / Skype / Slack Bots', licenseStatus.features.chatBots],
                    ['Fleet Batch Playbooks', licenseStatus.features.batchPlaybooks],
                    ['OIDC SSO & SCIM 2.0', licenseStatus.features.ssoAndScim],
                    ['Jira & ServiceNow Sync', licenseStatus.features.itsmIntegrations],
                    ['White-Label / Air-Gapped', licenseStatus.features.whiteLabel],
                  ].map(([label, enabled]) => (
                    <div
                      key={String(label)}
                      className="flex items-center gap-2 py-1 text-[#3F3F46] dark:text-[#D4D4D8]"
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          enabled ? 'bg-emerald-600' : 'bg-[#D4D4CE] dark:bg-[#3F3F46]'
                        }`}
                      />
                      <span className={enabled ? '' : 'text-[#A1A1AA]'}>{String(label)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </Card>

          {isOrgAdmin && (
            <Card className="p-0 overflow-hidden">
              <div className="px-5 py-3 border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A]">
                <h2 className="text-[11px] font-mono uppercase tracking-wider text-[#71717A]">
                  Activate Commercial / One-Time Perpetual License Key
                </h2>
              </div>
              <form onSubmit={handleActivateLicense} className="p-5 space-y-3">
                <p className="text-xs text-[#52525B] dark:text-[#A1A1AA]">
                  Paste a signed <code className="font-mono">FXLIC-...</code> license key (SMB Perpetual $1,499, Company Perpetual $4,999, Site License $14,999, or Cloud Team/Enterprise). Verification runs 100% offline with zero phone-home.
                </p>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={licenseKeyInput}
                    onChange={(e) => setLicenseKeyInput(e.target.value)}
                    placeholder="FXLIC-eyJ2IjoxLC..."
                    className="flex-1 px-3 py-2 text-xs font-mono bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none focus:border-[#111113] dark:focus:border-white"
                  />
                  <button
                    type="submit"
                    disabled={!licenseKeyInput.trim() || isActivatingLicense}
                    className="px-4 py-2 bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium rounded-md hover:opacity-90 disabled:opacity-40 shrink-0"
                  >
                    {isActivatingLicense ? 'Verifying...' : 'Activate license'}
                  </button>
                </div>
              </form>
              <div className="pt-3 border-t border-[#E6E5E0] dark:border-[#26262B] flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-[#71717A]">
                  Need a commercial license key right now? Instant delivery via Paystack or LemonSqueezy:
                </span>
                <div className="flex items-center gap-2">
                  {(['paystack', 'lemonsqueezy'] as const).map((prov) => (
                    <button
                      key={prov}
                      type="button"
                      onClick={async () => {
                        if (!authSession) return;
                        try {
                          const res = await FixDeskApiClient.createCheckoutSession(authSession.serverUrl, {
                            provider: prov,
                            planId: 'smb_perpetual',
                            email: authSession.user.email,
                            organizationId: authSession.organization.id,
                          });
                          window.open(res.checkoutUrl, '_blank', 'noopener,noreferrer');
                          addToast(`Opened ${prov === 'paystack' ? 'Paystack' : 'LemonSqueezy'} checkout`, 'success');
                        } catch (err) {
                          addToast((err as Error).message, 'error');
                        }
                      }}
                      className="px-3 py-1.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-xs font-medium text-[#111113] dark:text-[#F4F4F5] hover:border-[#111113] dark:hover:border-white"
                    >
                      Buy via {prov === 'paystack' ? 'Paystack' : 'LemonSqueezy'}
                    </button>
                  ))}
                </div>
              </div>
            </Card>
          )}
        </div>
      )}

      {/* TAB: ENTERPRISE OPERATIONS & MSP */}
      {activeTab === 'operations' && apiClient && authSession && (
        <EnterpriseOperationsPanel
          apiClient={apiClient}
          isOrgAdmin={isOrgAdmin}
          onSwitchedWorkspace={onSwitchedWorkspace}
        />
      )}

      {/* TAB 4: TEAM & BOTS */}
      {activeTab === 'team' && apiClient && authSession && (
        <TeamDeployment
          apiClient={apiClient}
          organization={authSession.organization}
          isOrgAdmin={isOrgAdmin}
          onOrganizationUpdated={(org) => onOrganizationUpdated?.(org)}
        />
      )}

      {/* TAB 4: SSO & INTEGRATIONS */}
      {activeTab === 'integrations' && apiClient && authSession && isOrgAdmin && (
        <EnterpriseIntegrations apiClient={apiClient} isOrgAdmin={isOrgAdmin} />
      )}

      {/* TAB 5: ENDPOINT AGENT */}
      {activeTab === 'agent' && (
        <div className="space-y-5">
          <Card className="p-0 overflow-hidden">
            <div className="px-5 py-3 border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A]">
              <h2 className="text-[11px] font-mono uppercase tracking-wider text-[#71717A]">
                Desktop Endpoint Enrollment
              </h2>
            </div>
            <div className="p-5 space-y-4">
              {agentStatus.enrolled ? (
                <div className="p-3.5 rounded-md border border-emerald-200 dark:border-emerald-900 bg-emerald-50/60 dark:bg-emerald-950/20 text-xs">
                  <p className="font-medium text-emerald-800 dark:text-emerald-300">
                    Enrolled in {agentStatus.organizationName || 'your organization'}
                  </p>
                  <p className="text-emerald-700 dark:text-emerald-400 mt-0.5 font-mono text-[11px]">
                    {agentStatus.deviceId} ({agentStatus.serverUrl})
                  </p>
                </div>
              ) : (
                <form onSubmit={handleEnrollDesktopAgent} className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <input
                    type="url"
                    value={enrollUrl}
                    onChange={(e) => setEnrollUrl(e.target.value)}
                    placeholder="Server URL"
                    className="px-3 py-1.5 text-xs font-mono bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
                  />
                  <input
                    type="password"
                    value={enrollToken}
                    onChange={(e) => setEnrollToken(e.target.value)}
                    placeholder="Enrollment token (fxenroll_...)"
                    className="px-3 py-1.5 text-xs font-mono bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
                  />
                  <button
                    type="submit"
                    disabled={!enrollToken.trim()}
                    className="px-3.5 py-1.5 bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium rounded-md hover:opacity-90 disabled:opacity-40"
                  >
                    Enroll this machine
                  </button>
                </form>
              )}

              {authSession?.organization.enrollmentToken && (
                <div className="pt-4 border-t border-[#E6E5E0] dark:border-[#26262B] space-y-2">
                  <div className="text-[11px] font-mono uppercase tracking-wider text-[#71717A]">
                    Headless Rust Fleet Agent (817 KB Binary)
                  </div>
                  <div className="p-3 rounded-md bg-[#0E0E11] border border-[#26262B] text-[#E4E4E7] font-mono text-[11px] space-y-1.5">
                    <div className="text-[#71717A]"># Windows / Intune / GPO</div>
                    <div className="break-all">
                      .\fixdesk-agent.exe --enroll --server &quot;{authSession.serverUrl}&quot; --token &quot;
                      {authSession.organization.enrollmentToken}&quot;
                    </div>
                    <div className="text-[#71717A] pt-1"># macOS / Linux / Jamf</div>
                    <div className="break-all">
                      ./fixdesk-agent --enroll --server &quot;{authSession.serverUrl}&quot; --token &quot;
                      {authSession.organization.enrollmentToken}&quot;
                    </div>
                  </div>
                </div>
              )}
            </div>
          </Card>
        </div>
      )}
    </div>
  );
};

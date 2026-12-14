import React, { useState, useEffect } from 'react';
import { Card } from './common/Card';
import { SunIcon, MoonIcon } from './icons/Icons';
import { useToast } from '../services/ToastContext';
import { TeamDeployment } from './TeamDeployment';
import { EnterpriseIntegrations } from './EnterpriseIntegrations';
import type { FixDeskApiClient, AuthSession, AuthOrganization } from '../services/apiClient';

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
  onRefreshData?: () => void;
}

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
  onRefreshData,
}) => {
  const [editName, setEditName] = useState(userName);
  const [editApiKey, setEditApiKey] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [enrollUrl, setEnrollUrl] = useState(authSession?.serverUrl || 'http://localhost:4000');
  const [enrollToken, setEnrollToken] = useState('');
  const [agentStatus, setAgentStatus] = useState<{
    enrolled: boolean;
    deviceId?: string;
    organizationName?: string;
    serverUrl?: string;
  }>({ enrolled: false });
  const { addToast } = useToast();

  useEffect(() => {
    setEditName(userName);
  }, [userName]);

  useEffect(() => {
    if (window.electronAPI?.getAgentStatus) {
      window.electronAPI.getAgentStatus().then(setAgentStatus).catch(() => {});
    }
  }, []);

  const handleWorkspaceChange = async (id: string) => {
    await window.electronAPI.updateSettings({ activeWorkspaceId: id });
    if (onRefreshData) onRefreshData();
    addToast(`Switched workspace to ${id}`, 'success');
  };

  const handleSaveApiKey = async () => {
    if (!editApiKey.trim()) return;
    if (apiClient && authSession?.user.role === 'org_admin') {
      const updatedOrg = await apiClient.updateOrg({ geminiApiKey: editApiKey.trim() });
      onOrganizationUpdated?.(updatedOrg);
      setEditApiKey('');
      addToast('Organization Gemini API key updated on server', 'success');
      return;
    }
    await window.electronAPI.updateSettings({ geminiApiKey: editApiKey.trim() });
    setEditApiKey('');
    addToast('Gemini API key encrypted and saved locally', 'success');
    if (onRefreshData) onRefreshData();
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
        addToast('Created 5 sample tickets in your organization workspace', 'success');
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

  const handleSetAiOpsPolicy = async (policy: 'manual' | 'autonomous') => {
    try {
      if (apiClient && authSession?.user.role === 'org_admin') {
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

  return (
    <div className="max-w-4xl mx-auto space-y-6 pb-10">
      <div className="pb-4 border-b border-[#E6E5E0] dark:border-[#26262B]">
        <h1 className="text-xl font-semibold tracking-tight text-[#111113] dark:text-[#F4F4F5]">
          Settings
        </h1>
        <p className="text-xs text-[#71717A] dark:text-[#A1A1AA] mt-1">
          Workspace preferences, AI policies, identity providers, and endpoint enrollment.
        </p>
      </div>

      {/* General & Profile */}
      <Card className="p-0 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A]">
          <h2 className="text-xs font-mono uppercase tracking-wider text-[#71717A]">
            Profile &amp; Workspace
          </h2>
        </div>

        <div className="divide-y divide-[#E6E5E0] dark:divide-[#26262B]">
          <div className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <p className="text-xs font-semibold text-[#111113] dark:text-[#F4F4F5]">Display Name</p>
              <p className="text-xs text-[#71717A] mt-0.5">Shown on tickets and audit logs.</p>
            </div>
            <div className="flex gap-2 w-full sm:w-auto">
              <input
                type="text"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="flex-1 sm:w-56 px-3 py-1.5 text-xs bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none focus:border-[#111113] dark:focus:border-white"
              />
              <button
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
              <p className="text-xs font-semibold text-[#111113] dark:text-[#F4F4F5]">Appearance</p>
              <p className="text-xs text-[#71717A] mt-0.5">Switch between light and dark surfaces.</p>
            </div>
            <button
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

          <div className="p-5 flex items-center justify-between gap-4">
            <div>
              <p className="text-xs font-semibold text-[#111113] dark:text-[#F4F4F5]">
                Local Persona ({role === 'admin' ? 'IT Admin' : 'Staff'})
              </p>
              <p className="text-xs text-[#71717A] mt-0.5">
                Preview staff vs. IT admin views in offline desktop mode.
              </p>
            </div>
            <button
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
                Launch on Startup
              </p>
              <p className="text-xs text-[#71717A] mt-0.5">
                Start FixDesk automatically on OS login.
              </p>
            </div>
            <button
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

          <div className="p-5 flex items-center justify-between gap-4">
            <div>
              <p className="text-xs font-semibold text-[#111113] dark:text-[#F4F4F5]">
                Support Bundle
              </p>
              <p className="text-xs text-[#71717A] mt-0.5">
                Export sanitized logs, OS diagnostics, and tickets (keys excluded).
              </p>
            </div>
            <button
              onClick={() => void handleExportSupportBundle()}
              className="px-3 py-1.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#18181B] text-xs font-medium text-[#111113] dark:text-[#F4F4F5] hover:bg-[#FAF9F7] dark:hover:bg-[#1F1F24]"
            >
              Export bundle
            </button>
          </div>
        </div>
      </Card>

      {/* AI Configuration */}
      <Card className="p-0 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A]">
          <h2 className="text-xs font-mono uppercase tracking-wider text-[#71717A]">
            AI &amp; Execution Policy
          </h2>
        </div>

        <div className="divide-y divide-[#E6E5E0] dark:divide-[#26262B]">
          {role === 'admin' && (
            <div className="p-5 space-y-3">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <p className="text-xs font-semibold text-[#111113] dark:text-[#F4F4F5]">
                      Gemini API Key
                    </p>
                    <span
                      className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                        hasGeminiApiKey
                          ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900'
                          : 'text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-900'
                      }`}
                    >
                      {hasGeminiApiKey ? 'Configured' : 'Not set'}
                    </span>
                  </div>
                  <p className="text-xs text-[#71717A] mt-0.5">
                    Encrypted with OS safeStorage or stored securely on your FixDesk server.
                  </p>
                </div>
              </div>
              <div className="flex gap-2">
                <input
                  type="password"
                  value={editApiKey}
                  onChange={(e) => setEditApiKey(e.target.value)}
                  placeholder={
                    hasGeminiApiKey
                      ? 'Key configured (enter a new key to rotate)...'
                      : 'Paste Google AI Studio API key...'
                  }
                  className="flex-1 px-3 py-1.5 text-xs font-mono bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none focus:border-[#111113] dark:focus:border-white"
                />
                <button
                  onClick={() => void handleSaveApiKey()}
                  disabled={!editApiKey.trim()}
                  className="px-3.5 py-1.5 bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium rounded-md hover:opacity-90 disabled:opacity-40"
                >
                  Save key
                </button>
              </div>
            </div>
          )}

          <div className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <p className="text-xs font-semibold text-[#111113] dark:text-[#F4F4F5]">
                Remediation Mode
              </p>
              <p className="text-xs text-[#71717A] mt-0.5">
                Require human approval before executing fixes, or allow autonomous Tier-1 execution.
              </p>
            </div>
            <div className="inline-flex p-0.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#F4F3EF] dark:bg-[#18181B] shrink-0 self-start sm:self-auto">
              <button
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
          </div>
        </div>
      </Card>

      {apiClient && authSession && (
        <>
          <TeamDeployment
            apiClient={apiClient}
            organization={authSession.organization}
            isOrgAdmin={authSession.user.role === 'org_admin'}
            onOrganizationUpdated={(org) => onOrganizationUpdated?.(org)}
          />
          <EnterpriseIntegrations
            apiClient={apiClient}
            isOrgAdmin={authSession.user.role === 'org_admin'}
          />
        </>
      )}

      {/* Desktop Agent Enrollment */}
      <Card className="p-0 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A]">
          <h2 className="text-xs font-mono uppercase tracking-wider text-[#71717A]">
            Desktop Agent Enrollment
          </h2>
        </div>
        <div className="p-5">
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
        </div>
      </Card>

      {/* Developer Tools */}
      <Card className="p-0 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A]">
          <h2 className="text-xs font-mono uppercase tracking-wider text-[#71717A]">
            Developer Tools
          </h2>
        </div>
        <div className="p-5 flex items-center justify-between gap-4">
          <div>
            <p className="text-xs font-semibold text-[#111113] dark:text-[#F4F4F5]">
              Seed Sample Tickets
            </p>
            <p className="text-xs text-[#71717A] mt-0.5">
              Populate the local workspace with 50 time-distributed incidents for evaluation.
            </p>
          </div>
          <button
            onClick={() => void handleGenerateMockData()}
            disabled={isGenerating}
            className="px-3 py-1.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#18181B] text-xs font-medium text-[#111113] dark:text-[#F4F4F5] hover:bg-[#FAF9F7] dark:hover:bg-[#1F1F24] disabled:opacity-40"
          >
            {isGenerating ? 'Generating...' : 'Generate data'}
          </button>
        </div>
      </Card>
    </div>
  );
};

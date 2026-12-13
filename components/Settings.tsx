import React, { useState, useEffect } from 'react';
import { Card } from './common/Card';
import {
  Cog8ToothIcon,
  ShieldCheckIcon,
  UserIcon,
  BrainCircuit,
  SunIcon,
  MoonIcon,
} from './icons/Icons';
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
    addToast(`Switched to workspace: ${id}`, 'success');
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
      await window.electronAPI.generateMockData();
      if (onRefreshData) onRefreshData();
      addToast('Sample tickets generated successfully', 'success');
    } catch {
      addToast('Failed to generate sample data', 'error');
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div>
        <h2 className="text-3xl font-bold text-slate-800 dark:text-slate-100">Settings</h2>
        <p className="text-slate-500 dark:text-slate-400 mt-1">
          Manage your application preferences and configuration.
        </p>
      </div>

      <Card className="p-0 overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/50 flex items-center gap-3">
          <UserIcon className="w-5 h-5 text-slate-500" />
          <h3 className="font-bold text-slate-800 dark:text-slate-100">User Profile</h3>
        </div>
        <div className="p-6 space-y-6">
          <div>
            <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-2">
              Display Name
            </label>
            <div className="flex gap-3">
              <input
                type="text"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="flex-1 px-4 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-700 dark:text-slate-200 focus:ring-2 focus:ring-brand-primary outline-none transition-all"
              />
              <button
                onClick={() => onUpdateProfile(editName)}
                disabled={editName === userName || !editName.trim()}
                className="px-4 py-2 bg-brand-primary text-white rounded-lg text-sm font-bold hover:bg-brand-primary/90 transition-all disabled:bg-slate-300 disabled:cursor-not-allowed"
              >
                Save
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between pt-4 border-t border-slate-100 dark:border-slate-800">
            <div>
              <p className="font-semibold text-slate-700 dark:text-slate-200">Persona Selection</p>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Switch between Staff and IT Admin views (local mode).
              </p>
            </div>
            <button
              onClick={onRoleToggle}
              className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-brand-primary focus:ring-offset-2 ${
                role === 'admin' ? 'bg-brand-primary' : 'bg-slate-200 dark:bg-slate-700'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                  role === 'admin' ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between p-4 bg-slate-50 dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700">
            <div>
              <p className="font-bold text-slate-800 dark:text-slate-100">Launch on Startup</p>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Automatically start FixDesk AI when you log in.
              </p>
            </div>
            <button
              onClick={async () => {
                await window.electronAPI.updateSettings({ autoLaunch: !autoLaunch });
                if (onRefreshData) onRefreshData();
              }}
              className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none ${
                autoLaunch ? 'bg-brand-primary' : 'bg-slate-200 dark:bg-slate-700'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                  autoLaunch ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between pt-4 border-t border-slate-100 dark:border-slate-800">
            <div>
              <p className="font-semibold text-slate-700 dark:text-slate-200">
                Support &amp; Diagnostics
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Export sanitized logs, OS diagnostics, and tickets (API keys excluded).
              </p>
            </div>
            <button
              onClick={async () => {
                const success = await window.electronAPI.exportSupportBundle();
                if (success) addToast('Support bundle exported successfully', 'success');
              }}
              className="px-4 py-2 bg-slate-800 text-white text-xs font-bold rounded-lg hover:bg-slate-700 transition-colors"
            >
              Export Support Bundle
            </button>
          </div>

          <div className="flex items-center justify-between pt-4 border-t border-slate-100 dark:border-slate-800">
            <div>
              <p className="font-semibold text-slate-700 dark:text-slate-200">Active Workspace</p>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Isolate local tickets and solutions by workspace ID.
              </p>
            </div>
            <select
              value={activeWorkspaceId}
              onChange={(e) => handleWorkspaceChange(e.target.value)}
              className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-bold text-slate-700 dark:text-slate-200 focus:ring-2 focus:ring-brand-primary outline-none"
            >
              <option value="DEFAULT">Default Workspace</option>
              <option value="ACME_CORP">ACME Corp</option>
              <option value="GLOBEX">Globex Corporation</option>
              <option value="STARK_IND">Stark Industries</option>
            </select>
          </div>

          <div className="flex items-center justify-between pt-4 border-t border-slate-100 dark:border-slate-800">
            <div>
              <p className="font-semibold text-slate-700 dark:text-slate-200">Appearance Mode</p>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Toggle between Light and Dark mode.
              </p>
            </div>
            <button
              onClick={onDarkModeToggle}
              className="flex items-center gap-2 px-3 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors border border-slate-200 dark:border-slate-700"
            >
              {isDarkMode ? (
                <>
                  <SunIcon className="w-4 h-4 text-amber-500" />
                  <span className="text-xs font-medium text-slate-200">Light Mode</span>
                </>
              ) : (
                <>
                  <MoonIcon className="w-4 h-4 text-indigo-500" />
                  <span className="text-xs font-medium text-slate-700">Dark Mode</span>
                </>
              )}
            </button>
          </div>

          <div className="flex items-center gap-4 p-4 bg-slate-50 dark:bg-slate-800/50 rounded-xl border border-slate-100 dark:border-slate-700">
            <div
              className={`p-3 rounded-lg ${
                role === 'admin' ? 'bg-red-100 text-red-600' : 'bg-green-100 text-green-600'
              }`}
            >
              {role === 'admin' ? (
                <ShieldCheckIcon className="w-6 h-6" />
              ) : (
                <UserIcon className="w-6 h-6" />
              )}
            </div>
            <div>
              <p className="font-bold text-slate-800 dark:text-slate-100 capitalize">
                {role} Mode Active
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {role === 'admin'
                  ? 'Full access to analytics, all tickets, diagnostic terminal, and automation rules.'
                  : 'Report issues, track your tickets, and access self-service tools.'}
              </p>
            </div>
          </div>
        </div>
      </Card>

      <Card className="p-0 overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/50 flex items-center gap-3">
          <BrainCircuit className="w-5 h-5 text-slate-500" />
          <h3 className="font-bold text-slate-800 dark:text-slate-100">AI Configuration</h3>
        </div>
        <div className="p-6 space-y-6">
          {role === 'admin' && (
            <div className="p-4 bg-indigo-50 dark:bg-brand-primary/10 rounded-xl border border-brand-primary/20">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <p className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
                    <BrainCircuit className="w-4 h-4 text-brand-primary" />
                    Gemini API Key
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                        hasGeminiApiKey
                          ? 'bg-emerald-100 text-emerald-700'
                          : 'bg-amber-100 text-amber-700'
                      }`}
                    >
                      {hasGeminiApiKey ? 'Configured' : 'Not Set'}
                    </span>
                  </p>
                  <p className="text-sm text-slate-500 dark:text-slate-400">
                    Enter a new Google AI Studio API key to enable or rotate Gemini AI access.
                  </p>
                </div>
                <button
                  onClick={handleSaveApiKey}
                  disabled={!editApiKey.trim()}
                  className="px-4 py-2 bg-brand-primary text-white text-sm font-bold rounded-lg hover:opacity-90 transition-all disabled:opacity-50"
                >
                  Save Key
                </button>
              </div>
              <input
                type="password"
                value={editApiKey}
                onChange={(e) => setEditApiKey(e.target.value)}
                placeholder={
                  hasGeminiApiKey
                    ? 'Key saved locally (enter a new key to replace it)...'
                    : 'Paste your Gemini API key here...'
                }
                className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-sm focus:ring-2 focus:ring-brand-primary outline-none text-slate-800 dark:text-slate-100"
              />
              <p className="mt-2 text-[10px] text-slate-500 dark:text-slate-400">
                Encrypted with OS safeStorage and never included in support bundle exports.
              </p>
            </div>
          )}

          <div className="flex items-center justify-between pt-4 border-t border-slate-100 dark:border-slate-800">
            <div>
              <p className="font-semibold text-slate-700 dark:text-slate-200">
                AIOps Execution Policy
              </p>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Determine whether diagnostic actions run automatically or require manual approval.
              </p>
            </div>
            <div className="flex bg-slate-100 dark:bg-slate-800 p-1 rounded-lg border border-slate-200 dark:border-slate-700">
              <button
                onClick={async () => {
                  await window.electronAPI.updateSettings({ aiOpsPolicy: 'manual' });
                  if (onRefreshData) onRefreshData();
                  addToast('AIOps Policy: Manual approval required', 'success');
                }}
                className={`px-3 py-1.5 text-[10px] font-bold rounded-md transition-all ${
                  aiOpsPolicy === 'manual'
                    ? 'bg-white dark:bg-slate-700 text-brand-primary shadow-sm'
                    : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
                }`}
              >
                MANUAL
              </button>
              <button
                onClick={async () => {
                  await window.electronAPI.updateSettings({ aiOpsPolicy: 'autonomous' });
                  if (onRefreshData) onRefreshData();
                  addToast('AIOps Policy: Autonomous diagnostics active', 'info');
                }}
                className={`px-3 py-1.5 text-[10px] font-bold rounded-md transition-all ${
                  aiOpsPolicy === 'autonomous'
                    ? 'bg-white dark:bg-slate-700 text-brand-primary shadow-sm'
                    : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
                }`}
              >
                AUTONOMOUS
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

      <Card className="p-0 overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/50 flex items-center gap-3">
          <ShieldCheckIcon className="w-5 h-5 text-brand-primary" />
          <h3 className="font-bold text-slate-800 dark:text-slate-100">
            Desktop Endpoint Agent Enrollment
          </h3>
        </div>
        <div className="p-6 space-y-4">
          {agentStatus.enrolled ? (
            <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 text-xs">
              <p className="font-bold text-emerald-700 dark:text-emerald-300">
                This device is enrolled in {agentStatus.organizationName || 'your organization'}
              </p>
              <p className="text-emerald-600 dark:text-emerald-400 mt-1 font-mono">
                Device ID: {agentStatus.deviceId} ({agentStatus.serverUrl})
              </p>
            </div>
          ) : (
            <form onSubmit={handleEnrollDesktopAgent} className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <input
                type="url"
                value={enrollUrl}
                onChange={(e) => setEnrollUrl(e.target.value)}
                placeholder="Server URL (http://localhost:4000)"
                className="px-3 py-2 text-xs font-mono bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg"
              />
              <input
                type="password"
                value={enrollToken}
                onChange={(e) => setEnrollToken(e.target.value)}
                placeholder="Organization enrollment token (fxenroll_...)"
                className="px-3 py-2 text-xs font-mono bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg"
              />
              <button
                type="submit"
                disabled={!enrollToken.trim()}
                className="px-4 py-2 bg-brand-primary text-white text-xs font-bold rounded-lg hover:opacity-90 disabled:opacity-50"
              >
                Enroll This Machine
              </button>
            </form>
          )}
        </div>
      </Card>

      <Card className="p-0 overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/50 flex items-center gap-3">
          <Cog8ToothIcon className="w-5 h-5 text-slate-500" />
          <h3 className="font-bold text-slate-800 dark:text-slate-100">Developer Tools</h3>
        </div>
        <div className="p-6 space-y-6">
          <div className="flex items-center justify-between">
            <div>
              <p className="font-semibold text-slate-700 dark:text-slate-200">
                Sample Data Generator
              </p>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Populate the local workspace with 50 time-distributed sample tickets.
              </p>
            </div>
            <button
              onClick={handleGenerateMockData}
              disabled={isGenerating}
              className="px-4 py-2 bg-slate-800 dark:bg-slate-700 text-white rounded-lg text-sm font-bold hover:bg-slate-900 transition-all disabled:bg-slate-300"
            >
              {isGenerating ? 'Generating...' : 'Generate Data'}
            </button>
          </div>
        </div>
      </Card>
    </div>
  );
};

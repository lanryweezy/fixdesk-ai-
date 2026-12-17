import React, { useState, useCallback, useEffect } from 'react';
import ReactMarkdown from 'react-markdown';
import { Sidebar } from './components/Sidebar';
import { Header } from './components/Header';
import { Dashboard } from './components/Dashboard';
import { TicketsList } from './components/TicketsList';
import { TicketDetail } from './components/TicketDetail';
import { KnowledgeBase } from './components/KnowledgeBase';
import { Settings } from './components/Settings';
import { ReportIssueModal } from './components/ReportIssueModal';
import { GlobalAssistant } from './components/GlobalAssistant';
import { RemoteControlView } from './components/RemoteControlView';
import { StartRemoteSession } from './components/StartRemoteSession';
import { AutomationRules } from './components/AutomationRules';
import { SecurityAuditCenter } from './components/SecurityAuditCenter';
import { DevicesView } from './components/DevicesView';
import { AuthScreen } from './components/AuthScreen';
import { LandingPage } from './components/LandingPage';
import { EmployeePortal } from './components/EmployeePortal';
import { CommandPalette } from './components/CommandPalette';
import { Card } from './components/common/Card';
import { useToast } from './services/ToastContext';
import {
  FixDeskApiClient,
  getDefaultServerUrl,
  loadSavedSession,
  saveSession,
  type AuthSession,
  type ManagedDevice,
} from './services/apiClient';
import { backend, setActiveApiClient } from './services/backend';
import { Ticket, Activity, Solution } from './types';
import { ArrowUturnLeftIcon } from './components/icons/Icons';

export type Page =
  | 'portal'
  | 'dashboard'
  | 'tickets'
  | 'devices'
  | 'remote'
  | 'start-remote-session'
  | 'knowledge-base'
  | 'settings'
  | 'kb-article'
  | 'automation-rules'
  | 'security-center';

export default function App() {
  const { addToast } = useToast();
  const [page, setPage] = useState<Page>('dashboard');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [selectedTicket, setSelectedTicket] = useState<Ticket | null>(null);
  const [selectedSolution, setSelectedSolution] = useState<Solution | null>(null);
  const [ticketCategoryFilter, setTicketCategoryFilter] = useState<string>('');
  const [remoteTicketId, setRemoteTicketId] = useState<string | null>(null);
  const [role, setRole] = useState<'staff' | 'admin'>('admin');
  const [isDarkMode, setIsDarkMode] = useState(false);
  const [userName, setUserName] = useState('Alex Smith');
  const [userAvatar, setUserAvatar] = useState('AS');
  const [activeWorkspaceId, setActiveWorkspaceId] = useState('DEFAULT');
  const [aiOpsPolicy, setAiOpsPolicy] = useState<'autonomous' | 'manual'>('manual');
  const [autoLaunch, setAutoLaunch] = useState(false);
  const [hasGeminiApiKey, setHasGeminiApiKey] = useState(false);
  const [platform, setPlatform] = useState<string>('win32');
  const [allowedCommands, setAllowedCommands] = useState<string[]>([]);
  const [onboardingKeyInput, setOnboardingKeyInput] = useState('');
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [authSession, setAuthSession] = useState<AuthSession | null>(() => loadSavedSession());
  const [apiClient, setApiClient] = useState<FixDeskApiClient | null>(() => {
    const saved = loadSavedSession();
    if (!saved) return null;
    const client = new FixDeskApiClient(saved.serverUrl, saved.token);
    setActiveApiClient(client);
    return client;
  });
  const [standaloneMode, setStandaloneMode] = useState<boolean>(false);
  const [authViewMode, setAuthViewMode] = useState<'landing' | 'login' | 'register'>('landing');
  const [incomingRemoteRequest, setIncomingRemoteRequest] = useState<{
    sessionId: string;
    ticketId?: string;
    fromUserId?: string;
    technicianName: string;
  } | null>(null);

  const refreshTickets = useCallback(async () => {
    const storedTickets = await backend.getTickets();
    setTickets(storedTickets);
  }, []);

  const refreshSettings = useCallback(async () => {
    const storedSettings = await window.electronAPI.getSettings();
    if (!storedSettings) return;
    setRole(storedSettings.role);
    setIsDarkMode(storedSettings.isDarkMode);
    if (storedSettings.userName) setUserName(storedSettings.userName);
    if (storedSettings.userAvatar) setUserAvatar(storedSettings.userAvatar);
    if (storedSettings.activeWorkspaceId) setActiveWorkspaceId(storedSettings.activeWorkspaceId);
    if (storedSettings.aiOpsPolicy) setAiOpsPolicy(storedSettings.aiOpsPolicy);
    if (storedSettings.autoLaunch !== undefined) setAutoLaunch(storedSettings.autoLaunch);
    setHasGeminiApiKey(Boolean(storedSettings.hasGeminiApiKey));
    if (storedSettings.platform) setPlatform(storedSettings.platform);
    if (storedSettings.allowedCommands) setAllowedCommands(storedSettings.allowedCommands);
  }, []);

  useEffect(() => {
    const offAIOps = window.electronAPI.onAIOpsNotification((data) => {
      addToast(`${data.title}: ${data.message}`, 'success');
      void refreshTickets();
    });

    const offNavigate = window.electronAPI.onNavigate((target: string) => {
      if (target === 'report-issue') {
        setIsModalOpen(true);
      } else if (target === 'dashboard') {
        setPage('dashboard');
      }
    });

    const initApp = async () => {
      if (authSession && apiClient) {
        const mappedRole = authSession.user.role === 'end_user' ? 'staff' : 'admin';
        setRole(mappedRole);
        setUserName(authSession.user.name);
        setUserAvatar(authSession.user.avatar);
        setActiveWorkspaceId(authSession.organization.name);
        setAiOpsPolicy(authSession.organization.aiOpsPolicy);
        setHasGeminiApiKey(authSession.organization.hasGeminiApiKey);
        if (mappedRole === 'staff') setPage('portal');
        apiClient.connectRealtime();
        await refreshTickets();
        return;
      }

      if (!standaloneMode) return;

      await Promise.all([refreshTickets(), refreshSettings()]);
      const settings = await window.electronAPI.getSettings();
      if (settings && !settings.hasGeminiApiKey && settings.platform !== 'browser') {
        setShowOnboarding(true);
      }
    };
    void initApp();

    let offTicketCreated: (() => void) | undefined;
    let offTicketUpdated: (() => void) | undefined;
    let offRemoteRequest: (() => void) | undefined;

    if (apiClient) {
      offTicketCreated = apiClient.on('ticket:created', (ticket: Ticket) => {
        setTickets((prev) => [ticket, ...prev.filter((t) => t.id !== ticket.id)]);
        addToast(`New ticket: ${ticket.title}`, 'info');
      });
      offTicketUpdated = apiClient.on('ticket:updated', (ticket: Ticket) => {
        setTickets((prev) => prev.map((t) => (t.id === ticket.id ? ticket : t)));
        setSelectedTicket((prev) => (prev && prev.id === ticket.id ? ticket : prev));
      });
      offRemoteRequest = apiClient.on('remote:request', (req) => {
        setIncomingRemoteRequest(req);
      });
    }

    const handleKeyShortcut = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsCommandPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyShortcut);

    return () => {
      window.removeEventListener('keydown', handleKeyShortcut);
      if (typeof offAIOps === 'function') offAIOps();
      if (typeof offNavigate === 'function') offNavigate();
      if (offTicketCreated) offTicketCreated();
      if (offTicketUpdated) offTicketUpdated();
      if (offRemoteRequest) offRemoteRequest();
    };
  }, [addToast, refreshTickets, refreshSettings, authSession, apiClient, standaloneMode]);

  const handleAuthenticated = useCallback((session: AuthSession) => {
    const client = new FixDeskApiClient(session.serverUrl, session.token);
    setActiveApiClient(client);
    setApiClient(client);
    setAuthSession(session);
    setStandaloneMode(false);
    addToast(`Signed in to ${session.organization.name}`, 'success');
  }, [addToast]);

  const handleSignOut = useCallback(() => {
    apiClient?.disconnectRealtime();
    setActiveApiClient(null);
    setApiClient(null);
    setAuthSession(null);
    saveSession(null);
    setTickets([]);
    setSelectedTicket(null);
    setStandaloneMode(false);
  }, [apiClient]);

  const handleStartRemoteForDevice = useCallback(
    (device: ManagedDevice) => {
      if (apiClient) {
        apiClient.sendRealtime('remote:request', {
          sessionId: `REM-${Date.now()}`,
          targetDeviceId: device.id,
        });
        addToast(`Sent remote assistance request to ${device.hostname}`, 'info');
      }
      setPage('remote');
    },
    [apiClient, addToast]
  );

  const handleCreateTicket = async (newTicket: Omit<Ticket, 'id' | 'createdAt' | 'reportedBy'>) => {
    const aiInsight = await backend.categorizeAndPrioritize(
      newTicket.title,
      newTicket.description
    );

    const diagnostics = await window.electronAPI.getSystemDiagnostics();
    const diagnosticLog = diagnostics.error
      ? 'Failed to gather system diagnostics.'
      : `System Diagnostics: ${diagnostics.distro} (${diagnostics.release}), ${diagnostics.cpuModel}, ${diagnostics.totalMemory} RAM, Uptime: ${diagnostics.uptime}`;

    const initialActivity: Activity = {
      id: Math.random().toString(36).slice(2, 11),
      timestamp: new Date().toISOString(),
      type: 'note',
      message: `Ticket created and auto-categorized as ${aiInsight.category} with ${aiInsight.priority} priority.`,
      user: 'FixDesk AI',
    };

    const ticket: Ticket = {
      ...newTicket,
      priority: aiInsight.priority,
      category: aiInsight.category,
      sentiment: newTicket.sentiment || aiInsight.sentiment || 'Neutral',
      title: newTicket.title.includes(':')
        ? newTicket.title
        : `${aiInsight.category}: ${newTicket.title}`,
      id: `TICK-${Math.random().toString(36).slice(2, 11).toUpperCase()}`,
      createdAt: new Date().toISOString(),
      reportedBy: userName,
      activities: [initialActivity],
      logs: [diagnosticLog],
    };

    const createdTicket = await backend.createTicket(ticket);
    setTickets((prevTickets) => [createdTicket, ...prevTickets.filter((t) => t.id !== createdTicket.id)]);
    setIsModalOpen(false);
    setPage('tickets');
    setSelectedTicket(createdTicket);
  };

  const handleSelectTicket = useCallback((ticket: Ticket) => {
    setSelectedTicket(ticket);
  }, []);

  const handleBackToList = useCallback(async () => {
    setSelectedTicket(null);
    setSelectedSolution(null);
    setPage((prev) => (prev === 'kb-article' ? 'knowledge-base' : prev));
    await refreshTickets();
  }, [refreshTickets]);

  const handleTicketUpdate = useCallback((updatedTicket: Ticket) => {
    setTickets((prev) => prev.map((t) => (t.id === updatedTicket.id ? updatedTicket : t)));
    setSelectedTicket(updatedTicket);
  }, []);

  const handleRequestRemote = useCallback((ticketId: string) => {
    setRemoteTicketId(ticketId);
    setPage('start-remote-session');
  }, []);

  const handleRoleToggle = useCallback(async () => {
    const newRole = role === 'admin' ? 'staff' : 'admin';
    setRole(newRole);
    await window.electronAPI.updateSettings({ role: newRole });
    if (newRole === 'staff' && (page === 'dashboard' || page === 'devices' || page === 'automation-rules' || page === 'security-center' || page === 'remote')) {
      setPage('portal');
    } else if (newRole === 'admin' && page === 'portal') {
      setPage('dashboard');
    }
  }, [role, page]);

  const handleDarkModeToggle = useCallback(async () => {
    const newMode = !isDarkMode;
    setIsDarkMode(newMode);
    await window.electronAPI.updateSettings({ isDarkMode: newMode });
  }, [isDarkMode]);

  const handleUpdateProfile = useCallback(async (name: string) => {
    const avatar = name
      .trim()
      .split(/\s+/)
      .map((n) => n[0])
      .join('')
      .toUpperCase()
      .slice(0, 2);
    setUserName(name);
    setUserAvatar(avatar || 'U');
    await window.electronAPI.updateSettings({ userName: name, userAvatar: avatar || 'U' });
  }, []);

  const handleWorkspaceChange = useCallback(
    async (id: string) => {
      await window.electronAPI.updateSettings({ activeWorkspaceId: id });
      setActiveWorkspaceId(id);
      setSelectedTicket(null);
      await refreshTickets();
      addToast(`Switched to workspace: ${id}`, 'success');
    },
    [refreshTickets, addToast]
  );

  const handleSelectSolution = useCallback((solution: Solution) => {
    setSelectedSolution(solution);
    setPage('kb-article');
  }, []);

  const handleFilterTicketsByCategory = useCallback((category: string) => {
    setTicketCategoryFilter(category);
    setSelectedTicket(null);
    setPage('tickets');
  }, []);

  const handleSetPage = useCallback((nextPage: Page) => {
    setSelectedTicket(null);
    setSelectedSolution(null);
    if (nextPage !== 'tickets') {
      setTicketCategoryFilter('');
    }
    setPage(nextPage);
  }, []);

  const renderPage = () => {
    if (page === 'kb-article' && selectedSolution) {
      return (
        <div className="max-w-4xl mx-auto space-y-5">
          <button
            onClick={handleBackToList}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#52525B] dark:text-[#A1A1AA] hover:text-[#111113] dark:hover:text-white transition-colors"
          >
            <ArrowUturnLeftIcon className="w-3.5 h-3.5" />
            Back to Knowledge Base
          </button>
          <Card className="p-6 space-y-4">
            <div className="pb-4 border-b border-[#E6E5E0] dark:border-[#26262B]">
              <span className="text-[11px] font-mono text-[#71717A]">{selectedSolution.id}</span>
              <h1 className="text-xl font-semibold tracking-tight text-[#111113] dark:text-[#F4F4F5] mt-1">
                {selectedSolution.problemDescription}
              </h1>
            </div>
            <div className="prose prose-sm dark:prose-invert max-w-none text-[#3F3F46] dark:text-[#D4D4D8]">
              <ReactMarkdown>{selectedSolution.solutionDescription}</ReactMarkdown>
            </div>
          </Card>
        </div>
      );
    }

    if (page === 'tickets' && selectedTicket) {
      return (
        <TicketDetail
          ticket={selectedTicket}
          onBack={handleBackToList}
          onUpdate={handleTicketUpdate}
          onRequestRemote={handleRequestRemote}
          role={role}
          userName={userName}
        />
      );
    }

    switch (page) {
      case 'portal':
        return (
          <EmployeePortal
            userName={userName}
            organizationName={authSession?.organization.name}
            tickets={tickets}
            onSelectTicket={(t) => {
              setSelectedTicket(t);
              setPage('tickets');
            }}
            onReportIssue={() => setIsModalOpen(true)}
            onStartScreenShare={() => setPage('start-remote-session')}
            onOpenKnowledgeBase={() => setPage('knowledge-base')}
            onRefreshTickets={refreshTickets}
          />
        );
      case 'dashboard':
        return (
          <Dashboard
            tickets={tickets}
            role={role}
            platform={platform}
            onFilterTickets={handleFilterTicketsByCategory}
          />
        );
      case 'tickets':
        return (
          <TicketsList
            tickets={tickets}
            onSelectTicket={handleSelectTicket}
            role={role}
            userName={userName}
            initialSearch={ticketCategoryFilter}
            onRefresh={refreshTickets}
          />
        );
      case 'devices':
        return (
          <DevicesView
            apiClient={apiClient}
            enrollmentToken={authSession?.organization.enrollmentToken}
            onStartRemoteForDevice={handleStartRemoteForDevice}
          />
        );
      case 'knowledge-base':
        return <KnowledgeBase role={role} onSelectSolution={handleSelectSolution} />;
      case 'automation-rules':
        return <AutomationRules />;
      case 'security-center':
        return <SecurityAuditCenter allowedCommands={allowedCommands} />;
      case 'settings':
        return (
          <Settings
            role={role}
            onRoleToggle={handleRoleToggle}
            isDarkMode={isDarkMode}
            onDarkModeToggle={handleDarkModeToggle}
            userName={userName}
            onUpdateProfile={handleUpdateProfile}
            activeWorkspaceId={activeWorkspaceId}
            aiOpsPolicy={aiOpsPolicy}
            autoLaunch={autoLaunch}
            hasGeminiApiKey={hasGeminiApiKey}
            apiClient={apiClient}
            authSession={authSession}
            onOrganizationUpdated={(org) => {
              if (!authSession) return;
              const next = { ...authSession, organization: org };
              setAuthSession(next);
              saveSession(next);
              setAiOpsPolicy(org.aiOpsPolicy);
              setHasGeminiApiKey(org.hasGeminiApiKey);
            }}
            onSwitchedWorkspace={(nextSession) => {
              handleAuthenticated(nextSession);
            }}
            onRefreshData={async () => {
              await Promise.all([refreshSettings(), refreshTickets()]);
            }}
          />
        );
      case 'remote':
        return <RemoteControlView ticketId={remoteTicketId || undefined} />;
      case 'start-remote-session':
        return <StartRemoteSession ticketId={remoteTicketId || undefined} />;
      default:
        return (
          <Dashboard
            tickets={tickets}
            role={role}
            platform={platform}
            onFilterTickets={handleFilterTicketsByCategory}
          />
        );
    }
  };

  if (!authSession && !standaloneMode) {
    if (authViewMode === 'landing') {
      return (
        <LandingPage
          onOpenAuth={(mode) => setAuthViewMode(mode)}
          onContinueOffline={() => setStandaloneMode(true)}
          onStartDemoSandbox={async () => {
            try {
              const session = await FixDeskApiClient.startDemoSandbox(getDefaultServerUrl());
              handleAuthenticated(session);
              addToast('Launched pre-populated Demo Sandbox — explore freely!', 'success');
            } catch (err) {
              addToast(`Could not start Demo Sandbox: ${(err as Error).message}`, 'error');
            }
          }}
        />
      );
    }
    return (
      <AuthScreen
        initialMode={authViewMode}
        onAuthenticated={handleAuthenticated}
        onContinueOffline={() => setStandaloneMode(true)}
        onBackToLanding={() => setAuthViewMode('landing')}
      />
    );
  }

  if (showOnboarding) {
    return (
      <div
        className={`flex items-center justify-center h-screen font-sans p-4 ${
          isDarkMode ? 'dark bg-[#0B0B0D]' : 'bg-[#FAF9F7]'
        }`}
      >
        <Card className="max-w-md w-full p-7 space-y-5">
          <div>
            <div className="w-8 h-8 rounded bg-[#111113] dark:bg-white text-white dark:text-[#09090B] font-mono text-sm font-semibold flex items-center justify-center mb-4">
              F
            </div>
            <h1 className="text-lg font-semibold tracking-tight text-[#111113] dark:text-[#F4F4F5]">
              Configure FixDesk AI
            </h1>
            <p className="text-xs text-[#71717A] mt-1 leading-relaxed">
              Add your Google AI Studio Gemini API key to enable AI triage and diagnostics, or skip to continue in local mode.
            </p>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-[11px] font-medium text-[#52525B] dark:text-[#A1A1AA] mb-1">
                Gemini API Key
              </label>
              <input
                type="password"
                value={onboardingKeyInput}
                placeholder="Paste your Google AI Studio key"
                className="w-full px-3 py-2 text-xs font-mono bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md outline-none focus:border-[#111113] dark:focus:border-white text-[#111113] dark:text-[#F4F4F5]"
                onChange={(e) => setOnboardingKeyInput(e.target.value)}
              />
            </div>
            <button
              onClick={async () => {
                if (!onboardingKeyInput.trim()) return;
                await window.electronAPI.updateSettings({
                  geminiApiKey: onboardingKeyInput.trim(),
                  role: 'admin',
                });
                setOnboardingKeyInput('');
                await refreshSettings();
                setShowOnboarding(false);
                addToast('Gemini API key configured', 'success');
              }}
              disabled={!onboardingKeyInput.trim()}
              className="w-full py-2 bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium rounded-md hover:opacity-90 disabled:opacity-40"
            >
              Save Key &amp; Continue
            </button>

            <button
              onClick={() => setShowOnboarding(false)}
              className="w-full py-2 border border-[#E6E5E0] dark:border-[#26262B] text-[#52525B] dark:text-[#A1A1AA] text-xs font-medium rounded-md hover:bg-[#FAF9F7] dark:hover:bg-[#1D1D21]"
            >
              Skip for now
            </button>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div
      className={`flex h-screen font-sans ${
        isDarkMode
          ? 'dark bg-[#0B0B0D] text-[#F4F4F5]'
          : 'bg-[#FAF9F7] text-[#111113]'
      }`}
    >
      <Sidebar
        currentPage={page}
        setPage={handleSetPage}
        onReportIssue={() => setIsModalOpen(true)}
        role={role}
        serverRole={authSession?.user.role}
        onRoleToggle={authSession ? undefined : handleRoleToggle}
        tickets={tickets}
        userName={userName}
        isCloudMode={Boolean(authSession)}
      />
      <div className="flex-1 flex flex-col overflow-hidden">
        <Header
          role={role}
          serverRole={authSession?.user.role}
          userName={userName}
          userAvatar={userAvatar}
          activeWorkspaceId={activeWorkspaceId}
          onWorkspaceChange={authSession ? undefined : handleWorkspaceChange}
          organizationName={authSession?.organization.name}
          onSignOut={authSession ? handleSignOut : undefined}
          onOpenCommandPalette={() => setIsCommandPaletteOpen(true)}
        />
        <main className="flex-1 overflow-y-auto px-6 py-6 lg:px-8 lg:py-7">{renderPage()}</main>
      </div>
      {role === 'admin' && <GlobalAssistant />}
      {incomingRemoteRequest && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[110] p-4">
          <Card className="max-w-md w-full p-6 space-y-4 shadow-xl">
            <div>
              <span className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                Incoming Session Request
              </span>
              <h3 className="text-base font-semibold text-[#111113] dark:text-[#F4F4F5] mt-0.5">
                Remote Support Permission
              </h3>
              <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] mt-2 leading-relaxed">
                <strong className="text-[#111113] dark:text-white">{incomingRemoteRequest.technicianName}</strong>{' '}
                is requesting permission to view your screen. Control starts in view-only mode until you explicitly arm it.
              </p>
            </div>
            <div className="flex gap-2 justify-end pt-2">
              <button
                type="button"
                onClick={() => {
                  apiClient?.sendRealtime('remote:consent', {
                    sessionId: incomingRemoteRequest.sessionId,
                    toUserId: incomingRemoteRequest.fromUserId,
                    accepted: false,
                  });
                  setIncomingRemoteRequest(null);
                  addToast('Remote support request declined', 'info');
                }}
                className="px-3 py-1.5 text-xs font-medium rounded-md border border-[#E6E5E0] dark:border-[#26262B] text-[#52525B] dark:text-[#A1A1AA] hover:text-[#111113] dark:hover:text-white"
              >
                Decline
              </button>
              <button
                type="button"
                onClick={() => {
                  apiClient?.sendRealtime('remote:consent', {
                    sessionId: incomingRemoteRequest.sessionId,
                    toUserId: incomingRemoteRequest.fromUserId,
                    accepted: true,
                  });
                  setIncomingRemoteRequest(null);
                  setPage('start-remote-session');
                  addToast('Remote support request accepted', 'success');
                }}
                className="px-3.5 py-1.5 text-xs font-medium rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] hover:opacity-90"
              >
                Allow Screen Share
              </button>
            </div>
          </Card>
        </div>
      )}
      {isModalOpen && (
        <ReportIssueModal
          role={role}
          onClose={() => setIsModalOpen(false)}
          onTicketCreated={handleCreateTicket}
        />
      )}
      <CommandPalette
        isOpen={isCommandPaletteOpen}
        onClose={() => setIsCommandPaletteOpen(false)}
        role={role}
        tickets={tickets}
        onNavigate={handleSetPage}
        onSelectTicket={handleSelectTicket}
        onNewTicket={() => setIsModalOpen(true)}
        onToggleDarkMode={handleDarkModeToggle}
      />
    </div>
  );
}

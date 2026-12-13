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
import { Card } from './components/common/Card';
import { useToast } from './services/ToastContext';
import { Ticket, Activity, Solution } from './types';
import { BrainCircuit, ArrowUturnLeftIcon } from './components/icons/Icons';

export type Page =
  | 'dashboard'
  | 'tickets'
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

  const refreshTickets = useCallback(async () => {
    const storedTickets = await window.electronAPI.getTickets();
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
      await Promise.all([refreshTickets(), refreshSettings()]);
      const settings = await window.electronAPI.getSettings();
      if (settings && !settings.hasGeminiApiKey && settings.platform !== 'browser') {
        setShowOnboarding(true);
      }
    };
    void initApp();

    return () => {
      if (typeof offAIOps === 'function') offAIOps();
      if (typeof offNavigate === 'function') offNavigate();
    };
  }, [addToast, refreshTickets, refreshSettings]);

  const handleCreateTicket = async (newTicket: Omit<Ticket, 'id' | 'createdAt' | 'reportedBy'>) => {
    const aiInsight = await window.electronAPI.categorizeAndPrioritize(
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

    const createdTicket = await window.electronAPI.createTicket(ticket);
    setTickets((prevTickets) => [createdTicket, ...prevTickets]);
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
    if (newRole === 'staff' && (page === 'dashboard' || page === 'automation-rules' || page === 'security-center' || page === 'remote')) {
      setPage('tickets');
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
        <div className="max-w-4xl mx-auto">
          <button
            onClick={handleBackToList}
            className="flex items-center gap-2 text-sm font-medium text-slate-600 dark:text-slate-400 hover:text-brand-primary mb-6 transition-colors"
          >
            <ArrowUturnLeftIcon className="w-5 h-5" />
            Back to Knowledge Base
          </button>
          <Card className="p-8">
            <div className="flex items-center gap-3 mb-6">
              <BrainCircuit className="w-8 h-8 text-brand-primary" />
              <h2 className="text-3xl font-bold text-slate-800 dark:text-slate-100">
                {selectedSolution.problemDescription}
              </h2>
            </div>
            <div className="prose dark:prose-invert max-w-none prose-indigo">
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

  if (showOnboarding) {
    return (
      <div
        className={`flex items-center justify-center h-screen font-sans ${
          isDarkMode ? 'dark bg-slate-900' : 'bg-slate-100'
        }`}
      >
        <Card className="max-w-md w-full p-10 text-center shadow-2xl">
          <BrainCircuit className="w-16 h-16 text-brand-primary mx-auto mb-6" />
          <h1 className="text-3xl font-black text-slate-800 dark:text-slate-100 mb-2 tracking-tight">
            Welcome to FixDesk AI
          </h1>
          <p className="text-slate-500 dark:text-slate-400 mb-8">
            Add your Google AI Studio Gemini API key to enable AI triage and diagnostics, or continue in local mode.
          </p>

          <div className="space-y-4">
            <div className="text-left">
              <label className="block text-xs font-bold text-slate-400 uppercase tracking-widest mb-1.5 ml-1">
                Gemini API Key
              </label>
              <input
                type="password"
                value={onboardingKeyInput}
                placeholder="Enter your Google AI Studio key"
                className="w-full px-4 py-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-brand-primary outline-none text-slate-800 dark:text-slate-100"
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
                addToast('Gemini API key configured successfully', 'success');
              }}
              disabled={!onboardingKeyInput.trim()}
              className="w-full py-3.5 bg-brand-primary text-white font-bold rounded-xl shadow-lg hover:opacity-90 transition-all disabled:opacity-50"
            >
              Save Key &amp; Continue
            </button>

            <button
              onClick={() => setShowOnboarding(false)}
              className="w-full py-3 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-semibold rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800 transition-all text-sm"
            >
              Skip for now (configure later in Settings)
            </button>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div
      className={`flex h-screen font-sans ${
        isDarkMode ? 'dark bg-slate-900 text-slate-100' : 'bg-slate-100 text-slate-800'
      }`}
    >
      <Sidebar
        currentPage={page}
        setPage={handleSetPage}
        onReportIssue={() => setIsModalOpen(true)}
        role={role}
        onRoleToggle={handleRoleToggle}
        tickets={tickets}
        userName={userName}
      />
      <div className="flex-1 flex flex-col overflow-hidden">
        <Header
          role={role}
          userName={userName}
          userAvatar={userAvatar}
          activeWorkspaceId={activeWorkspaceId}
          onWorkspaceChange={handleWorkspaceChange}
        />
        <main className="flex-1 overflow-y-auto p-8">{renderPage()}</main>
      </div>
      <GlobalAssistant />
      {isModalOpen && (
        <ReportIssueModal
          role={role}
          onClose={() => setIsModalOpen(false)}
          onTicketCreated={handleCreateTicket}
        />
      )}
    </div>
  );
}

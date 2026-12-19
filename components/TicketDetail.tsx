import React, { useState, useEffect } from 'react';
import ReactMarkdown from 'react-markdown';
import { Ticket, TicketStatus, Solution, Activity } from '../types';
import { Card } from './common/Card';
import {
  ArrowUturnLeftIcon,
  SpinnerIcon,
  PaperAirplaneIcon,
  BookmarkIcon,
  SparklesIcon,
  ListBulletIcon,
} from './icons/Icons';
import { useToast } from '../services/ToastContext';
import { backend, getActiveApiClient } from '../services/backend';

interface TicketDetailProps {
  ticket: Ticket;
  onBack: () => void;
  onUpdate?: (ticket: Ticket) => void;
  onRequestRemote?: (ticketId: string) => void;
  role?: 'staff' | 'admin';
  userName?: string;
}

const STATUS_DOT: Record<TicketStatus, string> = {
  [TicketStatus.NEW]: 'bg-[#2563EB]',
  [TicketStatus.IN_PROGRESS]: 'bg-amber-500',
  [TicketStatus.RESOLVED]: 'bg-emerald-600',
  [TicketStatus.AI_RESOLVED]: 'bg-[#111113] dark:bg-white',
  [TicketStatus.NEEDS_ATTENTION]: 'bg-red-600',
  [TicketStatus.SELF_HEALED]: 'bg-emerald-600',
};

export const TicketDetail: React.FC<TicketDetailProps> = ({
  ticket: initialTicket,
  onBack,
  onUpdate,
  onRequestRemote,
  role = 'admin',
  userName = 'Alex Smith',
}) => {
  const { addToast } = useToast();
  const [ticket, setTicket] = useState<Ticket>(initialTicket);
  const [isRequesting, setIsRequesting] = useState(false);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
  const [isAutoResolving, setIsAutoResolving] = useState(false);
  const [isRunningTicketToFix, setIsRunningTicketToFix] = useState(false);
  const [checkedGuideStepIds, setCheckedGuideStepIds] = useState<string[]>([]);
  const [isCompletingGuide, setIsCompletingGuide] = useState(false);
  const [isVerifyingAi, setIsVerifyingAi] = useState(false);
  const [isSyncingChannels, setIsSyncingChannels] = useState(false);
  const [liveViewers, setLiveViewers] = useState<Array<{ userId: string; userName: string }>>([]);

  useEffect(() => {
    const client = getActiveApiClient();
    if (!client || role !== 'admin') return;
    client.sendRealtime('presence:ticket_enter', { ticketId: ticket.id });
    const off = client.on('presence:ticket_viewers', (ev) => {
      if (ev?.ticketId === ticket.id && Array.isArray(ev.viewers)) {
        setLiveViewers(ev.viewers.filter((v: any) => v.userName !== userName));
      }
    });
    return () => {
      off();
      client.sendRealtime('presence:ticket_leave', { ticketId: ticket.id });
    };
  }, [ticket.id, role, userName]);
  const [identityTargetEmail, setIdentityTargetEmail] = useState('');
  const [isRunningIdentity, setIsRunningIdentity] = useState(false);
  const [isResolutionModalOpen, setIsResolutionModalOpen] = useState(false);
  const [resolutionText, setResolutionText] = useState(initialTicket.resolution || '');

  useEffect(() => {
    setTicket(initialTicket);
    setResolutionText(initialTicket.resolution || '');
  }, [initialTicket]);

  const [internalNote, setInternalNote] = useState('');
  const [recommendedSolutions, setRecommendedSolutions] = useState<Solution[]>([]);
  const [isLoadingSolutions, setIsLoadingSolutions] = useState(false);
  const [chatMessage, setChatMessage] = useState('');
  const [chatHistory, setChatHistory] = useState<{ role: 'user' | 'ai'; content: string }[]>([]);
  const [isTyping, setIsTyping] = useState(false);
  const [isDrafting, setIsDrafting] = useState(false);
  const chatContainerRef = React.useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (chatContainerRef.current) {
      chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
    }
  }, [chatHistory, isTyping]);

  const [summary, setSummary] = useState<string | null>(null);
  const [isSummarizing, setIsSummarizing] = useState(false);

  useEffect(() => {
    const fetchRecommendedSolutions = async () => {
      setIsLoadingSolutions(true);
      try {
        const solutions = await backend.findSolutions(ticket.title + ' ' + ticket.description);
        setRecommendedSolutions(solutions);
      } catch (error) {
        console.error('Error finding solutions:', error);
      } finally {
        setIsLoadingSolutions(false);
      }
    };
    if (ticket.status !== TicketStatus.RESOLVED && ticket.status !== TicketStatus.AI_RESOLVED) {
      void fetchRecommendedSolutions();
    }
  }, [ticket.id]);

  const handleStatusChange = async (newStatus: TicketStatus) => {
    if (newStatus === TicketStatus.RESOLVED) {
      setIsResolutionModalOpen(true);
      return;
    }
    setIsUpdatingStatus(true);
    try {
      const activity: Activity = {
        id: Math.random().toString(36).slice(2, 11),
        timestamp: new Date().toISOString(),
        type: 'status_change',
        message: `Changed status from ${ticket.status} to ${newStatus}`,
        user: userName,
      };
      const updatedTicket = await backend.updateTicket({
        ...ticket,
        status: newStatus,
        activities: [...(ticket.activities || []), activity],
      });
      setTicket(updatedTicket);
      if (onUpdate) onUpdate(updatedTicket);
      addToast(`Status updated to ${newStatus}`, 'success');
    } catch (error) {
      addToast(`Failed to update status: ${(error as Error).message}`, 'error');
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  const handleAutoResolve = async () => {
    const client = getActiveApiClient();
    if (!client) {
      addToast('Autonomous AI resolution requires connected server mode.', 'error');
      return;
    }
    setIsAutoResolving(true);
    try {
      const result = await client.autoResolveTicket(ticket.id);
      if (result.ticket) {
        setTicket(result.ticket);
        if (onUpdate) onUpdate(result.ticket);
      }
      if (result.outcome?.resolved) {
        addToast('FixDesk AI resolved this ticket autonomously.', 'success');
      } else {
        addToast(
          result.assignedTechnician
            ? `Escalated to ${result.assignedTechnician} for human IT review.`
            : 'Ticket requires human IT review.',
          'info'
        );
      }
    } catch (error) {
      addToast(`Auto-resolve failed: ${(error as Error).message}`, 'error');
    } finally {
      setIsAutoResolving(false);
    }
  };

  const handleVerifyAiResolution = async (verified: boolean) => {
    const client = getActiveApiClient();
    setIsVerifyingAi(true);
    try {
      if (client) {
        const res = await client.verifyTicketResolution(ticket.id, verified);
        setTicket(res.ticket);
        if (onUpdate) onUpdate(res.ticket);
        if (verified) {
          addToast('Confirmed FixDesk AI resolution worked.', 'success');
        } else {
          addToast(
            res.assignedTechnician
              ? `Reopened and escalated to ${res.assignedTechnician}.`
              : 'Reopened and escalated to human IT.',
            'info'
          );
        }
      } else {
        const updated = await backend.updateTicket({
          ...ticket,
          status: verified ? ticket.status : TicketStatus.NEEDS_ATTENTION,
          aiVerificationStatus: verified ? 'verified' : 'reopened',
        });
        setTicket(updated);
        if (onUpdate) onUpdate(updated);
        addToast(verified ? 'Marked verified solved' : 'Escalated to human IT', 'success');
      }
    } catch (err) {
      addToast(`Verification failed: ${(err as Error).message}`, 'error');
    } finally {
      setIsVerifyingAi(false);
    }
  };

  const handleSyncToChannels = async () => {
    const client = getActiveApiClient();
    if (!client) return;
    setIsSyncingChannels(true);
    try {
      const res = await client.notifyTicketChannels(ticket.id);
      if (res.deliveries.length === 0) {
        addToast('No Slack, Teams, ClickUp, or Jira webhooks configured yet (Settings -> SSO & Integrations).', 'info');
      } else {
        const okCount = res.deliveries.filter((d) => d.ok).length;
        addToast(`Synced ticket to ${okCount}/${res.deliveries.length} connected channel(s)`, 'success');
      }
    } catch (err) {
      addToast((err as Error).message, 'error');
    } finally {
      setIsSyncingChannels(false);
    }
  };

  const handleRunIdentityAction = async (
    action:
      | 'unlock_account'
      | 'revoke_sessions'
      | 'trigger_password_reset'
      | 'reset_mfa'
      | 'lookup_user_licenses'
  ) => {
    const client = getActiveApiClient();
    if (!client || !identityTargetEmail.trim()) {
      addToast('Enter the employee email address first.', 'error');
      return;
    }
    setIsRunningIdentity(true);
    try {
      const res = await client.executeIdentityAction({
        action,
        targetEmail: identityTargetEmail.trim(),
        ticketId: ticket.id,
      });
      addToast(res.summary, 'success');
      const refreshedList = await client.getTickets();
      const updated = refreshedList.find((t) => t.id === ticket.id);
      if (updated) {
        setTicket(updated);
        if (onUpdate) onUpdate(updated);
      }
    } catch (err) {
      addToast((err as Error).message, 'error');
    } finally {
      setIsRunningIdentity(false);
    }
  };

  const handleSaveResolution = async () => {
    setIsUpdatingStatus(true);
    try {
      const activity: Activity = {
        id: Math.random().toString(36).slice(2, 11),
        timestamp: new Date().toISOString(),
        type: 'resolution',
        message: `Resolved issue: ${resolutionText}`,
        user: userName,
      };
      const savedTicket = await backend.updateTicket({
        ...ticket,
        status: TicketStatus.RESOLVED,
        resolution: resolutionText,
        activities: [...(ticket.activities || []), activity],
      });
      setTicket(savedTicket);
      if (onUpdate) onUpdate(savedTicket);
      setIsResolutionModalOpen(false);
      addToast('Ticket marked as resolved', 'success');
    } catch (error) {
      addToast(`Failed to save resolution: ${(error as Error).message}`, 'error');
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  const handleAssignToMe = async () => {
    setIsUpdatingStatus(true);
    try {
      const activity: Activity = {
        id: Math.random().toString(36).slice(2, 11),
        timestamp: new Date().toISOString(),
        type: 'assignment',
        message: `Assigned ticket to ${userName}`,
        user: userName,
      };
      const savedTicket = await backend.updateTicket({
        ...ticket,
        assignedTo: userName,
        activities: [...(ticket.activities || []), activity],
      });
      setTicket(savedTicket);
      if (onUpdate) onUpdate(savedTicket);
      addToast('Ticket assigned to you', 'success');
    } catch (error) {
      addToast(`Failed to assign ticket: ${(error as Error).message}`, 'error');
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  const handleConvertToKB = async () => {
    if (!ticket.resolution) return;
    setIsUpdatingStatus(true);
    try {
      const aiArticle = await backend.generateKbArticle(ticket);
      await backend.createSolution({
        problemDescription: ticket.title,
        solutionDescription: aiArticle,
        actions: [],
      });

      const activity: Activity = {
        id: Math.random().toString(36).slice(2, 11),
        timestamp: new Date().toISOString(),
        type: 'note',
        message: 'Converted this resolved ticket into a Knowledge Base solution.',
        user: userName,
      };
      const updatedTicket = await backend.updateTicket({
        ...ticket,
        activities: [...(ticket.activities || []), activity],
      });
      setTicket(updatedTicket);
      if (onUpdate) onUpdate(updatedTicket);
      addToast('Added to Knowledge Base', 'success');
    } catch {
      addToast('Failed to add to Knowledge Base', 'error');
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  const handleRequestAssistance = () => {
    setIsRequesting(true);
    if (onRequestRemote) {
      onRequestRemote(ticket.id);
    }
  };

  const handleApproveMitigation = async () => {
    if (!ticket.mitigationCommand) return;
    setIsUpdatingStatus(true);
    try {
      const { stdout, stderr } = await window.electronAPI.executeCommand([ticket.mitigationCommand]);
      const activity: Activity = {
        id: Math.random().toString(36).slice(2, 11),
        timestamp: new Date().toISOString(),
        type: 'resolution',
        message: `Approved and executed mitigation: ${ticket.mitigationCommand}`,
        user: userName,
      };
      const updatedTicket = await backend.updateTicket({
        ...ticket,
        status: TicketStatus.SELF_HEALED,
        resolution: 'AIOps mitigation executed with manual approval.',
        logs: [...(ticket.logs || []), `Manual Fix Output: ${stdout || stderr}`],
        activities: [...(ticket.activities || []), activity],
      });
      setTicket(updatedTicket);
      if (onUpdate) onUpdate(updatedTicket);
      addToast('Mitigation command executed', 'success');
    } catch {
      addToast('Failed to execute mitigation command', 'error');
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  const handleSendMessage = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!chatMessage.trim()) return;

    const userMsg = chatMessage;
    setChatHistory((prev) => [...prev, { role: 'user', content: userMsg }]);
    setChatMessage('');
    setIsTyping(true);

    try {
      const aiResponse = await backend.askAboutTicket(ticket, userMsg);
      setChatHistory((prev) => [...prev, { role: 'ai', content: aiResponse }]);
    } catch {
      setChatHistory((prev) => [
        ...prev,
        { role: 'ai', content: 'Unable to reach AI assistant right now. Please try again.' },
      ]);
    } finally {
      setIsTyping(false);
    }
  };

  const handleSuggestResponse = async () => {
    setIsDrafting(true);
    try {
      const draft = await backend.draftAiResponse(ticket);
      setChatMessage(draft);
      addToast('Draft ready', 'success');
    } catch {
      addToast('Failed to draft response', 'error');
    } finally {
      setIsDrafting(false);
    }
  };

  const handleSummarize = async () => {
    setIsSummarizing(true);
    try {
      const result = await backend.summarizeTicket(ticket);
      setSummary(result);
      addToast('Summary generated', 'success');
    } catch {
      addToast('Failed to summarize ticket', 'error');
    } finally {
      setIsSummarizing(false);
    }
  };

  const handleAddInternalNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!internalNote.trim()) return;

    setIsUpdatingStatus(true);
    try {
      const activity: Activity = {
        id: Math.random().toString(36).slice(2, 11),
        timestamp: new Date().toISOString(),
        type: 'note',
        message: `Internal Note: ${internalNote}`,
        user: userName,
      };
      const updatedTicket = backend.isCloudMode()
        ? await backend.addComment(ticket.id, internalNote, true)
        : await backend.updateTicket({
            ...ticket,
            activities: [...(ticket.activities || []), activity],
          });
      setTicket(updatedTicket);
      if (onUpdate) onUpdate(updatedTicket);
      setInternalNote('');
      addToast('Note added', 'success');
    } catch {
      addToast('Failed to add note', 'error');
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  const {
    id,
    title,
    description,
    status,
    reportedBy,
    assignedTo,
    resolution,
    logs,
    videoUrl,
    priority,
    createdAt,
  } = ticket;

  const handleRunTicketToFix = async (mode: 'auto_fix' | 'guide_user' | 'escalate_human') => {
    const client = getActiveApiClient();
    if (!client) return;
    setIsRunningTicketToFix(true);
    try {
      const res = await client.runTicketToFix(ticket.id, { preferredMode: mode });
      setTicket(res.ticket);
      onUpdate?.(res.ticket);
      addToast(res.summary, res.resolved ? 'success' : 'info');
    } catch (err) {
      addToast(`Ticket-to-Fix failed: ${(err as Error).message}`, 'error');
    } finally {
      setIsRunningTicketToFix(false);
    }
  };

  const handleCompleteGuidedFix = async () => {
    const client = getActiveApiClient();
    if (!client) return;
    setIsCompletingGuide(true);
    try {
      const res = await client.completeGuidedTicketFix(ticket.id, {
        completedStepIds: checkedGuideStepIds,
      });
      setTicket(res.ticket);
      onUpdate?.(res.ticket);
      addToast('Ticket resolved via FixDesk AI Guided Walkthrough (ai_guided)', 'success');
    } catch (err) {
      addToast(`Could not complete guided fix: ${(err as Error).message}`, 'error');
    } finally {
      setIsCompletingGuide(false);
    }
  };

  const isOpen =
    status !== TicketStatus.RESOLVED &&
    status !== TicketStatus.AI_RESOLVED &&
    status !== TicketStatus.SELF_HEALED;

  return (
    <div className="max-w-6xl mx-auto space-y-5">
      {/* Top Breadcrumb Bar */}
      <div className="flex items-center justify-between gap-4 pb-3 border-b border-[#E6E5E0] dark:border-[#26262B]">
        <button
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#52525B] dark:text-[#A1A1AA] hover:text-[#111113] dark:hover:text-white transition-colors"
        >
          <ArrowUturnLeftIcon className="w-3.5 h-3.5" />
          Back to tickets
        </button>
        <div className="flex items-center gap-2.5 text-xs">
          {liveViewers.length > 0 && (
            <span className="px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800 font-mono text-[10px]">
              Viewing now: {liveViewers.map((v) => v.userName).join(', ')}
            </span>
          )}
          <span className="font-mono text-[#71717A]">{id}</span>
          <span className="text-[#D4D4CE] dark:text-[#323238]">/</span>
          <span className="inline-flex items-center gap-1.5 font-medium text-[#111113] dark:text-[#F4F4F5]">
            <span className={`w-1.5 h-1.5 rounded-full ${STATUS_DOT[status] || 'bg-[#A1A1AA]'}`} />
            {status}
          </span>
          {ticket.resolvedBy && (
            <span className="px-2 py-0.5 rounded font-mono text-[10px] border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[#111113] dark:text-[#F4F4F5]">
              {ticket.resolvedBy === 'ai_autonomous'
                ? 'RESOLVED BY: AI AUTONOMOUS'
                : ticket.resolvedBy === 'ai_guided'
                ? 'RESOLVED BY: AI GUIDED'
                : 'RESOLVED BY: HUMAN ENGINEER'}
            </span>
          )}
        </div>
      </div>

      {/* Two-Column Inspector Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Main Content Column */}
        <div className="lg:col-span-8 space-y-5">
          <Card className="p-6 space-y-5">
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-[#111113] dark:text-[#F4F4F5]">
                {title}
              </h1>
              <div className="mt-3 text-sm text-[#3F3F46] dark:text-[#D4D4D8] leading-relaxed prose prose-sm dark:prose-invert max-w-none">
                <ReactMarkdown>{description}</ReactMarkdown>
              </div>
            </div>

            {summary && (
              <div className="p-4 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B]">
                <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-[#71717A] mb-1.5">
                  <SparklesIcon className="w-3.5 h-3.5" />
                  AI Summary
                </div>
                <p className="text-xs text-[#3F3F46] dark:text-[#D4D4D8] leading-relaxed">
                  {summary}
                </p>
              </div>
            )}

            {/* Closed-Loop Ticket-to-Fix Controls & Interactive AI Guide */}
            {isOpen && getActiveApiClient() && (
              <div className="p-4 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                    Closed-Loop Ticket-to-Fix Engine
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isRunningTicketToFix}
                      onClick={() => void handleRunTicketToFix('auto_fix')}
                      className="px-2.5 py-1 rounded bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-[11px] font-medium hover:opacity-90 disabled:opacity-40"
                    >
                      {isRunningTicketToFix ? 'Running...' : 'Fix with AI'}
                    </button>
                    <button
                      type="button"
                      disabled={isRunningTicketToFix}
                      onClick={() => void handleRunTicketToFix('guide_user')}
                      className="px-2.5 py-1 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-[11px] font-medium text-[#111113] dark:text-[#F4F4F5] hover:bg-[#F4F3EF] dark:hover:bg-[#1D1D21] disabled:opacity-40"
                    >
                      Guide Step-by-Step
                    </button>
                    <button
                      type="button"
                      disabled={isRunningTicketToFix}
                      onClick={() => void handleRunTicketToFix('escalate_human')}
                      className="px-2.5 py-1 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-[11px] font-medium text-[#52525B] dark:text-[#A1A1AA] hover:text-[#111113] dark:hover:text-white disabled:opacity-40"
                    >
                      Escalate to Human IT
                    </button>
                  </div>
                </div>

                {ticket.verificationProof?.guideSteps && ticket.verificationProof.guideSteps.length > 0 && (
                  <div className="space-y-2 pt-2 border-t border-[#E6E5E0] dark:border-[#26262B]">
                    <div className="text-[11px] font-medium text-[#111113] dark:text-[#F4F4F5]">
                      Interactive AI Fix Guide ({ticket.verificationProof.guideSteps.length} steps)
                    </div>
                    <div className="space-y-1.5">
                      {ticket.verificationProof.guideSteps.map((step) => {
                        const checked = Boolean(step.completed) || checkedGuideStepIds.includes(step.id);
                        return (
                          <label
                            key={step.id}
                            className="flex items-start gap-2.5 p-2 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setCheckedGuideStepIds((prev) =>
                                  prev.includes(step.id) ? prev.filter((x) => x !== step.id) : [...prev, step.id]
                                )
                              }
                              className="mt-0.5"
                            />
                            <div className="text-xs space-y-0.5">
                              <div className="font-medium text-[#111113] dark:text-[#F4F4F5]">
                                {step.stepNumber}. {step.title}
                              </div>
                              <div className="text-[#52525B] dark:text-[#A1A1AA]">{step.instruction}</div>
                              <div className="text-[10px] font-mono text-[#71717A]">Check: {step.checkpoint}</div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                    <button
                      type="button"
                      disabled={isCompletingGuide}
                      onClick={() => void handleCompleteGuidedFix()}
                      className="px-3 py-1.5 rounded bg-emerald-700 text-white text-xs font-medium hover:opacity-90 disabled:opacity-40"
                    >
                      {isCompletingGuide ? 'Resolving...' : 'Confirm Issue Fixed (AI Guided)'}
                    </button>
                  </div>
                )}
              </div>
            )}

            {ticket.verificationProof && (
              <div className="p-4 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] space-y-1.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                    Verified Before / After Proof ({ticket.verificationProof.verifiedBy})
                  </span>
                  {ticket.verificationProof.playbookId && (
                    <span className="text-[10px] font-mono text-[#52525B] dark:text-[#A1A1AA]">
                      Playbook: {ticket.verificationProof.playbookId}
                    </span>
                  )}
                </div>
                <div className="text-[#52525B] dark:text-[#A1A1AA]">
                  <strong className="text-[#111113] dark:text-white">Before:</strong> {ticket.verificationProof.beforeState}
                </div>
                <div className="text-[#52525B] dark:text-[#A1A1AA]">
                  <strong className="text-[#111113] dark:text-white">After:</strong> {ticket.verificationProof.afterState}
                </div>
                {ticket.verificationProof.compiledRecipeName && (
                  <div className="text-[11px] font-mono text-emerald-700 dark:text-emerald-400">
                    Learned Org Recipe: {ticket.verificationProof.compiledRecipeName}
                  </div>
                )}
              </div>
            )}

            {videoUrl && (videoUrl.startsWith('blob:') || videoUrl.startsWith('data:video/')) && (
              <div className="pt-2">
                <div className="text-[11px] font-mono uppercase tracking-wider text-[#71717A] mb-2">
                  Screen Recording
                </div>
                <video
                  controls
                  src={videoUrl}
                  className="w-full aspect-video bg-black rounded-md border border-[#E6E5E0] dark:border-[#26262B]"
                />
              </div>
            )}

            {resolution && (
              <div className="p-4 rounded-md border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/60 dark:bg-emerald-950/20">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="text-[10px] font-mono uppercase tracking-wider text-emerald-800 dark:text-emerald-400">
                    Resolution
                  </span>
                  {role === 'admin' && (
                    <button
                      onClick={handleConvertToKB}
                      disabled={isUpdatingStatus}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[#111113] dark:text-white hover:underline"
                    >
                      <BookmarkIcon className="w-3 h-3" />
                      Save to KB
                    </button>
                  )}
                </div>
                <div className="text-xs text-emerald-950 dark:text-emerald-200 prose prose-sm dark:prose-invert max-w-none">
                  <ReactMarkdown>{resolution}</ReactMarkdown>
                </div>
                {(status === TicketStatus.AI_RESOLVED || status === TicketStatus.SELF_HEALED) && (
                  <div className="mt-3 pt-3 border-t border-emerald-200/80 dark:border-emerald-900/60 flex flex-wrap items-center justify-between gap-2">
                    {ticket.aiVerificationStatus === 'verified' ? (
                      <span className="text-[11px] font-mono text-emerald-800 dark:text-emerald-300">
                        VERIFIED SOLVED BY USER
                      </span>
                    ) : (
                      <>
                        <span className="text-xs font-medium text-emerald-950 dark:text-emerald-200">
                          Did FixDesk AI actually solve this issue?
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={isVerifyingAi}
                            onClick={() => void handleVerifyAiResolution(true)}
                            className="px-2.5 py-1 rounded bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-[11px] font-medium hover:opacity-90 disabled:opacity-40"
                          >
                            Yes, Confirmed Solved
                          </button>
                          <button
                            type="button"
                            disabled={isVerifyingAi}
                            onClick={() => void handleVerifyAiResolution(false)}
                            className="px-2.5 py-1 rounded border border-red-300 dark:border-red-900 bg-white dark:bg-[#131316] text-red-700 dark:text-red-400 text-[11px] font-medium hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-40"
                          >
                            Still Broken — Escalate to Human IT
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}

            {role === 'admin' && ticket.mitigationCommand && isOpen && (
              <div className="p-4 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] space-y-3">
                <div>
                  <div className="text-xs font-semibold text-[#111113] dark:text-[#F4F4F5]">
                    Proposed Remediation Command
                  </div>
                  <p className="text-xs text-[#71717A] mt-0.5">
                    Review and approve this allowlisted command before execution.
                  </p>
                </div>
                <div className="bg-[#0E0E11] text-[#E4E4E7] rounded px-3 py-2 font-mono text-xs border border-[#26262B]">
                  <span className="text-[#71717A] mr-2">$</span>
                  {ticket.mitigationCommand}
                </div>
                <button
                  onClick={handleApproveMitigation}
                  disabled={isUpdatingStatus}
                  className="px-3.5 py-2 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium hover:opacity-90 transition-opacity disabled:opacity-50 inline-flex items-center gap-2"
                >
                  {isUpdatingStatus && <SpinnerIcon className="w-3.5 h-3.5" />}
                  Approve &amp; Execute Command
                </button>
              </div>
            )}

            {logs && logs.length > 0 && (
              <div className="pt-2">
                <div className="text-[11px] font-mono uppercase tracking-wider text-[#71717A] mb-2">
                  Diagnostics Output
                </div>
                <div className="bg-[#0E0E11] border border-[#26262B] rounded-md p-3.5 font-mono text-[11px] text-[#D4D4D8] space-y-1.5 overflow-x-auto">
                  {logs.map((log, index) => (
                    <div key={index} className="whitespace-pre-wrap">
                      {log}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </Card>

          {/* Activity Timeline */}
          <Card className="p-0 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E6E5E0] dark:border-[#26262B] flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#111113] dark:text-[#F4F4F5]">Activity</h2>
              <span className="text-[11px] font-mono text-[#71717A] tabular-nums">
                {(ticket.activities || []).length} events
              </span>
            </div>

            {ticket.activities && ticket.activities.length > 0 ? (
              <div className="divide-y divide-[#E6E5E0] dark:divide-[#26262B]">
                {ticket.activities.map((activity) => (
                  <div key={activity.id} className="px-5 py-3 flex items-start justify-between gap-4">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <span
                        className={`mt-1.5 w-1.5 h-1.5 rounded-full shrink-0 ${
                          activity.type === 'resolution'
                            ? 'bg-emerald-600'
                            : activity.type === 'status_change'
                            ? 'bg-[#2563EB]'
                            : 'bg-[#A1A1AA]'
                        }`}
                      />
                      <div className="min-w-0">
                        <div className="text-xs text-[#111113] dark:text-[#E4E4E7] prose prose-xs dark:prose-invert max-w-none">
                          <ReactMarkdown>{activity.message}</ReactMarkdown>
                        </div>
                        <div className="text-[11px] text-[#71717A] mt-0.5">{activity.user}</div>
                      </div>
                    </div>
                    <time
                      dateTime={activity.timestamp}
                      className="text-[11px] font-mono text-[#71717A] whitespace-nowrap shrink-0 tabular-nums"
                    >
                      {new Date(activity.timestamp).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </time>
                  </div>
                ))}
              </div>
            ) : (
              <div className="px-5 py-6 text-xs text-[#71717A]">No activity logged yet.</div>
            )}

            {role === 'admin' && (
              <form
                onSubmit={handleAddInternalNote}
                className="px-5 py-3 border-t border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A] flex gap-2"
              >
                <input
                  type="text"
                  value={internalNote}
                  onChange={(e) => setInternalNote(e.target.value)}
                  placeholder="Add internal note..."
                  className="flex-1 px-3 py-1.5 text-xs bg-white dark:bg-[#131316] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] placeholder-[#71717A] focus:outline-none focus:border-[#111113] dark:focus:border-white"
                />
                <button
                  type="submit"
                  disabled={!internalNote.trim() || isUpdatingStatus}
                  className="px-3 py-1.5 text-xs font-medium text-white dark:text-[#09090B] bg-[#111113] dark:bg-white rounded-md hover:opacity-90 transition-opacity disabled:opacity-40"
                >
                  Add note
                </button>
              </form>
            )}
          </Card>

          {/* Ticket AI Thread (IT Engineers & Admins only — employees chat via Teams/Slack/Skype) */}
          {role === 'admin' && (
          <Card className="p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-[#111113] dark:text-[#F4F4F5]">
                  Ticket Assistant
                </h2>
                <p className="text-xs text-[#71717A]">
                  Ask about root cause, logs, or draft a reply.
                </p>
              </div>
              <button
                onClick={handleSuggestResponse}
                disabled={isDrafting || isTyping}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-[#E6E5E0] dark:border-[#26262B] text-xs font-medium text-[#3F3F46] dark:text-[#D4D4D8] hover:bg-[#FAF9F7] dark:hover:bg-[#1D1D21] transition-colors disabled:opacity-50"
              >
                <SparklesIcon className="w-3.5 h-3.5 text-[#71717A]" />
                {isDrafting ? 'Drafting...' : 'Draft reply'}
              </button>
            </div>

            <div
              ref={chatContainerRef}
              className="rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#0F0F12] p-4 min-h-[140px] max-h-[320px] overflow-y-auto space-y-3"
            >
              {chatHistory.length === 0 ? (
                <div className="py-8 text-center text-xs text-[#71717A]">
                  Ask FixDesk AI to analyze logs, suggest remediation steps, or explain this issue.
                </div>
              ) : (
                chatHistory.map((msg, i) => (
                  <div
                    key={i}
                    className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`max-w-[85%] px-3.5 py-2.5 rounded-md text-xs leading-relaxed ${
                        msg.role === 'user'
                          ? 'bg-[#111113] dark:bg-white text-white dark:text-[#09090B]'
                          : 'bg-white dark:bg-[#18181B] text-[#111113] dark:text-[#E4E4E7] border border-[#E6E5E0] dark:border-[#26262B]'
                      }`}
                    >
                      <div className="prose prose-xs dark:prose-invert max-w-none">
                        <ReactMarkdown>{msg.content}</ReactMarkdown>
                      </div>
                    </div>
                  </div>
                ))
              )}
              {isTyping && (
                <div className="text-xs text-[#71717A] font-mono">Analyzing...</div>
              )}
            </div>

            <form onSubmit={handleSendMessage} className="flex gap-2">
              <textarea
                value={chatMessage}
                onChange={(e) => setChatMessage(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSendMessage();
                  }
                }}
                placeholder="Ask a question about this ticket..."
                rows={chatMessage.length > 60 ? 3 : 1}
                className="flex-1 px-3 py-2 text-xs bg-white dark:bg-[#131316] border border-[#E6E5E0] dark:border-[#26262B] text-[#111113] dark:text-[#F4F4F5] placeholder-[#71717A] rounded-md focus:outline-none focus:border-[#111113] dark:focus:border-white resize-none"
              />
              <button
                type="submit"
                disabled={!chatMessage.trim() || isTyping}
                className="px-3 py-2 bg-[#111113] dark:bg-white text-white dark:text-[#09090B] rounded-md hover:opacity-90 transition-opacity disabled:opacity-40 self-end"
                aria-label="Send message"
              >
                <PaperAirplaneIcon className="w-4 h-4" />
              </button>
            </form>
          </Card>
          )}
        </div>

        {/* Right Inspector Sidebar */}
        <div className="lg:col-span-4 space-y-5">
          {/* Properties */}
          <Card className="p-5 space-y-4">
            <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
              Properties
            </div>

            <div className="space-y-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#71717A]">Status</span>
                {role === 'admin' ? (
                  <select
                    value={status}
                    disabled={isUpdatingStatus}
                    onChange={(e) => handleStatusChange(e.target.value as TicketStatus)}
                    className="px-2 py-1 text-xs rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[#111113] dark:text-[#F4F4F5] outline-none"
                  >
                    {Object.values(TicketStatus).map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="font-medium text-[#111113] dark:text-[#F4F4F5]">{status}</span>
                )}
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-[#71717A]">Priority</span>
                <span className="font-mono text-[#111113] dark:text-[#F4F4F5]">{priority}</span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-[#71717A]">Reporter</span>
                <span className="font-medium text-[#111113] dark:text-[#F4F4F5]">{reportedBy}</span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-[#71717A]">Assignee</span>
                <div className="flex items-center gap-2">
                  <span className="font-medium text-[#111113] dark:text-[#F4F4F5]">
                    {assignedTo || 'Unassigned'}
                  </span>
                  {role === 'admin' && !assignedTo && (
                    <button
                      onClick={handleAssignToMe}
                      disabled={isUpdatingStatus}
                      className="text-[11px] text-[#2563EB] hover:underline"
                    >
                      Claim
                    </button>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-[#71717A]">Created</span>
                <span className="font-mono text-[11px] text-[#52525B] dark:text-[#A1A1AA] tabular-nums">
                  {new Date(createdAt).toLocaleDateString('en-US', {
                    month: 'short',
                    day: 'numeric',
                    year: 'numeric',
                  })}
                </span>
              </div>
            </div>
          </Card>

          {/* Actions */}
          <Card className="p-5 space-y-2.5">
            <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A] mb-1">
              Actions
            </div>

            {role === 'admin' && isOpen && backend.isCloudMode() && (
              <button
                onClick={handleAutoResolve}
                disabled={isAutoResolving}
                className="w-full py-2 px-3 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium hover:opacity-90 transition-opacity disabled:opacity-50 inline-flex items-center justify-center gap-2"
              >
                {isAutoResolving ? (
                  <SpinnerIcon className="w-3.5 h-3.5" />
                ) : (
                  <SparklesIcon className="w-3.5 h-3.5" />
                )}
                {isAutoResolving ? 'Running AI Triage...' : 'Run AI Auto-Resolve'}
              </button>
            )}

            {role === 'admin' && (
              <button
                onClick={handleSummarize}
                disabled={isSummarizing}
                className="w-full py-2 px-3 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#18181B] text-xs font-medium text-[#111113] dark:text-[#F4F4F5] hover:bg-[#FAF9F7] dark:hover:bg-[#1F1F24] transition-colors inline-flex items-center justify-center gap-1.5"
              >
                <ListBulletIcon className="w-3.5 h-3.5 text-[#71717A]" />
                {isSummarizing ? 'Summarizing...' : 'Generate AI Summary'}
              </button>
            )}

            {isOpen && (
              <button
                onClick={handleRequestAssistance}
                disabled={isRequesting}
                className="w-full py-2 px-3 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#18181B] text-xs font-medium text-[#111113] dark:text-[#F4F4F5] hover:bg-[#FAF9F7] dark:hover:bg-[#1F1F24] transition-colors inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                {isRequesting && <SpinnerIcon className="w-3.5 h-3.5" />}
                {isRequesting ? 'Connecting session...' : 'Start Remote Session'}
              </button>
            )}

            {role === 'admin' && backend.isCloudMode() && (
              <button
                type="button"
                onClick={() => void handleSyncToChannels()}
                disabled={isSyncingChannels}
                className="w-full py-2 px-3 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#18181B] text-xs font-medium text-[#111113] dark:text-[#F4F4F5] hover:bg-[#FAF9F7] dark:hover:bg-[#1F1F24] transition-colors disabled:opacity-50"
              >
                {isSyncingChannels ? 'Syncing...' : 'Push to Slack / Teams / ClickUp'}
              </button>
            )}
          </Card>

          {/* Identity Quick Actions (Entra ID / Okta / Google / Simulation) */}
          {role === 'admin' && backend.isCloudMode() && (
            <Card className="p-5 space-y-3">
              <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                Identity Actions (IdP)
              </div>
              <input
                type="email"
                value={identityTargetEmail}
                onChange={(e) => setIdentityTargetEmail(e.target.value)}
                placeholder="employee@company.com"
                className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
              />
              <div className="grid grid-cols-2 gap-1.5">
                {[
                  ['unlock_account', 'Unlock Account'],
                  ['revoke_sessions', 'Revoke Sessions'],
                  ['trigger_password_reset', 'Password Reset'],
                  ['reset_mfa', 'Reset MFA'],
                  ['lookup_user_licenses', 'Check Licenses'],
                ].map(([act, label]) => (
                  <button
                    key={act}
                    type="button"
                    disabled={isRunningIdentity || !identityTargetEmail.trim()}
                    onClick={() => void handleRunIdentityAction(act as any)}
                    className="px-2 py-1.5 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] hover:border-[#111113] dark:hover:border-white text-[11px] text-[#3F3F46] dark:text-[#D4D4D8] disabled:opacity-40 transition-colors"
                  >
                    {label}
                  </button>
                ))}
              </div>
            </Card>
          )}

          {/* Matched Knowledge Base */}
          {isOpen && (
            <Card className="p-5 space-y-3">
              <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                Related Knowledge Base
              </div>
              {isLoadingSolutions ? (
                <div className="text-xs text-[#71717A]">Searching KB...</div>
              ) : recommendedSolutions.length > 0 ? (
                <div className="space-y-2.5">
                  {recommendedSolutions.slice(0, 3).map((solution) => (
                    <div
                      key={solution.id}
                      className="p-3 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B]"
                    >
                      <div className="text-xs font-medium text-[#111113] dark:text-[#F4F4F5]">
                        {solution.problemDescription}
                      </div>
                      <p className="text-[11px] text-[#52525B] dark:text-[#A1A1AA] mt-1 line-clamp-3">
                        {solution.solutionDescription}
                      </p>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-[#71717A]">No matching solutions found yet.</p>
              )}
            </Card>
          )}
        </div>
      </div>

      {/* Resolve Ticket Modal */}
      {isResolutionModalOpen && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-[#131316] border border-[#E6E5E0] dark:border-[#26262B] rounded-lg p-6 max-w-md w-full space-y-4">
            <div>
              <h3 className="text-base font-semibold text-[#111113] dark:text-[#F4F4F5]">
                Mark Ticket as Resolved
              </h3>
              <p className="text-xs text-[#71717A] mt-1">
                Document the fix so FixDesk AI can reuse it on future tickets.
              </p>
            </div>
            <textarea
              value={resolutionText}
              onChange={(e) => setResolutionText(e.target.value)}
              className="w-full h-28 p-3 text-xs border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[#111113] dark:text-[#F4F4F5] rounded-md focus:outline-none focus:border-[#111113] dark:focus:border-white"
              placeholder="Describe the root cause and steps taken..."
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setIsResolutionModalOpen(false)}
                className="px-3 py-1.5 text-xs font-medium text-[#52525B] dark:text-[#A1A1AA] hover:text-[#111113] dark:hover:text-white rounded-md"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveResolution}
                disabled={!resolutionText.trim() || isUpdatingStatus}
                className="px-3.5 py-1.5 text-xs font-medium text-white dark:text-[#09090B] bg-[#111113] dark:bg-white rounded-md hover:opacity-90 transition-opacity disabled:opacity-40"
              >
                {isUpdatingStatus ? 'Saving...' : 'Confirm Resolution'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

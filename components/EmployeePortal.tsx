import React, { useState, useMemo, useEffect } from 'react';
import { Ticket, TicketStatus } from '../types';
import { Card } from './common/Card';
import { backend, getActiveApiClient } from '../services/backend';
import { useToast } from '../services/ToastContext';

interface EmployeePortalProps {
  userName: string;
  organizationName?: string;
  tickets: Ticket[];
  onSelectTicket: (ticket: Ticket) => void;
  onReportIssue: () => void;
  onStartScreenShare: () => void;
  onOpenKnowledgeBase: () => void;
  onRefreshTickets?: () => void;
}

const QUICK_CATEGORIES = ['VPN / Network', 'Email / Outlook', 'Account / MFA', 'Software', 'Hardware', 'Other'];

export const EmployeePortal: React.FC<EmployeePortalProps> = ({
  userName,
  organizationName,
  tickets,
  onSelectTicket,
  onReportIssue,
  onStartScreenShare,
  onOpenKnowledgeBase,
  onRefreshTickets,
}) => {
  const { addToast } = useToast();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('VPN / Network');
  const [priority, setPriority] = useState<'Low' | 'Medium' | 'High'>('Medium');
  const [preferredMode, setPreferredMode] = useState<'auto' | 'auto_fix' | 'guide_user' | 'escalate_human'>('auto');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [orgChannels, setOrgChannels] = useState<{
    botDisplayName: string;
    botHandle: string;
    slack: boolean;
    teams: boolean;
    skype: boolean;
    clickup: boolean;
  }>({
    botDisplayName: 'FixDesk AI',
    botHandle: '@fixdesk',
    slack: true,
    teams: true,
    skype: true,
    clickup: false,
  });

  useEffect(() => {
    const client = getActiveApiClient();
    if (!client) return;
    client
      .getOrgChannels()
      .then((ch) => setOrgChannels(ch))
      .catch(() => {});
  }, []);

  const myTickets = useMemo(() => {
    const client = getActiveApiClient();
    return client ? tickets : tickets.filter((t) => t.reportedBy === userName);
  }, [tickets, userName]);

  const activeChannelNames = useMemo(() => {
    const list: string[] = [];
    if (orgChannels.teams) list.push('Microsoft Teams');
    if (orgChannels.slack) list.push('Slack');
    if (orgChannels.skype) list.push('Skype');
    if (orgChannels.clickup) list.push('ClickUp');
    return list;
  }, [orgChannels]);

  const handleSubmitTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !description.trim() || isSubmitting) return;
    setIsSubmitting(true);
    try {
      const client = getActiveApiClient();
      if (client) {
        const res = await client.reportAndFixTicket({
          title: title.trim(),
          description: description.trim(),
          category,
          priority,
          preferredMode,
        });
        setTitle('');
        setDescription('');
        setPriority('Medium');
        setPreferredMode('auto');
        addToast(
          res.resolved
            ? `Ticket ${res.ticketId} resolved autonomously by FixDesk AI (${res.resolvedBy})`
            : res.modeChosen === 'guide_user'
            ? `Ticket ${res.ticketId}: ${res.guideSteps.length}-step AI guide ready`
            : `Ticket ${res.ticketId} escalated to ${res.assignedTechnician || 'IT Engineer'}`,
          res.resolved ? 'success' : 'info'
        );
        onRefreshTickets?.();
        onSelectTicket(res.ticket);
      } else {
        const created = await backend.createTicket({
          id: `TICK-${Math.random().toString(36).slice(2, 10).toUpperCase()}`,
          title: title.trim(),
          description: description.trim(),
          category,
          priority,
          status: TicketStatus.NEW,
          reportedBy: userName,
          createdAt: new Date().toISOString(),
        });
        setTitle('');
        setDescription('');
        setPriority('Medium');
        addToast(`Ticket ${created.id} logged`, 'success');
        onRefreshTickets?.();
        onSelectTicket(created);
      }
    } catch (err) {
      addToast(`Could not submit ticket: ${(err as Error).message}`, 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6 pb-10">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-4 border-b border-[#E6E5E0] dark:border-[#26262B]">
        <div>
          <span className="text-[11px] font-mono uppercase tracking-wider text-[#71717A]">
            {organizationName || 'IT Support Portal'}
          </span>
          <h1 className="text-xl font-semibold tracking-tight text-[#111113] dark:text-[#F4F4F5] mt-0.5">
            Log an IT Ticket
          </h1>
          <p className="text-xs text-[#71717A] dark:text-[#A1A1AA] mt-1">
            Submit an issue below and track its status. FixDesk AI resolves common issues automatically or routes straight to an IT engineer.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onReportIssue}
            className="px-3 py-1.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-xs font-medium text-[#111113] dark:text-[#F4F4F5] hover:bg-[#FAF9F7] dark:hover:bg-[#1D1D21]"
          >
            Record screen
          </button>
          <button
            type="button"
            onClick={onStartScreenShare}
            className="px-3 py-1.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-xs font-medium text-[#111113] dark:text-[#F4F4F5] hover:bg-[#FAF9F7] dark:hover:bg-[#1D1D21]"
          >
            Share screen
          </button>
        </div>
      </div>

      {/* Simple Ticket Submission Form */}
      <Card className="p-6">
        <form onSubmit={handleSubmitTicket} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-[11px] font-medium text-[#52525B] dark:text-[#A1A1AA] mb-1">
                Issue Summary
              </label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Corporate VPN keeps disconnecting every 10 minutes"
                className="w-full px-3 py-2 text-xs rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[#111113] dark:text-[#F4F4F5] placeholder-[#71717A] outline-none focus:border-[#111113] dark:focus:border-white"
              />
            </div>

            <div>
              <label className="block text-[11px] font-medium text-[#52525B] dark:text-[#A1A1AA] mb-1">
                Category
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full px-3 py-2 text-xs rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[#111113] dark:text-[#F4F4F5] outline-none"
              >
                {QUICK_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-[#52525B] dark:text-[#A1A1AA] mb-1">
              Details
            </label>
            <textarea
              required
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe what happened, any error message, and when it started..."
              className="w-full px-3 py-2 text-xs rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[#111113] dark:text-[#F4F4F5] placeholder-[#71717A] outline-none focus:border-[#111113] dark:focus:border-white resize-none"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-[#71717A]">Urgency:</span>
                {(['Low', 'Medium', 'High'] as const).map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setPriority(p)}
                    className={`px-2 py-1 rounded text-[11px] font-mono border transition-colors ${
                      priority === p
                        ? 'bg-[#111113] dark:bg-white text-white dark:text-[#09090B] border-[#111113] dark:border-white'
                        : 'bg-white dark:bg-[#18181B] text-[#52525B] dark:text-[#A1A1AA] border-[#E6E5E0] dark:border-[#26262B]'
                    }`}
                  >
                    {p}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-[#71717A]">Resolution Mode:</span>
                {([
                  { id: 'auto', label: 'Smart Auto' },
                  { id: 'auto_fix', label: 'Fix with AI' },
                  { id: 'guide_user', label: 'Guide Me' },
                  { id: 'escalate_human', label: 'Human IT' },
                ] as const).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setPreferredMode(m.id)}
                    className={`px-2 py-1 rounded text-[11px] font-mono border transition-colors ${
                      preferredMode === m.id
                        ? 'bg-[#111113] dark:bg-white text-white dark:text-[#09090B] border-[#111113] dark:border-white'
                        : 'bg-white dark:bg-[#18181B] text-[#52525B] dark:text-[#A1A1AA] border-[#E6E5E0] dark:border-[#26262B]'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            <button
              type="submit"
              disabled={!title.trim() || !description.trim() || isSubmitting}
              className="px-4 py-2 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium hover:opacity-90 disabled:opacity-40"
            >
              {isSubmitting ? 'Running FixDesk AI...' : 'Submit & Resolve'}
            </button>
          </div>
        </form>
      </Card>

      {/* Quiet Note: Chat happens in Teams / Slack / Skype */}
      {activeChannelNames.length > 0 && (
        <div className="rounded-lg border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <p className="text-xs text-[#52525B] dark:text-[#A1A1AA]">
            Prefer to chat? Just message{' '}
            <strong className="text-[#111113] dark:text-white">{orgChannels.botDisplayName}</strong>{' '}
            directly in {activeChannelNames.join(', ')}—your IT team already added it to your workspace.
          </p>
          <button
            type="button"
            onClick={onOpenKnowledgeBase}
            className="text-xs font-medium text-[#111113] dark:text-white hover:underline shrink-0 self-start sm:self-auto"
          >
            Browse guides &rarr;
          </button>
        </div>
      )}

      {/* My Tickets */}
      <Card className="p-0 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E6E5E0] dark:border-[#26262B] flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#111113] dark:text-[#F4F4F5]">My Tickets</h2>
          <span className="text-[11px] font-mono text-[#71717A] tabular-nums">
            {myTickets.length} total
          </span>
        </div>

        {myTickets.length > 0 ? (
          <div className="divide-y divide-[#E6E5E0] dark:divide-[#26262B]">
            {myTickets.slice(0, 10).map((t) => (
              <div
                key={t.id}
                onClick={() => onSelectTicket(t)}
                className="px-5 py-3.5 cursor-pointer hover:bg-[#FAF9F7] dark:hover:bg-[#18181C] flex items-center justify-between gap-4 transition-colors"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] text-[#71717A]">{t.id}</span>
                    <span className="text-xs font-medium text-[#111113] dark:text-[#F4F4F5] truncate">
                      {t.title}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#71717A] truncate mt-0.5">{t.description}</p>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <span className="text-[11px] font-mono text-[#52525B] dark:text-[#A1A1AA]">
                    {t.status}
                  </span>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="px-5 py-10 text-center text-xs text-[#71717A]">
            You have no logged tickets yet. Submit one above whenever you need IT help.
          </div>
        )}
      </Card>
    </div>
  );
};

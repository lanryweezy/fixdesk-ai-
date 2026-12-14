import React, { useState, useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import { Ticket, TicketStatus } from '../types';
import { Card } from './common/Card';
import { backend, getActiveApiClient } from '../services/backend';
import { useToast } from '../services/ToastContext';
import { SpinnerIcon } from './icons/Icons';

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

const QUICK_TOPICS = [
  {
    label: 'VPN / Wi-Fi',
    prompt: 'My corporate VPN disconnects or Wi-Fi has no internet',
  },
  {
    label: 'Outlook / Email',
    prompt: 'Outlook desktop is stuck updating inbox and not syncing emails',
  },
  {
    label: 'MFA / Login',
    prompt: 'Microsoft 365 MFA authenticator keeps looping when I sign in',
  },
  {
    label: 'Slow Laptop',
    prompt: 'My laptop is very slow and freezing with loud fans',
  },
  {
    label: 'Mic / Camera',
    prompt: 'My microphone or camera is not working in Microsoft Teams or Zoom',
  },
  {
    label: 'USB-C Monitor',
    prompt: 'External monitor is black and not detected via USB-C dock',
  },
];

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
  const [question, setQuestion] = useState('');
  const [aiReply, setAiReply] = useState<string | null>(null);
  const [isAsking, setIsAsking] = useState(false);

  const myTickets = useMemo(() => {
    const client = getActiveApiClient();
    const list = client ? tickets : tickets.filter((t) => t.reportedBy === userName);
    return list.slice(0, 6);
  }, [tickets, userName]);

  const askFixDesk = async (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    setQuestion(clean);
    setIsAsking(true);
    setAiReply(null);
    try {
      const reply = await backend.aiChat(clean, []);
      setAiReply(reply);
    } catch (err) {
      addToast(`AI assistant error: ${(err as Error).message}`, 'error');
    } finally {
      setIsAsking(false);
    }
  };

  const handleQuickEscalateFromChat = async () => {
    if (!question.trim()) return;
    try {
      const created = await backend.createTicket({
        id: `TICK-${Math.random().toString(36).slice(2, 10).toUpperCase()}`,
        title: question.slice(0, 80),
        description: `${question}\n\nUser requested human IT escalation after reviewing initial AI guidance.`,
        status: TicketStatus.NEEDS_ATTENTION,
        priority: 'Medium',
        reportedBy: userName,
        createdAt: new Date().toISOString(),
      });
      addToast('Request sent to your IT support team', 'success');
      onRefreshTickets?.();
      onSelectTicket(created);
    } catch (err) {
      addToast((err as Error).message, 'error');
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6 pb-10">
      {/* Calm Self-Service Hero */}
      <Card className="p-6 sm:p-8 space-y-5">
        <div>
          <span className="text-[11px] font-mono uppercase tracking-wider text-[#71717A]">
            {organizationName || 'IT Self-Service Portal'}
          </span>
          <h1 className="text-2xl font-semibold tracking-tight text-[#111113] dark:text-[#F4F4F5] mt-1">
            Hi {userName.split(' ')[0]}, what can we fix for you?
          </h1>
          <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] mt-1">
            Ask FixDesk AI for an instant fix, or submit a request to reach a human IT engineer.
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void askFixDesk(question);
          }}
          className="flex flex-col sm:flex-row gap-2"
        >
          <input
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Describe your issue (e.g. VPN keeps dropping, Outlook not syncing, printer offline)..."
            className="flex-1 px-3.5 py-2.5 text-xs rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[#111113] dark:text-[#F4F4F5] placeholder-[#71717A] outline-none focus:border-[#111113] dark:focus:border-white"
          />
          <button
            type="submit"
            disabled={!question.trim() || isAsking}
            className="px-4 py-2.5 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium hover:opacity-90 disabled:opacity-40 inline-flex items-center justify-center gap-2 shrink-0"
          >
            {isAsking && <SpinnerIcon className="w-3.5 h-3.5" />}
            {isAsking ? 'Checking fix...' : 'Get instant fix'}
          </button>
        </form>

        {/* Quick Topic Buttons */}
        <div className="flex flex-wrap gap-1.5">
          {QUICK_TOPICS.map((topic) => (
            <button
              key={topic.label}
              type="button"
              onClick={() => void askFixDesk(topic.prompt)}
              className="px-2.5 py-1 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[11px] text-[#3F3F46] dark:text-[#D4D4D8] hover:border-[#111113] dark:hover:border-white transition-colors"
            >
              {topic.label}
            </button>
          ))}
        </div>

        {/* Instant AI Resolution Box */}
        {aiReply && (
          <div className="p-4 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A] space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-mono uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                FixDesk AI Guidance
              </span>
              <button
                type="button"
                onClick={() => setAiReply(null)}
                className="text-[11px] text-[#71717A] hover:text-[#111113] dark:hover:text-white"
              >
                Dismiss
              </button>
            </div>
            <div className="prose prose-xs dark:prose-invert max-w-none text-[#111113] dark:text-[#E4E4E7]">
              <ReactMarkdown>{aiReply}</ReactMarkdown>
            </div>
            <div className="pt-2 border-t border-[#E6E5E0] dark:border-[#26262B] flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-[#71717A]">Still stuck after trying this?</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setAiReply(null);
                    setQuestion('');
                    addToast('Glad that resolved it!', 'success');
                  }}
                  className="px-3 py-1 rounded bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-[11px] font-medium"
                >
                  This solved it
                </button>
                <button
                  type="button"
                  onClick={() => void handleQuickEscalateFromChat()}
                  className="px-3 py-1 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-[11px] font-medium text-[#111113] dark:text-[#F4F4F5]"
                >
                  Open ticket for human IT
                </button>
              </div>
            </div>
          </div>
        )}
      </Card>

      {/* Direct Action Shortcuts */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <button
          type="button"
          onClick={onReportIssue}
          className="p-4 text-left rounded-lg border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] hover:border-[#111113] dark:hover:border-white transition-colors"
        >
          <div className="text-xs font-semibold text-[#111113] dark:text-[#F4F4F5]">
            Submit Ticket &amp; Record Screen
          </div>
          <p className="text-[11px] text-[#71717A] mt-1">
            Attach files or record your screen so IT sees the exact error.
          </p>
        </button>

        <button
          type="button"
          onClick={onStartScreenShare}
          className="p-4 text-left rounded-lg border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] hover:border-[#111113] dark:hover:border-white transition-colors"
        >
          <div className="text-xs font-semibold text-[#111113] dark:text-[#F4F4F5]">
            Start Live Screen Share
          </div>
          <p className="text-[11px] text-[#71717A] mt-1">
            Consent-gated remote session with Ctrl+Shift+Esc kill switch.
          </p>
        </button>

        <button
          type="button"
          onClick={onOpenKnowledgeBase}
          className="p-4 text-left rounded-lg border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] hover:border-[#111113] dark:hover:border-white transition-colors"
        >
          <div className="text-xs font-semibold text-[#111113] dark:text-[#F4F4F5]">
            Browse How-To Guides
          </div>
          <p className="text-[11px] text-[#71717A] mt-1">
            Search verified step-by-step solutions from your IT team.
          </p>
        </button>
      </div>

      {/* Connected Work Channels (Slack / Teams / Skype / ClickUp) */}
      <div className="rounded-lg border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
            Get Help Where You Already Work
          </div>
          <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] mt-0.5">
            Message the FixDesk bot directly in Slack, Microsoft Teams, Skype, or ClickUp—updates sync automatically with your requests below.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {['Slack', 'Microsoft Teams', 'Skype', 'ClickUp'].map((ch) => (
            <span
              key={ch}
              className="px-2 py-0.5 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[11px] font-mono text-[#3F3F46] dark:text-[#D4D4D8]"
            >
              {ch}
            </span>
          ))}
        </div>
      </div>

      {/* My Recent Requests */}
      <Card className="p-0 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E6E5E0] dark:border-[#26262B] flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#111113] dark:text-[#F4F4F5]">
            My Recent Requests
          </h2>
          <span className="text-[11px] font-mono text-[#71717A] tabular-nums">
            {myTickets.length} shown
          </span>
        </div>

        {myTickets.length > 0 ? (
          <div className="divide-y divide-[#E6E5E0] dark:divide-[#26262B]">
            {myTickets.map((t) => (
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
            No open IT requests yet. Ask FixDesk AI above or submit a new ticket anytime.
          </div>
        )}
      </Card>
    </div>
  );
};

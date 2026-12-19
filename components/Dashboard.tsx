import React, { useMemo, useState, useEffect } from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  LineChart,
  Line,
} from 'recharts';
import ReactMarkdown from 'react-markdown';
import { Card } from './common/Card';
import { mockAnalyticsData } from '../constants';
import { Ticket, TicketStatus, SupportBundleAnalysis } from '../types';
import { ITTerminal } from './ITTerminal';
import {
  DocumentTextIcon,
  XMarkIcon,
  SpinnerIcon,
} from './icons/Icons';
import { useToast } from '../services/ToastContext';
import { backend, getActiveApiClient } from '../services/backend';
import type { AiResolutionMetrics } from '../services/apiClient';

const PIE_COLORS: Record<string, string> = {
  'FixDesk AI': '#18181B',
  'IT Support Team': '#A1A1AA',
};

interface DashboardProps {
  tickets: Ticket[];
  role?: 'staff' | 'admin';
  platform?: string;
  onFilterTickets?: (category: string) => void;
}

export const Dashboard: React.FC<DashboardProps> = ({
  tickets,
  role = 'admin',
  platform = 'win32',
  onFilterTickets,
}) => {
  const { addToast } = useToast();
  const analytics = mockAnalyticsData;
  const [systemHealth, setSystemHealth] = useState<{
    status: string;
    summary: string;
    risks: string[];
  } | null>(null);
  const [isLoadingHealth, setIsLoadingHealth] = useState(false);
  const [dateRange, setDateRange] = useState<'24h' | '7d' | '30d'>('7d');
  const [liveMetrics, setLiveMetrics] = useState({ cpuUsage: 0, memUsage: 0, diskUsage: 0 });
  const [bundleAnalysis, setBundleAnalysis] = useState<SupportBundleAnalysis | null>(null);
  const [isAnalyzingBundle, setIsAnalyzingBundle] = useState(false);
  const [aiMetrics, setAiMetrics] = useState<AiResolutionMetrics | null>(null);
  const [roiMetrics, setRoiMetrics] = useState<{
    hoursSaved: number;
    costSavedUsd: number;
    projectedAnnualSavingsUsd: number;
    deflectionRatePercent: number;
  } | null>(null);

  useEffect(() => {
    const client = getActiveApiClient();
    if (!client) return;
    client.getAiMetrics().then(setAiMetrics).catch(() => {});
    client.getOrgRoiMetrics().then(setRoiMetrics).catch(() => {});
  }, [tickets]);

  useEffect(() => {
    const fetchMetrics = async () => {
      try {
        const metrics = await window.electronAPI.getSystemMetrics();
        if (metrics) setLiveMetrics(metrics);
      } catch (e) {
        console.error('Failed to fetch metrics', e);
      }
    };
    void fetchMetrics();
    const interval = setInterval(fetchMetrics, 10000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    const fetchHealth = async () => {
      if (role !== 'admin' || tickets.length === 0) return;
      setIsLoadingHealth(true);
      try {
        const result = await backend.getSystemHealth(tickets);
        setSystemHealth(result);
      } catch (error) {
        console.error('Error fetching health:', error);
      } finally {
        setIsLoadingHealth(false);
      }
    };
    void fetchHealth();
  }, [tickets, role]);

  const filteredTickets = useMemo(() => {
    const now = Date.now();
    const ranges = {
      '24h': 24 * 60 * 60 * 1000,
      '7d': 7 * 24 * 60 * 60 * 1000,
      '30d': 30 * 24 * 60 * 60 * 1000,
    };
    return tickets.filter((t) => now - new Date(t.createdAt).getTime() <= ranges[dateRange]);
  }, [tickets, dateRange]);

  const selfHealedTickets = useMemo(
    () => filteredTickets.filter((t) => t.status === TicketStatus.SELF_HEALED),
    [filteredTickets]
  );

  const stats = useMemo(() => {
    const total = filteredTickets.length;
    const resolved = filteredTickets.filter(
      (t) =>
        t.status === TicketStatus.RESOLVED ||
        t.status === TicketStatus.AI_RESOLVED ||
        t.status === TicketStatus.SELF_HEALED
    );
    const aiCount = filteredTickets.filter(
      (t) => t.status === TicketStatus.AI_RESOLVED || t.status === TicketStatus.SELF_HEALED
    ).length;
    const humanCount = filteredTickets.filter((t) => t.status === TicketStatus.RESOLVED).length;
    const autoRate = resolved.length > 0 ? Math.round((aiCount / resolved.length) * 100) : 0;

    let totalResTime = 0;
    let countedResolutions = 0;
    resolved.forEach((t) => {
      const resolutionActivity = (t.activities || []).find((a) => a.type === 'resolution');
      if (resolutionActivity) {
        const start = new Date(t.createdAt).getTime();
        const end = new Date(resolutionActivity.timestamp).getTime();
        if (end >= start) {
          totalResTime += end - start;
          countedResolutions += 1;
        }
      }
    });
    const avgResMs = countedResolutions > 0 ? totalResTime / countedResolutions : 0;
    const avgResHours = Math.round((avgResMs / (1000 * 60 * 60)) * 10) / 10;
    const hoursSaved = aiCount * 0.75;
    const costSaved = Math.round(hoursSaved * 85);

    return {
      total,
      resolvedCount: resolved.length,
      aiCount,
      humanCount,
      autoRate,
      avgResHours,
      hoursSaved,
      costSaved,
    };
  }, [filteredTickets]);

  const resolutionByData = useMemo(
    () =>
      [
        { name: 'FixDesk AI', value: stats.aiCount },
        { name: 'IT Support Team', value: stats.humanCount },
      ].filter((item) => item.value > 0),
    [stats]
  );

  const displayIssues = useMemo(() => {
    const issueCounts: Record<string, number> = {};
    filteredTickets.forEach((ticket) => {
      const category = ticket.category || ticket.title.split(':')[0] || 'Uncategorized';
      issueCounts[category] = (issueCounts[category] || 0) + 1;
    });

    const dynamic = Object.entries(issueCounts)
      .map(([name, value]) => ({ name, value }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 5);

    return dynamic.length > 0 ? dynamic : analytics.commonIssues;
  }, [filteredTickets, analytics.commonIssues]);

  const ticketsOverTime = useMemo(() => {
    const dayCount = dateRange === '24h' ? 24 : dateRange === '7d' ? 7 : 30;
    const timePoints = [...Array(dayCount)]
      .map((_, i) => {
        const d = new Date();
        if (dateRange === '24h') d.setHours(d.getHours() - i);
        else d.setDate(d.getDate() - i);
        return d;
      })
      .reverse();

    return timePoints.map((d) => {
      const label =
        dateRange === '24h'
          ? `${d.getHours()}:00`
          : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

      const count = tickets.filter((t) => {
        const tDate = new Date(t.createdAt);
        if (dateRange === '24h') {
          return tDate.getDate() === d.getDate() && tDate.getHours() === d.getHours();
        }
        return tDate.toDateString() === d.toDateString();
      }).length;

      return { date: label, tickets: count };
    });
  }, [tickets, dateRange]);

  const allActivities = useMemo(() => {
    return tickets
      .flatMap((t) => (t.activities || []).map((a) => ({ ...a, ticketTitle: t.title, ticketId: t.id })))
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
      .slice(0, 6);
  }, [tickets]);

  const workspaceInsights = useMemo(() => {
    const priorityCounts = { High: 0, Medium: 0, Low: 0 };
    const statusCounts: Record<string, number> = {};

    filteredTickets.forEach((t) => {
      priorityCounts[t.priority] = (priorityCounts[t.priority] || 0) + 1;
      statusCounts[t.status] = (statusCounts[t.status] || 0) + 1;
    });

    return { priorityCounts, statusCounts };
  }, [filteredTickets]);

  const handleAnalyzeBundle = async () => {
    setIsAnalyzingBundle(true);
    try {
      const result = await window.electronAPI.analyzeSupportBundle();
      if (result) {
        setBundleAnalysis(result);
        addToast(`Analyzed ${result.fileName}`, 'success');
      }
    } catch (error) {
      addToast(`Bundle analysis failed: ${(error as Error).message}`, 'error');
    } finally {
      setIsAnalyzingBundle(false);
    }
  };

  const healthDotColor =
    systemHealth?.status === 'Critical'
      ? 'bg-red-600'
      : systemHealth?.status === 'Warning'
      ? 'bg-amber-500'
      : 'bg-emerald-600';

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-4 border-b border-[#E6E5E0] dark:border-[#26262B]">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#111113] dark:text-[#F4F4F5]">
            Overview
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono text-[#71717A] dark:text-[#A1A1AA]">
            <span>
              CPU <strong className="text-[#111113] dark:text-[#F4F4F5] font-medium tabular-nums">{liveMetrics.cpuUsage}%</strong>
            </span>
            <span className="text-[#D4D4CE] dark:text-[#323238]">/</span>
            <span>
              MEM <strong className="text-[#111113] dark:text-[#F4F4F5] font-medium tabular-nums">{liveMetrics.memUsage}%</strong>
            </span>
            <span className="text-[#D4D4CE] dark:text-[#323238]">/</span>
            <span>
              DISK <strong className="text-[#111113] dark:text-[#F4F4F5] font-medium tabular-nums">{liveMetrics.diskUsage}%</strong>
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          {role === 'admin' && (
            <button
              onClick={handleAnalyzeBundle}
              disabled={isAnalyzingBundle}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-xs font-medium text-[#111113] dark:text-[#F4F4F5] hover:bg-[#F4F3EF] dark:hover:bg-[#1D1D21] transition-colors disabled:opacity-50"
            >
              <DocumentTextIcon className="w-3.5 h-3.5 text-[#71717A]" />
              {isAnalyzingBundle ? 'Analyzing...' : 'Analyze bundle'}
            </button>
          )}
          <div className="inline-flex p-0.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#F4F3EF] dark:bg-[#18181B]">
            {(['24h', '7d', '30d'] as const).map((range) => (
              <button
                key={range}
                onClick={() => setDateRange(range)}
                className={`px-2.5 py-1 text-[11px] font-mono uppercase rounded transition-colors ${
                  dateRange === range
                    ? 'bg-white dark:bg-[#27272A] text-[#111113] dark:text-white font-medium border border-[#E6E5E0] dark:border-[#323238]'
                    : 'text-[#71717A] dark:text-[#A1A1AA] hover:text-[#111113] dark:hover:text-white border border-transparent'
                }`}
              >
                {range}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Optional Support Bundle Output */}
      {bundleAnalysis && (
        <Card className="p-5">
          <div className="flex items-center justify-between mb-3 pb-3 border-b border-[#E6E5E0] dark:border-[#26262B]">
            <div>
              <span className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                Support Bundle Report
              </span>
              <h3 className="text-sm font-semibold text-[#111113] dark:text-[#F4F4F5]">
                {bundleAnalysis.fileName}
              </h3>
            </div>
            <button
              onClick={() => setBundleAnalysis(null)}
              className="p-1 text-[#71717A] hover:text-[#111113] dark:hover:text-white rounded"
              aria-label="Close report"
            >
              <XMarkIcon className="w-4 h-4" />
            </button>
          </div>
          <div className="prose prose-sm dark:prose-invert max-w-none text-[#3F3F46] dark:text-[#D4D4D8]">
            <ReactMarkdown>{bundleAnalysis.analysis}</ReactMarkdown>
          </div>
        </Card>
      )}

      {/* Item #16: Executive AI Deflection & ROI Savings Strip */}
      {role === 'admin' && roiMetrics && (
        <div className="rounded-lg border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A] px-5 py-3.5 flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
              Executive IT ROI (Verified AI Deflection)
            </div>
            <div className="text-xs text-[#52525B] dark:text-[#A1A1AA] mt-0.5">
              Calculated from autonomous Tier-1 resolutions at 28 min / $65 hr blended IT rate.
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-6 font-mono text-xs tabular-nums">
            <div>
              <span className="text-[#71717A] block text-[10px] uppercase">Deflection</span>
              <span className="text-sm font-semibold text-[#111113] dark:text-white">
                {roiMetrics.deflectionRatePercent}%
              </span>
            </div>
            <div>
              <span className="text-[#71717A] block text-[10px] uppercase">Hours Saved</span>
              <span className="text-sm font-semibold text-[#111113] dark:text-white">
                {roiMetrics.hoursSaved} hrs
              </span>
            </div>
            <div>
              <span className="text-[#71717A] block text-[10px] uppercase">Support Saved</span>
              <span className="text-sm font-semibold text-emerald-700 dark:text-emerald-400">
                ${roiMetrics.costSavedUsd.toLocaleString()}
              </span>
            </div>
            <div>
              <span className="text-[#71717A] block text-[10px] uppercase">Projected / Yr</span>
              <span className="text-sm font-semibold text-[#111113] dark:text-white">
                ${roiMetrics.projectedAnnualSavingsUsd.toLocaleString()}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* AI vs. Human Live Resolution Scoreboard */}
      {aiMetrics && (aiMetrics.totalResolvedCount ?? 0) > 0 && (
        <div className="rounded-lg border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
              AI vs. Human Resolution Scoreboard
            </div>
            <div className="text-xs text-[#52525B] dark:text-[#A1A1AA] mt-0.5">
              Verified autonomous + AI-guided ticket resolutions compared against human IT engineers.
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-5 text-xs font-mono tabular-nums">
            <div>
              <span className="text-[#71717A] block text-[10px] uppercase">AI Autonomous</span>
              <span className="text-sm font-semibold text-[#111113] dark:text-white">
                {aiMetrics.aiAutonomousCount ?? 0}
              </span>
            </div>
            <div>
              <span className="text-[#71717A] block text-[10px] uppercase">AI Guided</span>
              <span className="text-sm font-semibold text-[#111113] dark:text-white">
                {aiMetrics.aiGuidedCount ?? 0}
              </span>
            </div>
            <div>
              <span className="text-[#71717A] block text-[10px] uppercase">Human IT</span>
              <span className="text-sm font-semibold text-[#111113] dark:text-white">
                {aiMetrics.humanResolvedCount ?? 0}
              </span>
            </div>
            <div>
              <span className="text-[#71717A] block text-[10px] uppercase">AI vs. Human</span>
              <span className="text-sm font-semibold text-emerald-700 dark:text-emerald-400">
                {aiMetrics.aiSharePercent ?? 0}% / {aiMetrics.humanSharePercent ?? 0}%
              </span>
            </div>
            {aiMetrics.avgAiResolutionSec !== null && aiMetrics.avgAiResolutionSec !== undefined && (
              <div>
                <span className="text-[#71717A] block text-[10px] uppercase">Avg AI Fix</span>
                <span className="text-sm font-semibold text-[#111113] dark:text-white">
                  {aiMetrics.avgAiResolutionSec}s
                </span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Joined 4-Column KPI Strip */}
      <div className="rounded-lg border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x-0 sm:divide-x divide-[#E6E5E0] dark:divide-[#26262B]">
        <div className="p-5">
          <div className="text-[11px] font-mono uppercase tracking-wider text-[#71717A] dark:text-[#A1A1AA]">
            Total Tickets
          </div>
          <div className="mt-2 text-2xl font-semibold tracking-tight text-[#111113] dark:text-white tabular-nums">
            {stats.total}
          </div>
          <div className="mt-1 text-xs text-[#71717A] dark:text-[#A1A1AA]">
            Last {dateRange} window
          </div>
        </div>

        <div className="p-5">
          <div className="text-[11px] font-mono uppercase tracking-wider text-[#71717A] dark:text-[#A1A1AA]">
            Resolved
          </div>
          <div className="mt-2 text-2xl font-semibold tracking-tight text-[#111113] dark:text-white tabular-nums">
            {stats.resolvedCount}
          </div>
          <div className="mt-1 text-xs text-[#71717A] dark:text-[#A1A1AA] tabular-nums">
            {stats.aiCount} autonomous, {stats.humanCount} human
          </div>
        </div>

        <div className="p-5">
          <div className="text-[11px] font-mono uppercase tracking-wider text-[#71717A] dark:text-[#A1A1AA]">
            AI Deflection
          </div>
          <div className="mt-2 text-2xl font-semibold tracking-tight text-[#111113] dark:text-white tabular-nums">
            {stats.autoRate}%
          </div>
          <div className="mt-1 text-xs text-[#71717A] dark:text-[#A1A1AA] tabular-nums">
            {aiMetrics && aiMetrics.verifiedAccuracyPercent !== null
              ? `Verified ${aiMetrics.verifiedAccuracyPercent}% (${aiMetrics.reopenRatePercent}% reopened)`
              : `${stats.hoursSaved.toFixed(1)}h saved (~$${stats.costSaved.toLocaleString()})`}
          </div>
        </div>

        <div className="p-5">
          <div className="text-[11px] font-mono uppercase tracking-wider text-[#71717A] dark:text-[#A1A1AA]">
            Avg Resolution
          </div>
          <div className="mt-2 text-2xl font-semibold tracking-tight text-[#111113] dark:text-white tabular-nums">
            {stats.avgResHours}h
          </div>
          <div className="mt-1 text-xs text-[#71717A] dark:text-[#A1A1AA]">
            Open to resolved
          </div>
        </div>
      </div>

      {/* Quiet System Health Strip (Admin) */}
      {role === 'admin' && (
        <div className="rounded-lg border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] px-5 py-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <div className="mt-1.5 shrink-0">
              {isLoadingHealth ? (
                <SpinnerIcon className="w-3.5 h-3.5 text-[#71717A]" />
              ) : (
                <span className={`block w-2 h-2 rounded-full ${healthDotColor}`} />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-[#111113] dark:text-[#F4F4F5]">
                  Fleet Health: {systemHealth?.status || 'Healthy'}
                </span>
                {selfHealedTickets.length > 0 && (
                  <span className="text-[11px] font-mono text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-900 px-1.5 py-0.5 rounded">
                    {selfHealedTickets.length} self-healed
                  </span>
                )}
              </div>
              <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] mt-0.5 leading-relaxed">
                {isLoadingHealth
                  ? 'Evaluating recent ticket patterns and endpoint telemetry...'
                  : systemHealth?.summary ||
                    'FixDesk monitors ticket velocity and recurring failure signatures across enrolled endpoints.'}
              </p>
            </div>
          </div>

          {!isLoadingHealth && (systemHealth?.risks || []).length > 0 && (
            <div className="flex flex-wrap gap-1.5 shrink-0 md:max-w-sm md:justify-end">
              {(systemHealth?.risks || []).slice(0, 3).map((risk, i) => (
                <span
                  key={i}
                  className="text-[11px] text-[#52525B] dark:text-[#A1A1AA] bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] px-2 py-0.5 rounded"
                >
                  {risk}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Charts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <Card className="lg:col-span-7 p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-semibold text-[#111113] dark:text-[#F4F4F5]">
              Ticket Volume
            </h3>
            <span className="text-[11px] font-mono uppercase text-[#71717A]">{dateRange}</span>
          </div>
          <ResponsiveContainer width="100%" height={240}>
            <LineChart data={ticketsOverTime} margin={{ top: 4, right: 8, left: -20, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E6E5E0" />
              <XAxis
                dataKey="date"
                stroke="#71717A"
                fontSize={11}
                tickLine={false}
                axisLine={false}
              />
              <YAxis
                stroke="#71717A"
                fontSize={11}
                tickLine={false}
                axisLine={false}
                allowDecimals={false}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#111113',
                  border: '1px solid #26262B',
                  borderRadius: '6px',
                  fontSize: '12px',
                  color: '#F4F4F5',
                }}
                itemStyle={{ color: '#F4F4F5' }}
                labelStyle={{ color: '#A1A1AA', marginBottom: 2 }}
              />
              <Line
                type="monotone"
                dataKey="tickets"
                stroke="#18181B"
                strokeWidth={2}
                dot={{ fill: '#18181B', strokeWidth: 0, r: 3 }}
                activeDot={{ r: 5, fill: '#2563EB', strokeWidth: 0 }}
              />
            </LineChart>
          </ResponsiveContainer>
        </Card>

        <Card className="lg:col-span-5 p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-semibold text-[#111113] dark:text-[#F4F4F5]">
                Priority Distribution
              </h3>
              <span className="text-[11px] font-mono text-[#71717A] tabular-nums">
                {stats.total} total
              </span>
            </div>

            <div className="space-y-3.5">
              {(['High', 'Medium', 'Low'] as const).map((p) => {
                const count = workspaceInsights.priorityCounts[p];
                const percent = stats.total > 0 ? Math.round((count / stats.total) * 100) : 0;
                return (
                  <div key={p}>
                    <div className="flex justify-between items-center mb-1 text-xs">
                      <span className="font-medium text-[#3F3F46] dark:text-[#D4D4D8] flex items-center gap-2">
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            p === 'High'
                              ? 'bg-red-600'
                              : p === 'Medium'
                              ? 'bg-amber-500'
                              : 'bg-[#A1A1AA]'
                          }`}
                        />
                        {p}
                      </span>
                      <span className="font-mono text-[11px] text-[#71717A] tabular-nums">
                        {count} ({percent}%)
                      </span>
                    </div>
                    <div className="h-1.5 bg-[#F4F3EF] dark:bg-[#1E1E22] rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          p === 'High'
                            ? 'bg-red-600'
                            : p === 'Medium'
                            ? 'bg-amber-500'
                            : 'bg-[#71717A]'
                        }`}
                        style={{ width: `${percent}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="mt-6 pt-4 border-t border-[#E6E5E0] dark:border-[#26262B]">
            <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A] mb-2.5">
              By Status
            </div>
            <div className="flex flex-wrap gap-1.5">
              {Object.entries(workspaceInsights.statusCounts).map(([status, count]) => (
                <span
                  key={status}
                  className="inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[#3F3F46] dark:text-[#D4D4D8]"
                >
                  <span>{status}</span>
                  <span className="font-mono text-[#71717A] tabular-nums">{count}</span>
                </span>
              ))}
              {Object.keys(workspaceInsights.statusCounts).length === 0 && (
                <span className="text-xs text-[#71717A]">No tickets in selected range.</span>
              )}
            </div>
          </div>
        </Card>

        <Card className="lg:col-span-7 p-5">
          <div className="flex justify-between items-center mb-4">
            <h3 className="text-sm font-semibold text-[#111113] dark:text-[#F4F4F5]">
              Top Issue Categories
            </h3>
            <span className="text-[11px] text-[#71717A]">Click a bar to filter queue</span>
          </div>
          <ResponsiveContainer width="100%" height={240}>
            <BarChart
              data={displayIssues}
              layout="vertical"
              margin={{ top: 4, right: 16, left: 10, bottom: 4 }}
              onClick={(data) => {
                if (data && data.activeLabel && onFilterTickets) {
                  onFilterTickets(String(data.activeLabel));
                }
              }}
            >
              <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#E6E5E0" />
              <XAxis
                type="number"
                stroke="#71717A"
                fontSize={11}
                tickLine={false}
                axisLine={false}
                allowDecimals={false}
              />
              <YAxis
                dataKey="name"
                type="category"
                width={108}
                stroke="#52525B"
                fontSize={11}
                tickLine={false}
                axisLine={false}
              />
              <Tooltip
                cursor={{ fill: '#F4F3EF' }}
                contentStyle={{
                  backgroundColor: '#111113',
                  border: '1px solid #26262B',
                  borderRadius: '6px',
                  fontSize: '12px',
                  color: '#F4F4F5',
                }}
              />
              <Bar
                dataKey="value"
                name="Tickets"
                fill="#18181B"
                radius={[0, 3, 3, 0]}
                barSize={18}
              />
            </BarChart>
          </ResponsiveContainer>
        </Card>

        <Card className="lg:col-span-5 p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-semibold text-[#111113] dark:text-[#F4F4F5]">
              Resolution Attribution
            </h3>
            <span className="text-[11px] font-mono text-[#71717A] tabular-nums">
              {stats.resolvedCount} closed
            </span>
          </div>
          {resolutionByData.length > 0 ? (
            <div className="flex flex-col items-center">
              <ResponsiveContainer width="100%" height={190}>
                <PieChart>
                  <Pie
                    data={resolutionByData}
                    cx="50%"
                    cy="50%"
                    innerRadius={52}
                    outerRadius={78}
                    paddingAngle={2}
                    dataKey="value"
                    nameKey="name"
                    stroke="none"
                  >
                    {resolutionByData.map((entry, index) => (
                      <Cell
                        key={`cell-${index}`}
                        fill={PIE_COLORS[entry.name] || '#2563EB'}
                      />
                    ))}
                  </Pie>
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#111113',
                      border: '1px solid #26262B',
                      borderRadius: '6px',
                      fontSize: '12px',
                      color: '#F4F4F5',
                    }}
                  />
                </PieChart>
              </ResponsiveContainer>
              <div className="flex items-center gap-5 mt-2">
                {resolutionByData.map((entry) => (
                  <div key={entry.name} className="flex items-center gap-2 text-xs">
                    <span
                      className="w-2.5 h-2.5 rounded-sm"
                      style={{ backgroundColor: PIE_COLORS[entry.name] || '#2563EB' }}
                    />
                    <span className="text-[#52525B] dark:text-[#A1A1AA]">{entry.name}</span>
                    <span className="font-mono font-medium text-[#111113] dark:text-white tabular-nums">
                      {entry.value}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="h-[220px] flex items-center justify-center text-xs text-[#71717A]">
              No resolved tickets in this period.
            </div>
          )}
        </Card>
      </div>

      {/* Admin Diagnostic Terminal */}
      {role === 'admin' && <ITTerminal platform={platform} />}

      {/* Recent Activity */}
      {role === 'admin' && allActivities.length > 0 && (
        <Card className="p-0 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#E6E5E0] dark:border-[#26262B] flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#111113] dark:text-[#F4F4F5]">
              Recent Activity
            </h3>
            <span className="text-[11px] font-mono text-[#71717A]">
              Latest {allActivities.length} events
            </span>
          </div>
          <div className="divide-y divide-[#E6E5E0] dark:divide-[#26262B]">
            {allActivities.map((activity, idx) => (
              <div
                key={`${activity.id}-${idx}`}
                className="px-5 py-3 flex items-start justify-between gap-4 hover:bg-[#FAF9F7] dark:hover:bg-[#18181B] transition-colors"
              >
                <div className="flex items-start gap-3 min-w-0">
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
                    <p className="text-xs text-[#111113] dark:text-[#F4F4F5] leading-snug">
                      {activity.message}
                    </p>
                    <p className="text-[11px] text-[#71717A] dark:text-[#A1A1AA] mt-0.5 truncate">
                      <span className="font-mono">{activity.ticketId}</span> · {activity.ticketTitle} · {activity.user}
                    </p>
                  </div>
                </div>
                <span className="text-[11px] font-mono text-[#71717A] whitespace-nowrap shrink-0 tabular-nums">
                  {new Date(activity.timestamp).toLocaleString([], {
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
};

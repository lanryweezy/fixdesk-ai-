import React, { useState, useMemo, useEffect } from 'react';
import Fuse from 'fuse.js';
import { Ticket, TicketStatus } from '../types';
import { CogIcon, CloudArrowDownIcon } from './icons/Icons';
import { backend } from '../services/backend';

const StatusBadge: React.FC<{ status: TicketStatus }> = ({ status }) => {
  const baseClasses = 'px-2.5 py-0.5 text-xs font-semibold rounded-full inline-block';
  const statusClasses: Record<TicketStatus, string> = {
    [TicketStatus.NEW]: 'bg-blue-100 text-blue-800',
    [TicketStatus.IN_PROGRESS]: 'bg-yellow-100 text-yellow-800',
    [TicketStatus.RESOLVED]: 'bg-green-100 text-green-800',
    [TicketStatus.AI_RESOLVED]: 'bg-purple-100 text-purple-800',
    [TicketStatus.NEEDS_ATTENTION]: 'bg-red-100 text-red-800',
    [TicketStatus.SELF_HEALED]: 'bg-indigo-100 text-indigo-800',
  };
  return <span className={`${baseClasses} ${statusClasses[status] || 'bg-slate-100 text-slate-700'}`}>{status}</span>;
};

const SentimentBadge: React.FC<{ sentiment?: 'Frustrated' | 'Neutral' | 'Positive' }> = ({ sentiment }) => {
  if (!sentiment) return null;
  const classes =
    sentiment === 'Frustrated'
      ? 'bg-rose-100 text-rose-700'
      : sentiment === 'Positive'
      ? 'bg-emerald-100 text-emerald-700'
      : 'bg-slate-100 text-slate-600';
  return (
    <span className={`px-2 py-0.5 text-[10px] font-bold uppercase rounded-full ${classes}`}>
      {sentiment}
    </span>
  );
};

const PriorityBadge: React.FC<{ priority: 'Low' | 'Medium' | 'High' }> = ({ priority }) => {
  const priorityClasses = {
    Low: 'text-slate-500',
    Medium: 'text-amber-600',
    High: 'text-red-600 font-semibold',
  };
  return <span className={`text-xs font-medium ${priorityClasses[priority]}`}>{priority}</span>;
};

const CategoryBadge: React.FC<{ category?: string }> = ({ category }) => {
  if (!category) return null;
  return (
    <span className="px-2 py-0.5 text-xs font-medium rounded-full inline-block bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200">
      {category}
    </span>
  );
};

interface TicketItemProps {
  ticket: Ticket;
  onSelect: (ticket: Ticket) => void;
}

const TicketItem: React.FC<TicketItemProps> = ({ ticket, onSelect }) => {
  const date = new Date(ticket.createdAt).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
  const derivedCategory =
    ticket.category || (ticket.title.includes(':') ? ticket.title.split(':')[0].trim() : undefined);

  return (
    <div
      onClick={() => onSelect(ticket)}
      className="bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg p-4 cursor-pointer hover:shadow-lg hover:border-brand-primary transition-all duration-200 flex flex-col justify-between"
    >
      <div>
        <div className="flex justify-between items-start gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <StatusBadge status={ticket.status} />
            <SentimentBadge sentiment={ticket.sentiment} />
          </div>
          <span className="text-xs text-slate-400 shrink-0">{date}</span>
        </div>
        <h3 className="font-semibold text-slate-800 dark:text-slate-100 mt-2 truncate">
          {ticket.title}
        </h3>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 line-clamp-2">
          {ticket.description}
        </p>
      </div>
      <div className="flex justify-between items-center mt-4 pt-3 border-t border-slate-100 dark:border-slate-700">
        <div className="text-sm text-slate-600 dark:text-slate-300 truncate">
          <span className="font-medium">{ticket.reportedBy}</span>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <CategoryBadge category={derivedCategory} />
          <PriorityBadge priority={ticket.priority} />
          {(ticket.status === TicketStatus.AI_RESOLVED ||
            ticket.status === TicketStatus.SELF_HEALED) && (
            <CogIcon className="w-5 h-5 text-purple-500" title="Resolved by AI" />
          )}
        </div>
      </div>
    </div>
  );
};

interface TicketsListProps {
  tickets: Ticket[];
  onSelectTicket: (ticket: Ticket) => void;
  role?: 'staff' | 'admin';
  userName?: string;
  initialSearch?: string;
  onRefresh?: () => void;
}

export const TicketsList: React.FC<TicketsListProps> = ({
  tickets,
  onSelectTicket,
  role = 'admin',
  userName = 'Alex Smith',
  initialSearch = '',
  onRefresh,
}) => {
  const [searchTerm, setSearchTerm] = useState(initialSearch);
  const [statusFilter, setStatusFilter] = useState<TicketStatus | 'All'>('All');
  const [priorityFilter, setPriorityFilter] = useState<'Low' | 'Medium' | 'High' | 'All'>('All');
  const [sortBy, setSortBy] = useState<'Newest' | 'Oldest' | 'Priority'>('Newest');
  const [selectedTicketIds, setSelectedTicketIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    setSearchTerm(initialSearch);
  }, [initialSearch]);

  const fuse = useMemo(
    () =>
      new Fuse(tickets, {
        keys: ['title', 'description', 'id', 'reportedBy', 'category'],
        threshold: 0.3,
      }),
    [tickets]
  );

  const filteredTickets = useMemo(() => {
    let result = tickets;

    if (searchTerm.trim()) {
      result = fuse.search(searchTerm).map((r) => r.item);
    }

    const filtered = result.filter((ticket) => {
      const matchesRole = role === 'admin' || ticket.reportedBy === userName;
      const matchesStatus = statusFilter === 'All' || ticket.status === statusFilter;
      const matchesPriority = priorityFilter === 'All' || ticket.priority === priorityFilter;
      return matchesRole && matchesStatus && matchesPriority;
    });

    const priorityMap = { High: 3, Medium: 2, Low: 1 };

    return [...filtered].sort((a, b) => {
      if (sortBy === 'Newest') {
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      }
      if (sortBy === 'Oldest') {
        return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      }
      if (sortBy === 'Priority') {
        return (priorityMap[b.priority] || 0) - (priorityMap[a.priority] || 0);
      }
      return 0;
    });
  }, [tickets, searchTerm, statusFilter, priorityFilter, sortBy, role, userName, fuse]);

  const toggleSelect = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const newSelected = new Set(selectedTicketIds);
    if (newSelected.has(id)) newSelected.delete(id);
    else newSelected.add(id);
    setSelectedTicketIds(newSelected);
  };

  const handleBulkStatusChange = async (status: TicketStatus) => {
    if (!status) return;
    for (const id of selectedTicketIds) {
      await backend.updateTicketStatus(id, status);
    }
    setSelectedTicketIds(new Set());
    if (onRefresh) onRefresh();
  };

  const handleExportCSV = () => {
    const escapeCsv = (val: string) => `"${(val || '').replace(/"/g, '""')}"`;
    const headers = ['ID', 'Title', 'Status', 'Priority', 'Reported By', 'Created At'];
    const rows = filteredTickets.map((t) => [
      escapeCsv(t.id),
      escapeCsv(t.title),
      escapeCsv(t.status),
      escapeCsv(t.priority),
      escapeCsv(t.reportedBy),
      escapeCsv(t.createdAt),
    ]);

    const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute(
      'download',
      `fixdesk-tickets-export-${new Date().toISOString().split('T')[0]}.csv`
    );
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6 relative pb-20">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div className="flex items-center gap-4">
          <h2 className="text-3xl font-bold text-slate-800 dark:text-slate-100">
            {role === 'admin' ? 'All Tickets' : 'My Tickets'}
          </h2>
          {role === 'admin' && filteredTickets.length > 0 && (
            <button
              onClick={handleExportCSV}
              className="flex items-center gap-2 px-3 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg text-xs font-bold text-slate-600 dark:text-slate-300 transition-all border border-slate-200 dark:border-slate-700"
              title="Export to CSV"
            >
              <CloudArrowDownIcon className="w-4 h-4" />
              Export
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-3 w-full md:w-auto">
          <input
            type="text"
            placeholder="Search tickets..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-primary min-w-[200px] flex-1 md:flex-none"
          />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as TicketStatus | 'All')}
            className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-primary"
          >
            <option value="All">All Statuses</option>
            {Object.values(TicketStatus).map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <select
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value as 'Low' | 'Medium' | 'High' | 'All')}
            className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-primary"
          >
            <option value="All">All Priorities</option>
            <option value="Low">Low</option>
            <option value="Medium">Medium</option>
            <option value="High">High</option>
          </select>
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as 'Newest' | 'Oldest' | 'Priority')}
            className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-primary"
          >
            <option value="Newest">Newest First</option>
            <option value="Oldest">Oldest First</option>
            <option value="Priority">Priority (High to Low)</option>
          </select>
        </div>
      </div>

      {filteredTickets.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
          {filteredTickets.map((ticket) => (
            <div key={ticket.id} className="relative group">
              {role === 'admin' && (
                <div
                  onClick={(e) => toggleSelect(ticket.id, e)}
                  className={`absolute top-3 left-3 z-10 w-5 h-5 rounded border flex items-center justify-center cursor-pointer transition-all ${
                    selectedTicketIds.has(ticket.id)
                      ? 'bg-brand-primary border-brand-primary'
                      : 'bg-white/50 border-slate-300 opacity-0 group-hover:opacity-100'
                  }`}
                >
                  {selectedTicketIds.has(ticket.id) && (
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      fill="none"
                      viewBox="0 0 24 24"
                      strokeWidth={3}
                      stroke="currentColor"
                      className="w-3.5 h-3.5 text-white"
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" d="m4.5 12.75 6 6 9-13.5" />
                    </svg>
                  )}
                </div>
              )}
              <TicketItem ticket={ticket} onSelect={onSelectTicket} />
            </div>
          ))}
        </div>
      ) : (
        <div className="text-center py-20 bg-white dark:bg-slate-800 rounded-xl border border-dashed border-slate-300 dark:border-slate-700">
          <p className="text-slate-500 dark:text-slate-400">
            No tickets found matching your criteria.
          </p>
        </div>
      )}

      {selectedTicketIds.size > 0 && (
        <div className="fixed bottom-8 left-1/2 -translate-x-1/2 bg-slate-900 text-white px-6 py-4 rounded-2xl shadow-2xl flex items-center gap-6 z-50">
          <div className="flex items-center gap-3 pr-6 border-r border-slate-700">
            <span className="bg-brand-primary text-[10px] font-bold px-2 py-0.5 rounded-full">
              {selectedTicketIds.size}
            </span>
            <span className="text-sm font-medium">Tickets Selected</span>
          </div>
          <div className="flex items-center gap-4">
            <p className="text-xs text-slate-400 font-bold uppercase tracking-wider">
              Bulk Actions:
            </p>
            <select
              defaultValue=""
              onChange={(e) => handleBulkStatusChange(e.target.value as TicketStatus)}
              className="bg-slate-800 border-none rounded-lg text-xs font-bold px-3 py-1.5 focus:ring-2 focus:ring-brand-primary outline-none"
            >
              <option value="">Update Status...</option>
              {Object.values(TicketStatus).map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <button
              onClick={() => setSelectedTicketIds(new Set())}
              className="text-xs text-slate-400 hover:text-white transition-colors"
            >
              Clear
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

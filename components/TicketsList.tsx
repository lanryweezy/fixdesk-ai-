import React, { useState, useMemo, useEffect } from 'react';
import Fuse from 'fuse.js';
import { Ticket, TicketStatus } from '../types';
import { CloudArrowDownIcon } from './icons/Icons';
import { backend } from '../services/backend';

const STATUS_DOT: Record<TicketStatus, string> = {
  [TicketStatus.NEW]: 'bg-[#2563EB]',
  [TicketStatus.IN_PROGRESS]: 'bg-amber-500',
  [TicketStatus.RESOLVED]: 'bg-emerald-600',
  [TicketStatus.AI_RESOLVED]: 'bg-[#111113] dark:bg-white',
  [TicketStatus.NEEDS_ATTENTION]: 'bg-red-600',
  [TicketStatus.SELF_HEALED]: 'bg-emerald-600',
};

const StatusCell: React.FC<{ status: TicketStatus }> = ({ status }) => (
  <span className="inline-flex items-center gap-1.5 text-xs text-[#3F3F46] dark:text-[#D4D4D8] whitespace-nowrap">
    <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${STATUS_DOT[status] || 'bg-[#A1A1AA]'}`} />
    {status}
  </span>
);

const PriorityCell: React.FC<{ priority: 'Low' | 'Medium' | 'High' }> = ({ priority }) => {
  const styles = {
    High: 'text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900',
    Medium: 'text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-900',
    Low: 'text-[#52525B] dark:text-[#A1A1AA] bg-[#FAF9F7] dark:bg-[#18181B] border-[#E6E5E0] dark:border-[#26262B]',
  };
  return (
    <span className={`inline-flex px-1.5 py-0.5 text-[11px] font-mono rounded border ${styles[priority]}`}>
      {priority}
    </span>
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

  const toggleSelectAll = () => {
    if (selectedTicketIds.size === filteredTickets.length && filteredTickets.length > 0) {
      setSelectedTicketIds(new Set());
    } else {
      setSelectedTicketIds(new Set(filteredTickets.map((t) => t.id)));
    }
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
    <div className="space-y-5 max-w-6xl mx-auto relative pb-16">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-4 border-b border-[#E6E5E0] dark:border-[#26262B]">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl font-semibold tracking-tight text-[#111113] dark:text-[#F4F4F5]">
              {role === 'admin' ? 'Tickets' : 'My Tickets'}
            </h1>
            <span className="text-[11px] font-mono text-[#71717A] bg-[#F4F3EF] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] px-1.5 py-0.5 rounded tabular-nums">
              {filteredTickets.length}
            </span>
          </div>
          <p className="text-xs text-[#71717A] dark:text-[#A1A1AA] mt-1">
            {role === 'admin'
              ? 'Incoming incidents triaged by FixDesk AI and escalated to IT.'
              : 'Track the status and resolution of your submitted IT requests.'}
          </p>
        </div>

        {role === 'admin' && filteredTickets.length > 0 && (
          <button
            onClick={handleExportCSV}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-xs font-medium text-[#111113] dark:text-[#F4F4F5] hover:bg-[#F4F3EF] dark:hover:bg-[#1D1D21] transition-colors self-start sm:self-auto"
            title="Export to CSV"
          >
            <CloudArrowDownIcon className="w-3.5 h-3.5 text-[#71717A]" />
            Export CSV
          </button>
        )}
      </div>

      {/* Filter Toolbar */}
      <div className="flex flex-wrap items-center gap-2.5">
        <input
          type="text"
          placeholder="Search tickets..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          className="px-3 py-1.5 text-xs rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-[#111113] dark:text-[#F4F4F5] placeholder-[#71717A] focus:outline-none focus:border-[#111113] dark:focus:border-[#F4F4F5] min-w-[220px] flex-1 sm:flex-none"
        />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as TicketStatus | 'All')}
          className="px-2.5 py-1.5 text-xs rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-[#3F3F46] dark:text-[#D4D4D8] focus:outline-none focus:border-[#111113] dark:focus:border-[#F4F4F5]"
        >
          <option value="All">Status: All</option>
          {Object.values(TicketStatus).map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select
          value={priorityFilter}
          onChange={(e) => setPriorityFilter(e.target.value as 'Low' | 'Medium' | 'High' | 'All')}
          className="px-2.5 py-1.5 text-xs rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-[#3F3F46] dark:text-[#D4D4D8] focus:outline-none focus:border-[#111113] dark:focus:border-[#F4F4F5]"
        >
          <option value="All">Priority: All</option>
          <option value="High">High</option>
          <option value="Medium">Medium</option>
          <option value="Low">Low</option>
        </select>
        <select
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as 'Newest' | 'Oldest' | 'Priority')}
          className="px-2.5 py-1.5 text-xs rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-[#3F3F46] dark:text-[#D4D4D8] focus:outline-none focus:border-[#111113] dark:focus:border-[#F4F4F5] sm:ml-auto"
        >
          <option value="Newest">Sort: Newest</option>
          <option value="Oldest">Sort: Oldest</option>
          <option value="Priority">Sort: Priority</option>
        </select>
      </div>

      {/* Dense Queue Table */}
      {filteredTickets.length > 0 ? (
        <div className="rounded-lg border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A] text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                {role === 'admin' && (
                  <th className="py-2.5 pl-4 pr-2 w-8">
                    <input
                      type="checkbox"
                      checked={
                        selectedTicketIds.size === filteredTickets.length &&
                        filteredTickets.length > 0
                      }
                      onChange={toggleSelectAll}
                      className="rounded border-[#D4D4CE] dark:border-[#323238] accent-[#111113]"
                      aria-label="Select all tickets"
                    />
                  </th>
                )}
                <th className="py-2.5 px-3 w-28">ID</th>
                <th className="py-2.5 px-3">Issue</th>
                <th className="py-2.5 px-3 hidden md:table-cell">Status</th>
                <th className="py-2.5 px-3">Priority</th>
                <th className="py-2.5 px-3 hidden lg:table-cell">Reporter</th>
                <th className="py-2.5 pl-3 pr-4 text-right w-24">Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E6E5E0] dark:divide-[#26262B]">
              {filteredTickets.map((ticket) => {
                const date = new Date(ticket.createdAt).toLocaleDateString('en-US', {
                  month: 'short',
                  day: 'numeric',
                });
                const derivedCategory =
                  ticket.category ||
                  (ticket.title.includes(':') ? ticket.title.split(':')[0].trim() : undefined);
                const isSelected = selectedTicketIds.has(ticket.id);

                return (
                  <tr
                    key={ticket.id}
                    onClick={() => onSelectTicket(ticket)}
                    className={`cursor-pointer transition-colors ${
                      isSelected
                        ? 'bg-[#F4F3EF] dark:bg-[#1C1C21]'
                        : 'hover:bg-[#FAF9F7] dark:hover:bg-[#18181C]'
                    }`}
                  >
                    {role === 'admin' && (
                      <td
                        className="py-3 pl-4 pr-2 align-middle"
                        onClick={(e) => toggleSelect(ticket.id, e)}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => {}}
                          className="rounded border-[#D4D4CE] dark:border-[#323238] accent-[#111113] cursor-pointer"
                          aria-label={`Select ${ticket.id}`}
                        />
                      </td>
                    )}
                    <td className="py-3 px-3 align-middle font-mono text-[11px] text-[#71717A] whitespace-nowrap">
                      {ticket.id}
                    </td>
                    <td className="py-3 px-3 align-middle max-w-md">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-[13px] font-medium text-[#111113] dark:text-[#F4F4F5] truncate">
                          {ticket.title}
                        </span>
                        {derivedCategory && (
                          <span className="hidden sm:inline-block shrink-0 text-[10px] font-mono text-[#71717A] bg-[#FAF9F7] dark:bg-[#1B1B20] border border-[#E6E5E0] dark:border-[#26262B] px-1.5 py-0.5 rounded">
                            {derivedCategory}
                          </span>
                        )}
                        {ticket.sentiment === 'Frustrated' && (
                          <span className="hidden xl:inline-block shrink-0 text-[10px] font-mono text-red-700 dark:text-red-400">
                            Urgent tone
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-[#71717A] dark:text-[#A1A1AA] truncate mt-0.5">
                        {ticket.description}
                      </p>
                    </td>
                    <td className="py-3 px-3 align-middle hidden md:table-cell">
                      <StatusCell status={ticket.status} />
                    </td>
                    <td className="py-3 px-3 align-middle whitespace-nowrap">
                      <PriorityCell priority={ticket.priority} />
                    </td>
                    <td className="py-3 px-3 align-middle hidden lg:table-cell text-xs text-[#52525B] dark:text-[#A1A1AA] whitespace-nowrap">
                      {ticket.reportedBy}
                    </td>
                    <td className="py-3 pl-3 pr-4 align-middle text-right font-mono text-[11px] text-[#71717A] whitespace-nowrap tabular-nums">
                      {date}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="text-center py-16 bg-white dark:bg-[#131316] rounded-lg border border-dashed border-[#D4D4CE] dark:border-[#26262B]">
          <p className="text-xs text-[#71717A]">No tickets found matching your criteria.</p>
        </div>
      )}

      {/* Bulk Action Dock */}
      {selectedTicketIds.size > 0 && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-[#111113] text-white border border-[#26262B] px-4 py-2.5 rounded-lg shadow-lg flex items-center gap-4 z-50">
          <div className="flex items-center gap-2 pr-4 border-r border-[#26262B]">
            <span className="font-mono text-xs bg-white text-[#111113] font-semibold px-1.5 py-0.5 rounded tabular-nums">
              {selectedTicketIds.size}
            </span>
            <span className="text-xs text-[#D4D4D8]">selected</span>
          </div>
          <div className="flex items-center gap-2.5">
            <select
              defaultValue=""
              onChange={(e) => handleBulkStatusChange(e.target.value as TicketStatus)}
              className="bg-[#1D1D21] border border-[#2E2E35] rounded text-xs text-white px-2.5 py-1 outline-none"
            >
              <option value="">Set status...</option>
              {Object.values(TicketStatus).map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <button
              onClick={() => setSelectedTicketIds(new Set())}
              className="text-xs text-[#A1A1AA] hover:text-white transition-colors px-1.5"
            >
              Clear
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

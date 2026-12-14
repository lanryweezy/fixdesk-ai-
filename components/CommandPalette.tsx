import React, { useState, useEffect, useMemo, useRef } from 'react';
import type { Page } from '../App';
import type { Ticket } from '../types';

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  role: 'staff' | 'admin';
  tickets: Ticket[];
  onNavigate: (page: Page) => void;
  onSelectTicket: (ticket: Ticket) => void;
  onNewTicket: () => void;
  onToggleDarkMode: () => void;
}

interface PaletteItem {
  id: string;
  section: 'Actions' | 'Navigate' | 'Tickets';
  label: string;
  meta?: string;
  run: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  isOpen,
  onClose,
  role,
  tickets,
  onNavigate,
  onSelectTicket,
  onNewTicket,
  onToggleDarkMode,
}) => {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setActiveIndex(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [isOpen]);

  const allItems = useMemo<PaletteItem[]>(() => {
    const items: PaletteItem[] = [
      {
        id: 'act-new-ticket',
        section: 'Actions',
        label: 'Report new IT issue',
        meta: 'Create ticket',
        run: () => {
          onClose();
          onNewTicket();
        },
      },
      {
        id: 'act-theme',
        section: 'Actions',
        label: 'Toggle light / dark theme',
        meta: 'Appearance',
        run: () => {
          onClose();
          onToggleDarkMode();
        },
      },
    ];

    const navPages: Array<{ page: Page; label: string; adminOnly?: boolean }> = [
      { page: 'dashboard', label: 'Overview & Analytics', adminOnly: true },
      { page: 'tickets', label: role === 'admin' ? 'All Tickets' : 'My Tickets' },
      { page: 'devices', label: 'Fleet Devices', adminOnly: true },
      { page: 'remote', label: 'Remote Desktop Viewer', adminOnly: true },
      { page: 'start-remote-session', label: 'Start Screen Share' },
      { page: 'knowledge-base', label: 'Knowledge Base' },
      { page: 'automation-rules', label: 'Automation Rules', adminOnly: true },
      { page: 'security-center', label: 'Security & Audit Log', adminOnly: true },
      { page: 'settings', label: 'Settings (AI Engine, Billing & License, SSO)' },
    ];

    for (const p of navPages) {
      if (p.adminOnly && role !== 'admin') continue;
      items.push({
        id: `nav-${p.page}`,
        section: 'Navigate',
        label: p.label,
        meta: 'Go to',
        run: () => {
          onClose();
          onNavigate(p.page);
        },
      });
    }

    for (const t of tickets.slice(0, 25)) {
      items.push({
        id: `tick-${t.id}`,
        section: 'Tickets',
        label: t.title,
        meta: `${t.id} · ${t.status}`,
        run: () => {
          onClose();
          onNavigate('tickets');
          onSelectTicket(t);
        },
      });
    }

    return items;
  }, [role, tickets, onClose, onNavigate, onSelectTicket, onNewTicket, onToggleDarkMode]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allItems.slice(0, 12);
    return allItems
      .filter(
        (item) =>
          item.label.toLowerCase().includes(q) ||
          (item.meta || '').toLowerCase().includes(q) ||
          item.section.toLowerCase().includes(q)
      )
      .slice(0, 12);
  }, [allItems, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((i) => (filtered.length > 0 ? (i + 1) % filtered.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((i) =>
          filtered.length > 0 ? (i - 1 + filtered.length) % filtered.length : 0
        );
      } else if (e.key === 'Enter' && filtered[activeIndex]) {
        e.preventDefault();
        filtered[activeIndex].run();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, filtered, activeIndex, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[120] bg-black/50 flex items-start justify-center pt-[14vh] p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-lg border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-[#E6E5E0] dark:border-[#26262B] flex items-center gap-3">
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to page, ticket, or action..."
            className="flex-1 bg-transparent text-xs text-[#111113] dark:text-[#F4F4F5] placeholder-[#71717A] outline-none"
          />
          <kbd className="text-[10px] font-mono text-[#71717A] border border-[#E6E5E0] dark:border-[#26262B] px-1.5 py-0.5 rounded">
            ESC
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto py-1.5">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-xs text-[#71717A]">
              No matching commands or tickets.
            </div>
          ) : (
            filtered.map((item, idx) => {
              const selected = idx === activeIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={item.run}
                  className={`w-full px-4 py-2 text-left flex items-center justify-between gap-3 transition-colors ${
                    selected
                      ? 'bg-[#F4F3EF] dark:bg-[#1E1E24] text-[#111113] dark:text-white'
                      : 'text-[#3F3F46] dark:text-[#D4D4D8]'
                  }`}
                >
                  <div className="min-w-0 flex items-center gap-2.5">
                    <span className="text-[10px] font-mono uppercase text-[#71717A] w-16 shrink-0">
                      {item.section}
                    </span>
                    <span className="text-xs font-medium truncate">{item.label}</span>
                  </div>
                  {item.meta && (
                    <span className="text-[11px] font-mono text-[#71717A] shrink-0">
                      {item.meta}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};

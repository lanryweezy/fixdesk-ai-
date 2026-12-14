import React from 'react';
import { Page } from '../App';
import {
  ChartBarIcon,
  TicketIcon,
  BrainCircuit,
  ComputerDesktopIcon,
  ShieldCheckIcon,
  UserGroupIcon,
  Cog8ToothIcon,
  BoltIcon,
  PlusIcon,
} from './icons/Icons';
import { Ticket, TicketStatus } from '../types';

interface SidebarProps {
  currentPage: string;
  setPage: (page: Page) => void;
  onReportIssue: () => void;
  role: 'staff' | 'admin';
  serverRole?: 'end_user' | 'technician' | 'org_admin';
  onRoleToggle?: () => void;
  tickets: Ticket[];
  userName: string;
  isCloudMode?: boolean;
}

const navItems = [
  { name: 'Help Home', icon: BrainCircuit, page: 'portal' as Page, roles: ['staff'] },
  { name: 'Overview', icon: ChartBarIcon, page: 'dashboard' as Page, roles: ['admin'] },
  { name: 'Tickets', icon: TicketIcon, page: 'tickets' as Page, roles: ['staff', 'admin'] },
  { name: 'Knowledge Base', icon: BrainCircuit, page: 'knowledge-base' as Page, roles: ['staff', 'admin'] },
  { name: 'Screen Share', icon: UserGroupIcon, page: 'start-remote-session' as Page, roles: ['staff'] },
];

const adminNavItems = [
  { name: 'Fleet Devices', icon: ComputerDesktopIcon, page: 'devices' as Page },
  { name: 'Remote Viewer', icon: UserGroupIcon, page: 'remote' as Page },
  { name: 'Automation', icon: BoltIcon, page: 'automation-rules' as Page },
  { name: 'Audit Log', icon: ShieldCheckIcon, page: 'security-center' as Page },
];

export const Sidebar: React.FC<SidebarProps> = ({
  currentPage,
  setPage,
  onReportIssue,
  role,
  serverRole,
  onRoleToggle,
  tickets,
  userName,
  isCloudMode = false,
}) => {
  const badgeLabel =
    serverRole === 'org_admin'
      ? 'Org Admin'
      : serverRole === 'technician'
      ? 'IT Eng'
      : role === 'admin'
      ? 'IT Ops'
      : 'Employee';
  const unassignedCount = tickets.filter(
    (t) =>
      !t.assignedTo &&
      t.status !== TicketStatus.RESOLVED &&
      t.status !== TicketStatus.AI_RESOLVED &&
      t.status !== TicketStatus.SELF_HEALED
  ).length;

  const staffActiveCount = tickets.filter(
    (t) =>
      t.reportedBy === userName &&
      t.status !== TicketStatus.RESOLVED &&
      t.status !== TicketStatus.AI_RESOLVED &&
      t.status !== TicketStatus.SELF_HEALED
  ).length;

  const linkClass = (active: boolean) =>
    `flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-[13px] font-medium transition-colors ${
      active
        ? 'bg-[#ECECE7] dark:bg-white/10 text-[#09090B] dark:text-white'
        : 'text-[#52525B] dark:text-[#A1A1AA] hover:bg-[#F3F2EE] dark:hover:bg-white/5 hover:text-[#111113] dark:hover:text-white'
    }`;

  return (
    <aside className="w-[232px] shrink-0 bg-[#F7F6F3] dark:bg-[#101012] border-r border-[#E6E5E0] dark:border-[#26262B] flex flex-col">
      {/* Brand Row */}
      <div className="h-14 px-4 flex items-center justify-between border-b border-[#E6E5E0] dark:border-[#26262B]">
        <div className="flex items-center gap-2">
          <div className="w-5 h-5 bg-[#111113] dark:bg-white rounded-sm flex items-center justify-center text-white dark:text-[#09090B] font-mono text-[11px] font-bold">
            F
          </div>
          <span className="font-semibold tracking-tight text-sm text-[#09090B] dark:text-white">
            FixDesk
          </span>
        </div>
        <span className="font-mono text-[10px] text-[#71717A] uppercase">
          {badgeLabel}
        </span>
      </div>

      {/* Primary Action */}
      <div className="p-3">
        <button
          type="button"
          onClick={onReportIssue}
          className="w-full flex items-center justify-center gap-1.5 bg-[#111113] dark:bg-white hover:bg-[#27272A] dark:hover:bg-[#E4E4E7] text-white dark:text-[#09090B] text-xs font-medium py-2 px-3 rounded-md transition-colors"
        >
          <PlusIcon className="w-3.5 h-3.5" />
          New Ticket
        </button>
      </div>

      {/* Navigation */}
      <nav className="flex-1 px-3 py-1 space-y-5 overflow-y-auto">
        <div>
          <p className="px-2.5 mb-1.5 font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
            Workspace
          </p>
          <ul className="space-y-0.5">
            {navItems
              .filter((item) => item.roles.includes(role))
              .map((item) => (
                <li key={item.page}>
                  <a
                    href="#"
                    onClick={(e) => {
                      e.preventDefault();
                      setPage(item.page);
                    }}
                    className={linkClass(currentPage === item.page)}
                  >
                    <item.icon className="w-4 h-4 shrink-0 opacity-75" />
                    <span className="flex-1 truncate">
                      {item.page === 'tickets' && role === 'staff' ? 'My Requests' : item.name}
                    </span>
                    {item.page === 'tickets' && (
                      <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-white dark:bg-[#1C1C21] border border-[#E6E5E0] dark:border-[#2C2C33] text-[#52525B] dark:text-[#D4D4D8]">
                        {role === 'admin' ? unassignedCount : staffActiveCount}
                      </span>
                    )}
                  </a>
                </li>
              ))}
          </ul>
        </div>

        {role === 'admin' && (
          <div>
            <p className="px-2.5 mb-1.5 font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
              Operations
            </p>
            <ul className="space-y-0.5">
              {adminNavItems.map((item) => (
                <li key={item.page}>
                  <a
                    href="#"
                    onClick={(e) => {
                      e.preventDefault();
                      setPage(item.page);
                    }}
                    className={linkClass(currentPage === item.page)}
                  >
                    <item.icon className="w-4 h-4 shrink-0 opacity-75" />
                    <span className="truncate">{item.name}</span>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div>
          <p className="px-2.5 mb-1.5 font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
            System
          </p>
          <ul className="space-y-0.5">
            <li>
              <a
                href="#"
                onClick={(e) => {
                  e.preventDefault();
                  setPage('settings');
                }}
                className={linkClass(currentPage === 'settings')}
              >
                <Cog8ToothIcon className="w-4 h-4 shrink-0 opacity-75" />
                <span>Settings</span>
              </a>
            </li>
          </ul>
        </div>
      </nav>

      {/* Bottom Status */}
      <div className="p-3 border-t border-[#E6E5E0] dark:border-[#26262B]">
        {onRoleToggle ? (
          <button
            type="button"
            onClick={onRoleToggle}
            className="w-full flex items-center justify-between px-2.5 py-1.5 bg-white dark:bg-[#16161A] border border-[#E6E5E0] dark:border-[#26262B] hover:border-[#111113] rounded-md transition-colors text-xs"
          >
            <span className="flex items-center gap-2 font-medium text-[#27272A] dark:text-[#E4E4E7] capitalize">
              <span
                className={`w-1.5 h-1.5 rounded-full ${role === 'admin' ? 'bg-amber-500' : 'bg-emerald-500'}`}
              />
              {role} view
            </span>
            <span className="font-mono text-[10px] text-[#71717A]">Switch</span>
          </button>
        ) : (
          <div className="w-full flex items-center justify-between px-2.5 py-1.5 bg-white dark:bg-[#16161A] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-xs">
            <span className="flex items-center gap-2 font-medium text-[#27272A] dark:text-[#E4E4E7]">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
              {isCloudMode ? 'Live sync' : 'Local'}
            </span>
            <span className="font-mono text-[10px] uppercase text-[#71717A]">
              {serverRole ? serverRole.replace('_', ' ') : role}
            </span>
          </div>
        )}
      </div>
    </aside>
  );
};

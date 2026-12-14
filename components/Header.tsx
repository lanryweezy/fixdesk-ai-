import React, { useState } from 'react';
import { IdentificationIcon } from './icons/Icons';

interface HeaderProps {
  role: 'staff' | 'admin';
  serverRole?: 'end_user' | 'technician' | 'org_admin';
  userName: string;
  userAvatar: string;
  activeWorkspaceId?: string;
  onWorkspaceChange?: (id: string) => void;
  organizationName?: string;
  onSignOut?: () => void;
  onOpenCommandPalette?: () => void;
}

const DEFAULT_WORKSPACES = [
  { id: 'DEFAULT', label: 'Default Workspace' },
  { id: 'ACME_CORP', label: 'ACME Corp' },
  { id: 'GLOBEX', label: 'Globex Corporation' },
  { id: 'STARK_IND', label: 'Stark Industries' },
];

export const Header: React.FC<HeaderProps> = ({
  role,
  serverRole,
  userName,
  userAvatar,
  activeWorkspaceId = 'DEFAULT',
  onWorkspaceChange,
  organizationName,
  onSignOut,
  onOpenCommandPalette,
}) => {
  const consoleTitle =
    serverRole === 'org_admin'
      ? 'Org Admin Console'
      : serverRole === 'technician'
      ? 'IT Engineer Workbench'
      : role === 'admin'
      ? 'Admin Console'
      : 'Employee Self-Service';
  const roleSubtitle =
    serverRole === 'org_admin'
      ? 'Org Admin'
      : serverRole === 'technician'
      ? 'IT Engineer'
      : role === 'admin'
      ? 'IT Engineer'
      : 'Employee';
  const [isJoinModalOpen, setIsJoinModalOpen] = useState(false);
  const [joinCode, setJoinCode] = useState('');

  const handleJoinWorkspace = () => {
    if (joinCode.trim() && onWorkspaceChange) {
      onWorkspaceChange(joinCode.toUpperCase().trim());
      setIsJoinModalOpen(false);
      setJoinCode('');
    }
  };

  const hasCustomWorkspace = !DEFAULT_WORKSPACES.some((w) => w.id === activeWorkspaceId);

  return (
    <header className="h-14 shrink-0 bg-[#FAF9F7] dark:bg-[#0B0B0D] border-b border-[#E6E5E0] dark:border-[#26262B] px-6 flex items-center justify-between">
      <div className="flex items-center gap-3">
        <span className="font-mono text-[11px] uppercase tracking-wider px-2 py-0.5 rounded border border-[#DFDFDA] dark:border-[#26262B] bg-white dark:bg-[#131316] text-[#52525B] dark:text-[#A1A1AA]">
          {consoleTitle}
        </span>

        {organizationName && !onWorkspaceChange && (
          <span className="text-xs font-medium text-[#52525B] dark:text-[#A1A1AA]">
            / <span className="text-[#111113] dark:text-white font-semibold">{organizationName}</span>
          </span>
        )}

        {onWorkspaceChange && (
          <div className="flex items-center gap-2">
            <select
              value={activeWorkspaceId}
              onChange={(e) => onWorkspaceChange(e.target.value)}
              className="bg-transparent border-none text-xs font-medium text-[#52525B] dark:text-[#A1A1AA] hover:text-[#111113] outline-none cursor-pointer"
            >
              {DEFAULT_WORKSPACES.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.label}
                </option>
              ))}
              {hasCustomWorkspace && <option value={activeWorkspaceId}>{activeWorkspaceId}</option>}
            </select>
            <button
              type="button"
              onClick={() => setIsJoinModalOpen(true)}
              className="flex items-center gap-1 font-mono text-[10px] uppercase text-[#52525B] hover:text-[#111113] border border-[#E6E5E0] px-1.5 py-0.5 rounded bg-white"
            >
              <IdentificationIcon className="w-3 h-3" />
              Join
            </button>
          </div>
        )}
      </div>

      <div className="flex items-center gap-3">
        {onOpenCommandPalette && (
          <button
            type="button"
            onClick={onOpenCommandPalette}
            className="hidden md:inline-flex items-center gap-2 px-2.5 py-1 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-xs text-[#71717A] hover:text-[#111113] dark:hover:text-white transition-colors"
            title="Open quick command palette (Ctrl+K)"
          >
            <span>Quick jump</span>
            <kbd className="font-mono text-[10px] px-1 py-0.5 rounded bg-[#FAF9F7] dark:bg-[#1D1D21] border border-[#E6E5E0] dark:border-[#2E2E35]">
              Ctrl K
            </kbd>
          </button>
        )}
        <div className="text-right hidden sm:block">
          <p className="text-xs font-semibold text-[#111113] dark:text-white leading-tight">
            {userName}
          </p>
          <p className="font-mono text-[10px] text-[#71717A] leading-tight">
            {roleSubtitle}
          </p>
        </div>
        <div className="h-7 w-7 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] flex items-center justify-center font-mono text-[11px] font-semibold">
          {userAvatar}
        </div>
        {onSignOut && (
          <button
            type="button"
            onClick={onSignOut}
            className="px-2.5 py-1 text-xs font-medium text-[#52525B] dark:text-[#A1A1AA] hover:text-[#111113] dark:hover:text-white border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] rounded-md transition-colors"
          >
            Sign out
          </button>
        )}
      </div>

      {isJoinModalOpen && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-[100] p-4">
          <div className="bg-white dark:bg-[#131316] rounded-lg p-6 w-full max-w-sm border border-[#E6E5E0] dark:border-[#26262B]">
            <h3 className="text-base font-semibold text-[#111113] dark:text-white">
              Switch Local Workspace
            </h3>
            <p className="text-xs text-[#71717A] mt-1 mb-4">
              Enter a workspace identifier to isolate local tickets and solutions.
            </p>
            <input
              autoFocus
              type="text"
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value)}
              placeholder="COMPANY_XYZ"
              className="w-full px-3 py-2 bg-[#FAF9F7] dark:bg-[#0B0B0D] border border-[#DFDFDA] dark:border-[#26262B] rounded-md text-xs font-mono outline-none focus:border-[#111113] mb-4"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsJoinModalOpen(false)}
                className="px-3 py-1.5 text-xs font-medium text-[#52525B] border border-[#E6E5E0] rounded-md"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleJoinWorkspace}
                disabled={!joinCode.trim()}
                className="px-3 py-1.5 text-xs font-medium bg-[#111113] text-white rounded-md disabled:opacity-50"
              >
                Switch
              </button>
            </div>
          </div>
        </div>
      )}
    </header>
  );
};

import React, { useState, useEffect, useMemo } from 'react';
import { Card } from './common/Card';
import { useToast } from '../services/ToastContext';
import { backend, getActiveApiClient } from '../services/backend';
import {
  DocumentArrowDownIcon,
  ArrowPathIcon,
  SpinnerIcon,
} from './icons/Icons';

interface SecurityAuditCenterProps {
  allowedCommands?: string[];
}

export const SecurityAuditCenter: React.FC<SecurityAuditCenterProps> = ({
  allowedCommands = [],
}) => {
  const { addToast } = useToast();
  const [logs, setLogs] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [filterOutcome, setFilterOutcome] = useState<'All' | 'Success' | 'Failure' | 'Blocked'>(
    'All'
  );
  // SOC 2 Enterprise Controls & Encrypted Backups
  const [chainStatus, setChainStatus] = useState<{ valid: boolean; checkedCount: number } | null>(null);
  const [totpEnabled, setTotpEnabled] = useState(false);
  const [totpSetup, setTotpSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [totpCodeInput, setTotpCodeInput] = useState('');
  const [ipAllowlistInput, setIpAllowlistInput] = useState('');
  const [backups, setBackups] = useState<Array<{ filename: string; sizeBytes: number; createdAt: string }>>([]);
  const [dbStatus, setDbStatus] = useState<{ activeEngine: string; recommendedMode: string } | null>(null);
  const [isCreatingBackup, setIsCreatingBackup] = useState(false);

  const loadSoc2State = async () => {
    const client = getActiveApiClient();
    if (!client) return;
    const [chain, sec, bks, db] = await Promise.all([
      client.verifyAuditChain().catch(() => null),
      client.getSecurityControls().catch(() => null),
      client.listEncryptedBackups().catch(() => []),
      client.getDbStatus().catch(() => null),
    ]);
    if (chain) setChainStatus(chain);
    if (sec) {
      setTotpEnabled(Boolean(sec.totpEnabled));
      setIpAllowlistInput((sec.ipAllowlist || []).join(', '));
    }
    setBackups(bks || []);
    if (db) setDbStatus(db);
  };

  useEffect(() => {
    void fetchLogs();
    void loadSoc2State();
  }, []);

  const fetchLogs = async () => {
    setIsLoading(true);
    try {
      const fetched = await backend.getAuditLogs();
      setLogs(fetched);
    } catch {
      addToast('Failed to load audit logs', 'error');
    } finally {
      setIsLoading(false);
    }
  };

  const filteredLogs = useMemo(() => {
    return logs.filter((log) => {
      const matchesSearch =
        (log.command || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
        (log.user || '').toLowerCase().includes(searchTerm.toLowerCase());
      const matchesOutcome = filterOutcome === 'All' || log.outcome === filterOutcome;
      return matchesSearch && matchesOutcome;
    });
  }, [logs, searchTerm, filterOutcome]);

  const handleExport = async (format: 'json' | 'csv') => {
    try {
      const success = await window.electronAPI.exportAuditReport(format);
      if (success) {
        addToast(`Audit log (${format.toUpperCase()}) exported`, 'success');
        return;
      }
      // Browser fallback download
      let content = '';
      let mime = 'application/json;charset=utf-8;';
      if (format === 'json') {
        content = JSON.stringify(filteredLogs, null, 2);
      } else {
        mime = 'text/csv;charset=utf-8;';
        const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const header = ['Timestamp', 'Operator', 'Command', 'Outcome', 'Policy Note'].join(',');
        const rows = filteredLogs.map((l) =>
          [esc(l.timestamp), esc(l.user), esc(l.command), esc(l.outcome), esc(l.reason || '')].join(',')
        );
        content = [header, ...rows].join('\n');
      }
      const blob = new Blob([content], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `fixdesk-audit-log-${new Date().toISOString().split('T')[0]}.${format}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      addToast(`Audit log (${format.toUpperCase()}) downloaded`, 'success');
    } catch {
      addToast('Export failed', 'error');
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-4 border-b border-[#E6E5E0] dark:border-[#26262B]">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#111113] dark:text-[#F4F4F5]">
            Audit Log
          </h1>
          <p className="text-xs text-[#71717A] dark:text-[#A1A1AA] mt-1">
            Command execution history, allowlist policy checks, and security enforcement records.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => void handleExport('csv')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-xs font-medium text-[#111113] dark:text-[#F4F4F5] hover:bg-[#F4F3EF] dark:hover:bg-[#1D1D21] transition-colors"
          >
            <DocumentArrowDownIcon className="w-3.5 h-3.5 text-[#71717A]" />
            CSV
          </button>
          <button
            onClick={() => void handleExport('json')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium hover:opacity-90 transition-opacity"
          >
            <DocumentArrowDownIcon className="w-3.5 h-3.5" />
            JSON
          </button>
        </div>
      </div>

      {/* SOC 2 Enterprise Security Controls, Audit Hash-Chain & Encrypted Backups */}
      {backend.isCloudMode() && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                SOC 2 Security · 2FA, Sessions &amp; IP Allowlist
              </div>
              {chainStatus && (
                <span
                  className={`px-2 py-0.5 rounded font-mono text-[10px] ${
                    chainStatus.valid
                      ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                      : 'bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300'
                  }`}
                >
                  {chainStatus.valid
                    ? `SHA-256 Chain Valid (${chainStatus.checkedCount})`
                    : 'Chain Tamper Alert'}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {!totpEnabled ? (
                <button
                  type="button"
                  onClick={async () => {
                    const client = getActiveApiClient();
                    if (!client) return;
                    const res = await client.setupTotp2fa();
                    setTotpSetup(res);
                  }}
                  className="px-3 py-1.5 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium"
                >
                  Enable TOTP 2FA
                </button>
              ) : (
                <button
                  type="button"
                  onClick={async () => {
                    const client = getActiveApiClient();
                    if (!client) return;
                    await client.disableTotp2fa();
                    setTotpEnabled(false);
                    setTotpSetup(null);
                    addToast('2FA disabled', 'info');
                  }}
                  className="px-3 py-1.5 rounded-md border border-amber-400 text-amber-800 dark:text-amber-300 text-xs font-medium"
                >
                  2FA Active (Disable)
                </button>
              )}
              <button
                type="button"
                onClick={async () => {
                  const client = getActiveApiClient();
                  if (!client) return;
                  const res = await client.revokeAllSessions();
                  addToast(res.message, 'info');
                }}
                className="px-3 py-1.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] text-xs font-medium text-[#111113] dark:text-[#F4F4F5]"
              >
                Sign Out All Devices
              </button>
              <button
                type="button"
                onClick={async () => {
                  const client = getActiveApiClient();
                  if (!client) return;
                  const c = await client.verifyAuditChain();
                  setChainStatus(c);
                  addToast(
                    c.valid
                      ? `Verified ${c.checkedCount} SHA-256 hash-chained audit entries`
                      : `Audit integrity warning at ${c.brokenEntryId}`,
                    c.valid ? 'success' : 'error'
                  );
                }}
                className="px-3 py-1.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] text-xs text-[#52525B] dark:text-[#A1A1AA]"
              >
                Verify Hash Chain
              </button>
            </div>

            {totpSetup && !totpEnabled && (
              <div className="p-3 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] space-y-2 text-xs">
                <div className="font-mono text-[11px] break-all">
                  Authenticator Secret: <strong>{totpSetup.secret}</strong>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    maxLength={6}
                    value={totpCodeInput}
                    onChange={(e) => setTotpCodeInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="Enter 6-digit code"
                    className="flex-1 px-2.5 py-1 text-xs font-mono rounded border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316]"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      const client = getActiveApiClient();
                      if (!client) return;
                      try {
                        await client.verifyTotp2fa(totpCodeInput);
                        setTotpEnabled(true);
                        setTotpSetup(null);
                        setTotpCodeInput('');
                        addToast('TOTP 2FA enabled for your account', 'success');
                      } catch (err) {
                        addToast((err as Error).message, 'error');
                      }
                    }}
                    className="px-3 py-1 rounded bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium"
                  >
                    Confirm 2FA
                  </button>
                </div>
              </div>
            )}

            <div className="flex gap-2 pt-1">
              <input
                type="text"
                value={ipAllowlistInput}
                onChange={(e) => setIpAllowlistInput(e.target.value)}
                placeholder="IP allowlist (comma-separated, blank = any IP)"
                className="flex-1 px-2.5 py-1.5 text-xs font-mono rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B]"
              />
              <button
                type="button"
                onClick={async () => {
                  const client = getActiveApiClient();
                  if (!client) return;
                  try {
                    await client.updateSecurityControls({
                      ipAllowlist: ipAllowlistInput
                        .split(',')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    });
                    addToast('IP allowlist policy updated', 'success');
                  } catch (err) {
                    addToast((err as Error).message, 'error');
                  }
                }}
                className="px-3 py-1.5 rounded border border-[#E6E5E0] dark:border-[#26262B] text-xs font-medium"
              >
                Save IPs
              </button>
            </div>
          </Card>

          <Card className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                Encrypted AES-256-GCM Backups &amp; Database Engine
              </div>
              <button
                type="button"
                disabled={isCreatingBackup}
                onClick={async () => {
                  const client = getActiveApiClient();
                  if (!client) return;
                  setIsCreatingBackup(true);
                  try {
                    const bk = await client.createEncryptedBackup();
                    setBackups((prev) => [bk, ...prev]);
                    addToast(`Encrypted snapshot created: ${bk.filename}`, 'success');
                  } catch (err) {
                    addToast((err as Error).message, 'error');
                  } finally {
                    setIsCreatingBackup(false);
                  }
                }}
                className="px-3 py-1 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium disabled:opacity-40"
              >
                {isCreatingBackup ? 'Encrypting...' : 'Create Encrypted Backup'}
              </button>
            </div>
            {dbStatus && (
              <div className="text-[11px] font-mono text-[#52525B] dark:text-[#A1A1AA]">
                Engine: <strong>{dbStatus.activeEngine}</strong> · {dbStatus.recommendedMode}
              </div>
            )}
            <div className="space-y-1 max-h-24 overflow-y-auto">
              {backups.length === 0 ? (
                <div className="text-xs text-[#71717A]">
                  No local encrypted `.fxbackup` snapshots yet. Click &ldquo;Create Encrypted Backup&rdquo; or enable Litestream R2 replication.
                </div>
              ) : (
                backups.slice(0, 5).map((b) => (
                  <div
                    key={b.filename}
                    className="px-2.5 py-1 rounded bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] flex items-center justify-between font-mono text-[10px]"
                  >
                    <span className="truncate">{b.filename}</span>
                    <span className="text-[#71717A] shrink-0">
                      {(b.sizeBytes / 1024).toFixed(1)} KB
                    </span>
                  </div>
                ))
              )}
            </div>
          </Card>
        </div>
      )}

      {/* Joined 3-Column Metrics Bar */}
      <div className="rounded-lg border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[#E6E5E0] dark:divide-[#26262B]">
        <div className="p-4">
          <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
            Audited Events
          </div>
          <div className="mt-1 text-xl font-semibold text-[#111113] dark:text-white tabular-nums">
            {logs.length}
          </div>
        </div>
        <div className="p-4">
          <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
            Policy Blocks
          </div>
          <div className="mt-1 text-xl font-semibold text-[#111113] dark:text-white tabular-nums">
            {logs.filter((l) => l.outcome === 'Blocked').length}
          </div>
        </div>
        <div className="p-4">
          <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
            Allowlisted Commands
          </div>
          <div className="mt-1 text-xl font-semibold text-[#111113] dark:text-white tabular-nums">
            {allowedCommands.length}
          </div>
        </div>
      </div>

      {/* Log Table */}
      <Card className="p-0 overflow-hidden">
        <div className="px-4 py-3 border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A] flex flex-wrap items-center gap-2.5">
          <input
            type="text"
            placeholder="Filter by command or operator..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="flex-1 min-w-[200px] px-3 py-1.5 text-xs bg-white dark:bg-[#131316] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] placeholder-[#71717A] outline-none focus:border-[#111113] dark:focus:border-white"
          />
          <select
            value={filterOutcome}
            onChange={(e) => setFilterOutcome(e.target.value as any)}
            className="px-2.5 py-1.5 text-xs bg-white dark:bg-[#131316] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#3F3F46] dark:text-[#D4D4D8] outline-none"
          >
            <option value="All">Outcome: All</option>
            <option value="Success">Success</option>
            <option value="Failure">Failure</option>
            <option value="Blocked">Blocked</option>
          </select>
          <button
            onClick={() => void fetchLogs()}
            className="p-1.5 text-[#71717A] hover:text-[#111113] dark:hover:text-white rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316]"
            aria-label="Refresh logs"
          >
            <ArrowPathIcon className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E6E5E0] dark:border-[#26262B] text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                <th className="px-4 py-2.5">Timestamp</th>
                <th className="px-4 py-2.5">Operator</th>
                <th className="px-4 py-2.5">Command</th>
                <th className="px-4 py-2.5">Outcome</th>
                <th className="px-4 py-2.5">Policy Note</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E6E5E0] dark:divide-[#26262B]">
              {isLoading ? (
                <tr>
                  <td colSpan={5} className="px-4 py-14 text-center">
                    <SpinnerIcon className="w-5 h-5 text-[#71717A] mx-auto" />
                  </td>
                </tr>
              ) : filteredLogs.length > 0 ? (
                filteredLogs.map((log) => (
                  <tr
                    key={log.id}
                    className="hover:bg-[#FAF9F7] dark:hover:bg-[#18181C] transition-colors"
                  >
                    <td className="px-4 py-3 font-mono text-[11px] text-[#71717A] whitespace-nowrap tabular-nums">
                      {new Date(log.timestamp).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-xs font-medium text-[#111113] dark:text-[#F4F4F5] whitespace-nowrap">
                      {log.user}
                    </td>
                    <td className="px-4 py-3 max-w-xs">
                      <code className="text-[11px] font-mono bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] px-1.5 py-0.5 rounded text-[#3F3F46] dark:text-[#D4D4D8] break-all">
                        {log.command}
                      </code>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5 text-xs text-[#3F3F46] dark:text-[#D4D4D8]">
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            log.outcome === 'Success'
                              ? 'bg-emerald-600'
                              : log.outcome === 'Blocked'
                              ? 'bg-red-600'
                              : 'bg-amber-500'
                          }`}
                        />
                        {log.outcome}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-[#71717A] max-w-[220px] truncate">
                      {log.reason || (log.outcome === 'Success' ? 'Allowed by policy' : '-')}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={5} className="px-4 py-14 text-center text-xs text-[#71717A]">
                    No audit records found matching your criteria.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Quiet Execution Policy Footer */}
      <div className="rounded-lg border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="text-xs font-semibold text-[#111113] dark:text-[#F4F4F5]">
            Execution Guard Policy
          </div>
          <p className="text-xs text-[#71717A] mt-0.5">
            Diagnostic commands run without shell interpolation against an OS-specific allowlist with automatic PII redaction.
          </p>
        </div>
        <div className="flex items-center gap-4 text-[11px] font-mono text-[#71717A] shrink-0">
          <span>RETENTION: 1,000</span>
          <span>PII REDACTION: ON</span>
        </div>
      </div>
    </div>
  );
};

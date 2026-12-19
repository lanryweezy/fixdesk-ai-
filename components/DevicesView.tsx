import React, { useState, useEffect, useCallback } from 'react';
import { Card } from './common/Card';
import {
  ComputerDesktopIcon,
  ArrowPathIcon,
  SpinnerIcon,
  PlayIcon,
  VideoCameraIcon,
} from './icons/Icons';
import { useToast } from '../services/ToastContext';
import type {
  FixDeskApiClient,
  ManagedDevice,
  DeviceCommandRecord,
} from '../services/apiClient';

interface DevicesViewProps {
  apiClient: FixDeskApiClient | null;
  enrollmentToken?: string;
  onStartRemoteForDevice?: (device: ManagedDevice) => void;
}

const GROUPS = ['All', 'General', 'Engineering', 'Finance', 'Remote', 'Servers'];

export const DevicesView: React.FC<DevicesViewProps> = ({
  apiClient,
  enrollmentToken,
  onStartRemoteForDevice,
}) => {
  const { addToast } = useToast();
  const [devices, setDevices] = useState<ManagedDevice[]>([]);
  const [selectedDevice, setSelectedDevice] = useState<ManagedDevice | null>(null);
  const [commands, setCommands] = useState<DeviceCommandRecord[]>([]);
  const [playbooks, setPlaybooks] = useState<
    Array<{ id: string; name: string; category: string; description: string; risk: string }>
  >([]);
  const [commandInput, setCommandInput] = useState('');
  const [groupFilter, setGroupFilter] = useState<string>('All');
  const [batchPlaybookId, setBatchPlaybookId] = useState<string>('pb-patch-audit');
  const [isLoading, setIsLoading] = useState(true);
  const [isQueuing, setIsQueuing] = useState(false);
  const [showInstallCmd, setShowInstallCmd] = useState(false);

  // Enterprise RMM tabs: Overview/Playbooks, Live Terminal, Patch Management, AI Computer-Use 7.0
  const [inspectorTab, setInspectorTab] = useState<'overview' | 'terminal' | 'patches' | 'computer_use'>('overview');
  const [cuGoal, setCuGoal] = useState('Fix Outlook stuck in Work Offline mode');
  const [isRunningCu, setIsRunningCu] = useState(false);
  const [cuRunResult, setCuRunResult] = useState<{
    subTasks: Array<{ id: string; title: string; checkpoint: string }>;
    plannedSteps: Array<{
      step: number;
      action: string;
      targetLabel?: string;
      riskLevel: string;
      providerUsed: string;
      reasoning: string;
    }>;
    queuedPlaybooks: Array<{ playbookId: string; commandCount: number }>;
  } | null>(null);
  const [terminalLines, setTerminalLines] = useState<Array<{ kind: 'in' | 'out' | 'err'; text: string }>>([]);
  const [terminalInput, setTerminalInput] = useState('');
  const [terminalHistory, setTerminalHistory] = useState<string[]>([]);
  const [historyCursor, setHistoryCursor] = useState(-1);
  const [devicePatches, setDevicePatches] = useState<
    Array<{
      id: string;
      packageId: string;
      name: string;
      currentVersion: string;
      availableVersion: string;
      severity: 'critical' | 'important' | 'moderate' | 'low';
      source: string;
      status: string;
    }>
  >([]);
  const [patchSummary, setPatchSummary] = useState<{
    totalDevices: number;
    compliancePercent: number;
    totalPendingPatches: number;
    criticalCount: number;
  } | null>(null);
  const [patchSchedules, setPatchSchedules] = useState<
    Array<{
      id: string;
      name: string;
      deviceGroup: string;
      dayOfWeek: string;
      windowStartUtc: string;
      autoApproveSeverity: string;
      rebootPolicy: string;
    }>
  >([]);
  const [newSchedName, setNewSchedName] = useState('');
  const [newSchedDay, setNewSchedDay] = useState('Sunday');
  const [newSchedTime, setNewSchedTime] = useState('02:00');

  const loadDevices = useCallback(async () => {
    if (!apiClient) {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    try {
      const list = await apiClient.listDevices();
      setDevices(list);
      if (selectedDevice) {
        const refreshed = list.find((d) => d.id === selectedDevice.id) || null;
        setSelectedDevice(refreshed);
      }
    } catch (err) {
      addToast(`Failed to load fleet devices: ${(err as Error).message}`, 'error');
    } finally {
      setIsLoading(false);
    }
  }, [apiClient, addToast]);

  const loadCommands = useCallback(
    async (deviceId: string) => {
      if (!apiClient) return;
      try {
        const history = await apiClient.listDeviceCommands(deviceId);
        setCommands(history);
      } catch {
        // Ignore transient poll errors
      }
    },
    [apiClient]
  );

  useEffect(() => {
    void loadDevices();
    if (!apiClient) return;
    apiClient.listPlaybooks().then(setPlaybooks).catch(() => {});
    apiClient.getFleetPatchSummary().then(setPatchSummary).catch(() => {});
    apiClient.listPatchSchedules().then(setPatchSchedules).catch(() => {});
    const offHeartbeat = apiClient.on('device:heartbeat', (hb) => {
      setDevices((prev) =>
        prev.map((d) =>
          d.id === hb.deviceId
            ? {
                ...d,
                cpuUsage: hb.cpuUsage,
                memUsage: hb.memUsage,
                diskUsage: hb.diskUsage,
                lastSeenAt: hb.lastSeenAt,
                online: true,
              }
            : d
        )
      );
    });
    const offResult = apiClient.on('device:command_result', (res) => {
      setCommands((prev) => prev.map((c) => (c.id === res.id ? { ...c, ...res } : c)));
      if (res.stdout) {
        setTerminalLines((prev) => [...prev, { kind: 'out', text: res.stdout }]);
      }
      if (res.stderr) {
        setTerminalLines((prev) => [...prev, { kind: 'err', text: res.stderr }]);
      }
      addToast(`Command finished: ${res.command}`, 'success');
    });
    const offPtyOut = apiClient.on('pty:output', (ev) => {
      if (ev?.data) {
        setTerminalLines((prev) => [...prev, { kind: 'out', text: String(ev.data) }]);
      }
    });
    return () => {
      offHeartbeat();
      offResult();
      offPtyOut();
    };
  }, [apiClient, loadDevices, addToast]);

  useEffect(() => {
    if (selectedDevice) {
      void loadCommands(selectedDevice.id);
      apiClient
        ?.listDevicePatches(selectedDevice.id)
        .then(setDevicePatches)
        .catch(() => setDevicePatches([]));
      setTerminalLines([
        {
          kind: 'out',
          text: `Connected audit-recorded terminal session -> ${selectedDevice.hostname} (${selectedDevice.osPlatform}, ${selectedDevice.servicePrivilege || 'Standard'})`,
        },
      ]);
    } else {
      setCommands([]);
      setDevicePatches([]);
      setTerminalLines([]);
    }
  }, [selectedDevice?.id, loadCommands, apiClient]);

  const handleToggleUnattended = async (device: ManagedDevice) => {
    if (!apiClient) return;
    try {
      const next = !device.unattendedEnabled;
      await apiClient.updateDeviceMeta(device.id, { unattendedEnabled: next });
      setDevices((prev) =>
        prev.map((d) => (d.id === device.id ? { ...d, unattendedEnabled: next } : d))
      );
      if (selectedDevice?.id === device.id) {
        setSelectedDevice((prev) => (prev ? { ...prev, unattendedEnabled: next } : null));
      }
      addToast(
        next ? `Unattended background access enabled on ${device.hostname}` : 'Unattended access disabled',
        'success'
      );
    } catch (err) {
      addToast((err as Error).message, 'error');
    }
  };

  const handleConnectUnattended = async (device: ManagedDevice) => {
    if (!apiClient) return;
    try {
      const res = await apiClient.startUnattendedSession(device.id);
      addToast(`Unattended session ${res.sessionId} triggered on ${device.hostname}`, 'success');
      onStartRemoteForDevice?.(device);
    } catch (err) {
      addToast((err as Error).message, 'error');
    }
  };

  const handleTerminalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apiClient || !selectedDevice || !terminalInput.trim()) return;
    const cmd = terminalInput.trim();
    setTerminalLines((prev) => [...prev, { kind: 'in', text: `$ ${cmd}` }]);
    setTerminalHistory((prev) => [cmd, ...prev.slice(0, 49)]);
    setHistoryCursor(-1);
    setTerminalInput('');
    try {
      // Relay over live WebSocket PTY AND queue allowlisted execution for HTTP-polling agents
      apiClient.sendRealtime('pty:input', {
        deviceId: selectedDevice.id,
        sessionId: `PTY-${selectedDevice.id}`,
        data: `${cmd}\n`,
      });
      const queued = await apiClient.queueDeviceCommand(selectedDevice.id, cmd);
      setCommands((prev) => [queued, ...prev]);
    } catch (err) {
      setTerminalLines((prev) => [...prev, { kind: 'err', text: `Error: ${(err as Error).message}` }]);
    }
  };

  const handleTriggerPatchScan = async () => {
    if (!apiClient || !selectedDevice) return;
    try {
      await apiClient.triggerPatchScan(selectedDevice.id);
      addToast(`Queued patch scan on ${selectedDevice.hostname}`, 'success');
    } catch (err) {
      addToast((err as Error).message, 'error');
    }
  };

  const handleCreatePatchSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apiClient || !newSchedName.trim()) return;
    try {
      const created = await apiClient.createPatchSchedule({
        name: newSchedName.trim(),
        deviceGroup: groupFilter,
        dayOfWeek: newSchedDay,
        windowStartUtc: newSchedTime,
        autoApproveSeverity: 'critical',
        rebootPolicy: 'if_required',
      });
      setPatchSchedules((prev) => [created, ...prev]);
      setNewSchedName('');
      addToast(`Created maintenance window "${created.name}"`, 'success');
    } catch (err) {
      addToast((err as Error).message, 'error');
    }
  };

  const handleRunPlaybook = async (playbookId: string) => {
    if (!apiClient || !selectedDevice) return;
    try {
      const res = await apiClient.runPlaybook(selectedDevice.id, playbookId);
      setCommands((prev) => [...res.queued, ...prev]);
      addToast(`Queued "${res.playbook}" (${res.queued.length} commands)`, 'success');
    } catch (err) {
      addToast((err as Error).message, 'error');
    }
  };

  const handleRunBatchPlaybook = async () => {
    if (!apiClient || !batchPlaybookId) return;
    try {
      const res = await apiClient.runBatchPlaybook({
        playbookId: batchPlaybookId,
        deviceGroup: groupFilter,
      });
      addToast(
        `Queued ${res.queuedCount} command(s) across ${res.targetCount} device(s)`,
        'success'
      );
    } catch (err) {
      addToast((err as Error).message, 'error');
    }
  };

  const handleChangeDeviceGroup = async (deviceId: string, deviceGroup: string) => {
    if (!apiClient) return;
    try {
      await apiClient.updateDeviceMeta(deviceId, { deviceGroup });
      setDevices((prev) => prev.map((d) => (d.id === deviceId ? { ...d, deviceGroup } : d)));
      if (selectedDevice?.id === deviceId) {
        setSelectedDevice((prev) => (prev ? { ...prev, deviceGroup } : null));
      }
      addToast(`Moved device to ${deviceGroup}`, 'success');
    } catch (err) {
      addToast((err as Error).message, 'error');
    }
  };

  const visibleDevices =
    groupFilter === 'All'
      ? devices
      : devices.filter((d) => (d.deviceGroup || 'General') === groupFilter);

  const handleQueueCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apiClient || !selectedDevice || !commandInput.trim()) return;
    setIsQueuing(true);
    try {
      const queued = await apiClient.queueDeviceCommand(
        selectedDevice.id,
        commandInput.trim()
      );
      setCommands((prev) => [queued, ...prev]);
      setCommandInput('');
      addToast(`Command queued for ${selectedDevice.hostname}`, 'success');
    } catch (err) {
      addToast((err as Error).message, 'error');
    } finally {
      setIsQueuing(false);
    }
  };

  if (!apiClient) {
    return (
      <div className="max-w-3xl mx-auto">
        <Card className="p-10 text-center">
          <ComputerDesktopIcon className="w-8 h-8 text-[#A1A1AA] mx-auto mb-3" />
          <h2 className="text-base font-semibold text-[#111113] dark:text-[#F4F4F5]">
            Fleet Management Requires Server Mode
          </h2>
          <p className="text-xs text-[#71717A] mt-1.5 max-w-md mx-auto leading-relaxed">
            Sign in to a FixDesk Server organization to enroll endpoints, monitor live telemetry, and run remote allowlisted diagnostics.
          </p>
        </Card>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-4 border-b border-[#E6E5E0] dark:border-[#26262B]">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl font-semibold tracking-tight text-[#111113] dark:text-[#F4F4F5]">
              Fleet Devices
            </h1>
            <span className="text-[11px] font-mono text-[#71717A] bg-[#F4F3EF] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] px-1.5 py-0.5 rounded tabular-nums">
              {devices.filter((d) => d.online).length}/{devices.length} online
            </span>
          </div>
          <p className="text-xs text-[#71717A] dark:text-[#A1A1AA] mt-1">
            Enrolled endpoints, live system metrics, batch playbooks, and remote diagnostics.
          </p>
        </div>

        <button
          onClick={() => void loadDevices()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-xs font-medium text-[#111113] dark:text-[#F4F4F5] hover:bg-[#F4F3EF] dark:hover:bg-[#1D1D21] transition-colors self-start sm:self-auto"
        >
          <ArrowPathIcon className={`w-3.5 h-3.5 text-[#71717A] ${isLoading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Enrollment Token Strip */}
      {enrollmentToken && (
        <div className="rounded-lg border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] px-4 py-3 space-y-3">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div>
              <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                Agent Enrollment Token
              </div>
              <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] mt-0.5">
                Deploy via GPO, Intune, Jamf, or the headless Rust agent binary (~817 KB) to register endpoints.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0 flex-wrap">
              <code className="px-2.5 py-1 bg-[#FAF9F7] dark:bg-[#18181B] rounded text-[11px] font-mono text-[#111113] dark:text-[#F4F4F5] border border-[#E6E5E0] dark:border-[#26262B]">
                {enrollmentToken}
              </code>
              <button
                onClick={() => {
                  navigator.clipboard.writeText(enrollmentToken);
                  addToast('Enrollment token copied', 'success');
                }}
                className="px-2.5 py-1 bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium rounded hover:opacity-90 transition-opacity"
              >
                Copy
              </button>
              <button
                type="button"
                onClick={() => setShowInstallCmd((v) => !v)}
                className="px-2.5 py-1 rounded border border-[#E6E5E0] dark:border-[#26262B] text-xs font-medium text-[#3F3F46] dark:text-[#D4D4D8] hover:bg-[#FAF9F7] dark:hover:bg-[#1D1D21]"
              >
                {showInstallCmd ? 'Hide CLI' : 'Agent CLI'}
              </button>
            </div>
          </div>

          {showInstallCmd && (
            <div className="p-3 rounded-md bg-[#0E0E11] border border-[#26262B] text-[#E4E4E7] font-mono text-[11px] space-y-2">
              <div className="text-[#71717A]"># Windows (PowerShell / Intune)</div>
              <div className="break-all">
                .\fixdesk-agent.exe --enroll --server &quot;{apiClient.getServerUrl()}&quot; --token &quot;{enrollmentToken}&quot;
              </div>
              <div className="text-[#71717A] pt-1"># macOS / Linux (Jamf / systemd)</div>
              <div className="break-all">
                ./fixdesk-agent --enroll --server &quot;{apiClient.getServerUrl()}&quot; --token &quot;{enrollmentToken}&quot;
              </div>
            </div>
          )}
        </div>
      )}

      {isLoading ? (
        <div className="flex justify-center py-16">
          <SpinnerIcon className="w-6 h-6 text-[#71717A]" />
        </div>
      ) : devices.length === 0 ? (
        <Card className="p-12 text-center border-dashed">
          <ComputerDesktopIcon className="w-8 h-8 text-[#A1A1AA] mx-auto mb-2.5" />
          <h3 className="text-sm font-semibold text-[#111113] dark:text-[#F4F4F5]">
            No devices enrolled yet
          </h3>
          <p className="text-xs text-[#71717A] mt-1">
            Run <code className="font-mono">fixdesk-agent</code> or POST to{' '}
            <code className="font-mono">/api/devices/enroll</code> with your token.
          </p>
        </Card>
      ) : (
        <>
          {/* Group Filter & Batch Playbook Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex flex-wrap p-0.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#F4F3EF] dark:bg-[#18181B]">
              {GROUPS.map((grp) => (
                <button
                  key={grp}
                  type="button"
                  onClick={() => setGroupFilter(grp)}
                  className={`px-2.5 py-1 rounded text-xs transition-colors ${
                    groupFilter === grp
                      ? 'bg-white dark:bg-[#27272A] text-[#111113] dark:text-white font-medium border border-[#E6E5E0] dark:border-[#323238]'
                      : 'text-[#71717A] dark:text-[#A1A1AA] hover:text-[#111113] dark:hover:text-white border border-transparent'
                  }`}
                >
                  {grp}
                </button>
              ))}
            </div>

            {playbooks.length > 0 && (
              <div className="flex items-center gap-2">
                <select
                  value={batchPlaybookId}
                  onChange={(e) => setBatchPlaybookId(e.target.value)}
                  className="px-2.5 py-1.5 bg-white dark:bg-[#131316] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-xs text-[#3F3F46] dark:text-[#D4D4D8] outline-none"
                >
                  {playbooks.map((pb) => (
                    <option key={pb.id} value={pb.id}>
                      {pb.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => void handleRunBatchPlaybook()}
                  className="px-3 py-1.5 bg-[#111113] dark:bg-white text-white dark:text-[#09090B] rounded-md text-xs font-medium hover:opacity-90 transition-opacity"
                >
                  Run on {groupFilter} ({visibleDevices.length})
                </button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Device List Table */}
            <div className="lg:col-span-7 rounded-lg border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] overflow-hidden divide-y divide-[#E6E5E0] dark:divide-[#26262B]">
              {visibleDevices.map((device) => {
                const isSelected = selectedDevice?.id === device.id;
                return (
                  <div
                    key={device.id}
                    onClick={() => setSelectedDevice(device)}
                    className={`px-4 py-3.5 cursor-pointer transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                      isSelected
                        ? 'bg-[#F4F3EF] dark:bg-[#1C1C21]'
                        : 'hover:bg-[#FAF9F7] dark:hover:bg-[#18181C]'
                    }`}
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <span
                        className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${
                          device.online ? 'bg-emerald-600' : 'bg-[#D4D4CE] dark:bg-[#3F3F46]'
                        }`}
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-[13px] font-medium text-[#111113] dark:text-[#F4F4F5] truncate">
                            {device.hostname}
                          </span>
                          <span className="text-[10px] font-mono text-[#71717A] bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] px-1.5 py-0.5 rounded">
                            {device.deviceGroup || 'General'}
                          </span>
                        </div>
                        <p className="text-[11px] text-[#71717A] mt-0.5 truncate">
                          {device.osDistro || device.osPlatform} {device.osRelease || ''} ·{' '}
                          {device.loggedInUser || 'Unassigned'}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <div className="flex items-center gap-2.5 text-[11px] font-mono text-[#52525B] dark:text-[#A1A1AA] tabular-nums">
                        <span>CPU {device.cpuUsage}%</span>
                        <span>RAM {device.memUsage}%</span>
                        <span>DSK {device.diskUsage}%</span>
                      </div>
                      {onStartRemoteForDevice && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onStartRemoteForDevice(device);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#E6E5E0] dark:border-[#2E2E35] bg-white dark:bg-[#1D1D21] text-[11px] font-medium text-[#111113] dark:text-[#F4F4F5] hover:border-[#111113] dark:hover:border-white transition-colors"
                        >
                          <VideoCameraIcon className="w-3.5 h-3.5 text-[#71717A]" />
                          Remote
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Right Endpoint Inspector */}
            <Card className="lg:col-span-5 p-4 flex flex-col h-[580px]">
              {selectedDevice ? (
                <>
                  <div className="pb-3 border-b border-[#E6E5E0] dark:border-[#26262B] space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h3 className="text-sm font-semibold text-[#111113] dark:text-[#F4F4F5] truncate">
                            {selectedDevice.hostname}
                          </h3>
                          <span className="px-1.5 py-0.5 rounded font-mono text-[10px] border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[#52525B] dark:text-[#A1A1AA]">
                            {selectedDevice.servicePrivilege || 'Standard'}
                          </span>
                        </div>
                        <p className="text-[11px] text-[#71717A] truncate mt-0.5">
                          {selectedDevice.cpuModel || selectedDevice.arch} ({selectedDevice.totalMemory || 'N/A'})
                        </p>
                      </div>
                      <select
                        value={selectedDevice.deviceGroup || 'General'}
                        onChange={(e) => void handleChangeDeviceGroup(selectedDevice.id, e.target.value)}
                        className="px-2 py-1 text-[11px] bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded text-[#3F3F46] dark:text-[#D4D4D8] outline-none"
                      >
                        {GROUPS.filter((g) => g !== 'All').map((g) => (
                          <option key={g} value={g}>
                            {g}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Unattended Access Bar */}
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <label className="inline-flex items-center gap-1.5 text-[11px] text-[#52525B] dark:text-[#A1A1AA] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(selectedDevice.unattendedEnabled)}
                          onChange={() => void handleToggleUnattended(selectedDevice)}
                          className="accent-[#111113]"
                        />
                        Unattended Background Access
                      </label>
                      {selectedDevice.unattendedEnabled && (
                        <button
                          type="button"
                          onClick={() => void handleConnectUnattended(selectedDevice)}
                          className="px-2.5 py-1 rounded bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-[11px] font-medium hover:opacity-90"
                        >
                          Unattended Connect
                        </button>
                      )}
                    </div>

                    {/* Inspector Mode Tabs */}
                    <div className="grid grid-cols-4 gap-1 p-0.5 rounded-md bg-[#F4F3EF] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B]">
                      {(['overview', 'computer_use', 'terminal', 'patches'] as const).map((tab) => (
                        <button
                          key={tab}
                          type="button"
                          onClick={() => setInspectorTab(tab)}
                          className={`py-1 px-1.5 rounded text-[10px] font-medium transition-colors ${
                            inspectorTab === tab
                              ? 'bg-white dark:bg-[#111113] text-[#111113] dark:text-white shadow-sm'
                              : 'text-[#71717A]'
                          }`}
                        >
                          {tab === 'overview'
                            ? 'Playbooks'
                            : tab === 'computer_use'
                            ? 'AI Control'
                            : tab === 'terminal'
                            ? 'Terminal'
                            : `Patches (${devicePatches.length})`}
                        </button>
                      ))}
                    </div>
                  </div>

                  {inspectorTab === 'computer_use' && (
                    <div className="mt-3 flex-1 overflow-y-auto space-y-3">
                      <div className="text-[11px] text-[#52525B] dark:text-[#A1A1AA]">
                        Run headless Computer-Use 7.0 planning &amp; automated OS playbook dispatch on{' '}
                        <span className="font-mono text-[#111113] dark:text-[#F4F4F5]">
                          {selectedDevice.hostname}
                        </span>
                        .
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {[
                          'Fix Outlook stuck in Work Offline mode',
                          'Reconnect WireGuard VPN client',
                          'Open Device Manager to check webcam driver',
                        ].map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => setCuGoal(preset)}
                            className="px-2 py-0.5 text-[10px] rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[#52525B] dark:text-[#A1A1AA] hover:border-[#111113] dark:hover:border-white"
                          >
                            {preset}
                          </button>
                        ))}
                      </div>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={cuGoal}
                          onChange={(e) => setCuGoal(e.target.value)}
                          placeholder="Describe multi-step desktop fix goal..."
                          className="flex-1 px-2.5 py-1.5 text-xs bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
                        />
                        <button
                          type="button"
                          disabled={isRunningCu || !cuGoal.trim()}
                          onClick={async () => {
                            if (!apiClient || !selectedDevice) return;
                            setIsRunningCu(true);
                            try {
                              const res = await apiClient.runDeviceComputerUse(
                                selectedDevice.id,
                                cuGoal.trim(),
                                4
                              );
                              setCuRunResult(res);
                              addToast(
                                `Planned ${res.plannedSteps.length} step(s), queued ${res.queuedPlaybooks.length} OS playbook(s)`,
                                'success'
                              );
                              void loadCommands(selectedDevice.id);
                            } catch (err) {
                              addToast((err as Error).message, 'error');
                            } finally {
                              setIsRunningCu(false);
                            }
                          }}
                          className="px-3 py-1.5 bg-[#111113] dark:bg-white text-white dark:text-[#09090B] rounded-md text-xs font-medium disabled:opacity-40 shrink-0"
                        >
                          {isRunningCu ? 'Planning...' : 'Run AI Plan'}
                        </button>
                      </div>

                      {cuRunResult && (
                        <div className="space-y-2.5">
                          {cuRunResult.queuedPlaybooks.length > 0 && (
                            <div className="p-2.5 rounded border border-emerald-200 dark:border-emerald-900 bg-emerald-50/50 dark:bg-emerald-950/20 text-[11px] font-mono text-emerald-800 dark:text-emerald-300">
                              Queued OS Playbooks:{' '}
                              {cuRunResult.queuedPlaybooks
                                .map((p) => `${p.playbookId} (${p.commandCount} cmds)`)
                                .join(', ')}
                            </div>
                          )}
                          <div className="space-y-1.5">
                            <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                              Planned Computer-Use Steps ({cuRunResult.plannedSteps.length})
                            </div>
                            {cuRunResult.plannedSteps.map((s) => (
                              <div
                                key={s.step}
                                className="p-2.5 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] space-y-1 text-xs"
                              >
                                <div className="flex items-center justify-between gap-2 font-mono text-[10px]">
                                  <span className="font-semibold text-[#111113] dark:text-white uppercase">
                                    Step {s.step}: {s.action}
                                  </span>
                                  <span className="text-[#71717A]">
                                    {s.riskLevel} · {s.providerUsed}
                                  </span>
                                </div>
                                {s.targetLabel && (
                                  <div className="text-[11px] font-medium text-[#111113] dark:text-[#F4F4F5]">
                                    {s.targetLabel}
                                  </div>
                                )}
                                <div className="text-[11px] text-[#52525B] dark:text-[#A1A1AA]">
                                  {s.reasoning}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {inspectorTab === 'overview' && (
                    <>
                      {playbooks.length > 0 && (
                        <div className="mt-3 flex flex-wrap gap-1.5">
                          {playbooks.map((pb) => (
                            <button
                              key={pb.id}
                              type="button"
                              onClick={() => void handleRunPlaybook(pb.id)}
                              title={pb.description}
                              className="px-2 py-1 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] hover:border-[#111113] dark:hover:border-white text-[11px] text-[#3F3F46] dark:text-[#D4D4D8] transition-colors"
                            >
                              + {pb.name}
                            </button>
                          ))}
                        </div>
                      )}

                      <form onSubmit={handleQueueCommand} className="mt-3 flex gap-2">
                        <input
                          type="text"
                          value={commandInput}
                          onChange={(e) => setCommandInput(e.target.value)}
                          placeholder={
                            selectedDevice.osPlatform === 'win32'
                              ? 'e.g. ipconfig /all'
                              : 'e.g. uptime'
                          }
                          className="flex-1 px-2.5 py-1.5 text-xs font-mono bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] text-[#111113] dark:text-[#F4F4F5] rounded-md outline-none focus:border-[#111113] dark:focus:border-white"
                        />
                        <button
                          type="submit"
                          disabled={isQueuing || !commandInput.trim()}
                          className="px-3 py-1.5 bg-[#111113] dark:bg-white text-white dark:text-[#09090B] rounded-md text-xs font-medium inline-flex items-center gap-1 disabled:opacity-40"
                        >
                          <PlayIcon className="w-3 h-3" />
                          Run
                        </button>
                      </form>

                      <div className="mt-3 flex-1 overflow-y-auto space-y-2.5">
                        {commands.length === 0 ? (
                          <div className="text-xs text-[#71717A] text-center py-10">
                            No diagnostic commands run on this endpoint yet.
                          </div>
                        ) : (
                          commands.map((cmd) => (
                            <div
                              key={cmd.id}
                              className="p-3 rounded-md bg-[#0E0E11] border border-[#26262B] text-[#E4E4E7] font-mono text-[11px] space-y-1.5"
                            >
                              <div className="flex justify-between items-center gap-2">
                                <span className="text-white truncate">$ {cmd.command}</span>
                                <span
                                  className={`text-[10px] uppercase shrink-0 ${
                                    cmd.status === 'completed'
                                      ? 'text-emerald-400'
                                      : cmd.status === 'pending'
                                      ? 'text-amber-400'
                                      : 'text-red-400'
                                  }`}
                                >
                                  {cmd.status}
                                </span>
                              </div>
                              {cmd.stdout && (
                                <pre className="whitespace-pre-wrap text-[#A1A1AA] text-[10px] max-h-32 overflow-y-auto">
                                  {cmd.stdout}
                                </pre>
                              )}
                              {cmd.stderr && (
                                <pre className="whitespace-pre-wrap text-red-400 text-[10px]">
                                  {cmd.stderr}
                                </pre>
                              )}
                            </div>
                          ))
                        )}
                      </div>
                    </>
                  )}

                  {inspectorTab === 'terminal' && (
                    <div className="mt-3 flex-1 flex flex-col min-h-0 rounded-md bg-[#09090B] border border-[#26262B] overflow-hidden">
                      <div className="px-3 py-1.5 border-b border-[#26262B] flex items-center justify-between text-[10px] font-mono text-[#71717A]">
                        <span>fixdesk@{selectedDevice.hostname} · Audit-Recorded PTY</span>
                        <button
                          type="button"
                          onClick={() => setTerminalLines([])}
                          className="hover:text-white"
                        >
                          Clear
                        </button>
                      </div>
                      <div className="flex-1 overflow-y-auto p-3 font-mono text-[11px] space-y-1.5">
                        {terminalLines.map((line, i) => (
                          <pre
                            key={i}
                            className={`whitespace-pre-wrap break-words ${
                              line.kind === 'in'
                                ? 'text-emerald-400 font-semibold'
                                : line.kind === 'err'
                                ? 'text-red-400'
                                : 'text-[#D4D4D8]'
                            }`}
                          >
                            {line.text}
                          </pre>
                        ))}
                      </div>
                      <form
                        onSubmit={handleTerminalSubmit}
                        className="border-t border-[#26262B] px-3 py-2 flex items-center gap-2 bg-[#0E0E11]"
                      >
                        <span className="font-mono text-xs text-emerald-400">$</span>
                        <input
                          type="text"
                          value={terminalInput}
                          onChange={(e) => setTerminalInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'ArrowUp' && terminalHistory.length > 0) {
                              e.preventDefault();
                              const nextIdx = Math.min(terminalHistory.length - 1, historyCursor + 1);
                              setHistoryCursor(nextIdx);
                              setTerminalInput(terminalHistory[nextIdx]);
                            } else if (e.key === 'ArrowDown') {
                              e.preventDefault();
                              const nextIdx = historyCursor - 1;
                              setHistoryCursor(nextIdx);
                              setTerminalInput(nextIdx >= 0 ? terminalHistory[nextIdx] : '');
                            }
                          }}
                          placeholder="Type allowlisted command (e.g. ipconfig /all, sc query spooler)..."
                          className="flex-1 bg-transparent font-mono text-xs text-white placeholder-[#71717A] outline-none"
                        />
                        <button
                          type="submit"
                          disabled={!terminalInput.trim()}
                          className="px-2.5 py-1 rounded bg-white text-[#09090B] font-mono text-[11px] font-medium disabled:opacity-40"
                        >
                          Send
                        </button>
                      </form>
                    </div>
                  )}

                  {inspectorTab === 'patches' && (
                    <div className="mt-3 flex-1 flex flex-col min-h-0 space-y-3 overflow-y-auto">
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-[11px] text-[#71717A] font-mono">
                          {patchSummary
                            ? `Fleet Compliance: ${patchSummary.compliancePercent}% (${patchSummary.criticalCount} critical)`
                            : 'OS & Package Patch Audit'}
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleTriggerPatchScan()}
                          className="px-2.5 py-1 rounded bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-[11px] font-medium"
                        >
                          Scan Patches Now
                        </button>
                      </div>

                      {devicePatches.length === 0 ? (
                        <div className="p-4 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-xs text-[#71717A] text-center">
                          No pending patches reported. Click &ldquo;Scan Patches Now&rdquo; to audit winget / brew / apt updates.
                        </div>
                      ) : (
                        <div className="space-y-1.5">
                          {devicePatches.map((p) => (
                            <div
                              key={p.id}
                              className="p-2.5 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] flex items-center justify-between gap-2 text-xs"
                            >
                              <div className="min-w-0">
                                <div className="font-medium text-[#111113] dark:text-[#F4F4F5] truncate">
                                  {p.name}
                                </div>
                                <div className="font-mono text-[10px] text-[#71717A]">
                                  {p.currentVersion} &rarr; {p.availableVersion} ({p.source})
                                </div>
                              </div>
                              <span
                                className={`px-1.5 py-0.5 rounded font-mono text-[10px] uppercase shrink-0 ${
                                  p.severity === 'critical'
                                    ? 'bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300'
                                    : p.severity === 'important'
                                    ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                                    : 'bg-[#E6E5E0] text-[#52525B] dark:bg-[#26262B] dark:text-[#A1A1AA]'
                                }`}
                              >
                                {p.severity}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="pt-2 border-t border-[#E6E5E0] dark:border-[#26262B] space-y-2">
                        <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                          Maintenance Windows ({patchSchedules.length})
                        </div>
                        <form onSubmit={handleCreatePatchSchedule} className="grid grid-cols-3 gap-1.5">
                          <input
                            type="text"
                            value={newSchedName}
                            onChange={(e) => setNewSchedName(e.target.value)}
                            placeholder="Window name"
                            className="col-span-3 px-2 py-1 text-xs rounded border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] outline-none"
                          />
                          <select
                            value={newSchedDay}
                            onChange={(e) => setNewSchedDay(e.target.value)}
                            className="px-2 py-1 text-xs rounded border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] outline-none"
                          >
                            {['Sunday', 'Saturday', 'Wednesday', 'Friday'].map((d) => (
                              <option key={d} value={d}>
                                {d}
                              </option>
                            ))}
                          </select>
                          <input
                            type="text"
                            value={newSchedTime}
                            onChange={(e) => setNewSchedTime(e.target.value)}
                            placeholder="02:00"
                            className="px-2 py-1 text-xs font-mono rounded border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] outline-none"
                          />
                          <button
                            type="submit"
                            disabled={!newSchedName.trim()}
                            className="px-2 py-1 rounded bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium disabled:opacity-40"
                          >
                            Schedule
                          </button>
                        </form>
                        {patchSchedules.map((s) => (
                          <div
                            key={s.id}
                            className="px-2.5 py-1.5 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] flex items-center justify-between text-[11px]"
                          >
                            <span>
                              <strong>{s.name}</strong> · {s.deviceGroup} · {s.dayOfWeek} {s.windowStartUtc} UTC
                            </span>
                            <button
                              type="button"
                              onClick={async () => {
                                await apiClient?.deletePatchSchedule(s.id);
                                setPatchSchedules((prev) => prev.filter((x) => x.id !== s.id));
                              }}
                              className="text-red-600 hover:underline text-[10px]"
                            >
                              Remove
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="flex-1 flex items-center justify-center text-center text-xs text-[#71717A] px-6">
                  Select an endpoint from the fleet list to inspect hardware details, open Live Terminal, manage patches, or start unattended remote access.
                </div>
              )}
            </Card>
          </div>
        </>
      )}
    </div>
  );
};

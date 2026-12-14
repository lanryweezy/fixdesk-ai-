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
      addToast(`Command finished: ${res.command}`, 'success');
    });
    return () => {
      offHeartbeat();
      offResult();
    };
  }, [apiClient, loadDevices, addToast]);

  useEffect(() => {
    if (selectedDevice) {
      void loadCommands(selectedDevice.id);
    } else {
      setCommands([]);
    }
  }, [selectedDevice?.id, loadCommands]);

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
            <Card className="lg:col-span-5 p-4 flex flex-col h-[520px]">
              {selectedDevice ? (
                <>
                  <div className="pb-3 border-b border-[#E6E5E0] dark:border-[#26262B] flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold text-[#111113] dark:text-[#F4F4F5] truncate">
                        {selectedDevice.hostname}
                      </h3>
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
              ) : (
                <div className="flex-1 flex items-center justify-center text-center text-xs text-[#71717A] px-6">
                  Select an endpoint from the fleet list to inspect hardware details and queue allowlisted commands.
                </div>
              )}
            </Card>
          </div>
        </>
      )}
    </div>
  );
};

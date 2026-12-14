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
      setCommands((prev) =>
        prev.map((c) => (c.id === res.id ? { ...c, ...res } : c))
      );
      addToast(`Command finished on device: ${res.command}`, 'success');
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
      addToast(`Queued playbook "${res.playbook}" (${res.queued.length} commands)`, 'success');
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
        `Queued ${res.queuedCount} command(s) across ${res.targetCount} device(s) in "${groupFilter}"`,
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
      addToast(`Diagnostic command queued for ${selectedDevice.hostname}`, 'success');
    } catch (err) {
      addToast((err as Error).message, 'error');
    } finally {
      setIsQueuing(false);
    }
  };

  if (!apiClient) {
    return (
      <Card className="p-8 text-center">
        <ComputerDesktopIcon className="w-12 h-12 text-slate-300 mx-auto mb-3" />
        <h2 className="text-xl font-bold text-slate-800 dark:text-slate-100">
          Fleet Management Requires Server Mode
        </h2>
        <p className="text-sm text-slate-500 mt-2 max-w-md mx-auto">
          Sign in to a FixDesk Server organization to enroll employee laptops, monitor live telemetry, and run remote allowlisted diagnostics.
        </p>
      </Card>
    );
  }

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
          <h1 className="text-3xl font-black text-slate-800 dark:text-white tracking-tight">
            Managed Fleet Devices
          </h1>
          <p className="text-slate-500 dark:text-slate-400 text-sm">
            Real-time endpoint inventory, health metrics, and remote diagnostic command queue.
          </p>
        </div>
        <button
          onClick={() => void loadDevices()}
          className="flex items-center gap-2 px-4 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-700 dark:text-slate-200 hover:border-brand-primary transition-all"
        >
          <ArrowPathIcon className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
          Refresh Fleet
        </button>
      </div>

      {enrollmentToken && (
        <Card className="p-4 bg-indigo-50/60 dark:bg-brand-primary/10 border-brand-primary/20">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div>
              <p className="text-xs font-bold text-brand-primary uppercase tracking-wider">
                Organization Agent Enrollment Token
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                Deploy this token via GPO/Intune/Jamf or enter it in the FixDesk desktop agent Settings to register laptops.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <code className="px-3 py-1.5 bg-white dark:bg-slate-900 rounded-lg text-xs font-mono border border-slate-200 dark:border-slate-700">
                {enrollmentToken}
              </code>
              <button
                onClick={() => {
                  navigator.clipboard.writeText(enrollmentToken);
                  addToast('Enrollment token copied', 'success');
                }}
                className="px-3 py-1.5 bg-brand-primary text-white text-xs font-bold rounded-lg hover:opacity-90"
              >
                Copy
              </button>
            </div>
          </div>
        </Card>
      )}

      {isLoading ? (
        <div className="flex justify-center py-16">
          <SpinnerIcon className="w-8 h-8 text-brand-primary animate-spin" />
        </div>
      ) : devices.length === 0 ? (
        <Card className="p-12 text-center border-dashed">
          <ComputerDesktopIcon className="w-10 h-10 text-slate-300 mx-auto mb-3" />
          <h3 className="font-bold text-slate-700 dark:text-slate-200">No Devices Enrolled Yet</h3>
          <p className="text-xs text-slate-500 mt-1">
            Enroll an endpoint using the FixDesk desktop app or POST to <code className="font-mono">/api/devices/enroll</code>.
          </p>
        </Card>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1.5 flex-wrap">
              {['All', 'General', 'Engineering', 'Finance', 'Remote', 'Servers'].map((grp) => (
                <button
                  key={grp}
                  type="button"
                  onClick={() => setGroupFilter(grp)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                    groupFilter === grp
                      ? 'bg-brand-primary text-white'
                      : 'bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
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
                  className="px-2.5 py-1.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-semibold"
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
                  className="px-3 py-1.5 bg-slate-900 text-white rounded-lg text-xs font-bold hover:bg-slate-800"
                >
                  Run on {groupFilter} ({visibleDevices.length})
                </button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-3">
            {visibleDevices.map((device) => (
              <Card
                key={device.id}
                onClick={() => setSelectedDevice(device)}
                className={`p-4 cursor-pointer transition-all border ${
                  selectedDevice?.id === device.id
                    ? 'border-brand-primary ring-2 ring-brand-primary/20'
                    : 'border-slate-200 dark:border-slate-700 hover:border-brand-primary/50'
                }`}
              >
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div
                      className={`w-2.5 h-2.5 rounded-full ${
                        device.online ? 'bg-emerald-500' : 'bg-slate-300'
                      }`}
                    />
                    <div>
                      <p className="font-bold text-slate-800 dark:text-slate-100">
                        {device.hostname}
                      </p>
                      <p className="text-xs text-slate-500">
                        {device.osDistro || device.osPlatform} {device.osRelease || ''} - User:{' '}
                        {device.loggedInUser || 'Unknown'} - Group:{' '}
                        <span className="font-semibold text-slate-700 dark:text-slate-300">
                          {device.deviceGroup || 'General'}
                        </span>
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-4 text-xs font-mono">
                    <span>CPU {device.cpuUsage}%</span>
                    <span>RAM {device.memUsage}%</span>
                    <span>Disk {device.diskUsage}%</span>
                    {onStartRemoteForDevice && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onStartRemoteForDevice(device);
                        }}
                        className="flex items-center gap-1 px-2.5 py-1 bg-brand-primary text-white rounded-lg text-[11px] font-sans font-bold hover:opacity-90"
                      >
                        <VideoCameraIcon className="w-3.5 h-3.5" />
                        Remote
                      </button>
                    )}
                  </div>
                </div>
              </Card>
            ))}
          </div>

          <Card className="p-5 flex flex-col h-[520px]">
            {selectedDevice ? (
              <>
                <div className="pb-3 border-b border-slate-200 dark:border-slate-700 flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-bold text-slate-800 dark:text-slate-100">
                      {selectedDevice.hostname}
                    </h3>
                    <p className="text-xs text-slate-500">
                      {selectedDevice.cpuModel || selectedDevice.arch} ({selectedDevice.totalMemory || 'N/A'})
                    </p>
                  </div>
                  <select
                    value={selectedDevice.deviceGroup || 'General'}
                    onChange={(e) => void handleChangeDeviceGroup(selectedDevice.id, e.target.value)}
                    className="px-2 py-1 text-[11px] font-bold bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg"
                  >
                    {['General', 'Engineering', 'Finance', 'Remote', 'Servers'].map((g) => (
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
                        className="px-2 py-1 bg-indigo-50 dark:bg-brand-primary/15 text-brand-primary hover:bg-brand-primary hover:text-white rounded text-[10px] font-bold transition-colors"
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
                    className="flex-1 px-3 py-2 text-xs font-mono bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg outline-none focus:ring-2 focus:ring-brand-primary"
                  />
                  <button
                    type="submit"
                    disabled={isQueuing || !commandInput.trim()}
                    className="px-3 py-2 bg-brand-primary text-white rounded-lg text-xs font-bold flex items-center gap-1 disabled:opacity-50"
                  >
                    <PlayIcon className="w-3.5 h-3.5" />
                    Run
                  </button>
                </form>

                <div className="mt-4 flex-1 overflow-y-auto space-y-3">
                  {commands.length === 0 ? (
                    <p className="text-xs text-slate-400 text-center py-8">
                      No remote diagnostics run on this device yet.
                    </p>
                  ) : (
                    commands.map((cmd) => (
                      <div
                        key={cmd.id}
                        className="p-3 rounded-lg bg-slate-950 text-slate-200 font-mono text-[11px] space-y-1"
                      >
                        <div className="flex justify-between items-center">
                          <span className="text-brand-accent font-bold">$ {cmd.command}</span>
                          <span
                            className={`text-[10px] uppercase font-sans font-bold px-1.5 py-0.5 rounded ${
                              cmd.status === 'completed'
                                ? 'bg-emerald-500/20 text-emerald-400'
                                : cmd.status === 'pending'
                                ? 'bg-amber-500/20 text-amber-300'
                                : 'bg-red-500/20 text-red-400'
                            }`}
                          >
                            {cmd.status}
                          </span>
                        </div>
                        {cmd.stdout && (
                          <pre className="whitespace-pre-wrap text-slate-300 text-[10px] max-h-32 overflow-y-auto">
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
              <div className="flex-1 flex items-center justify-center text-center text-xs text-slate-400">
                Select a device to inspect telemetry and run allowlisted diagnostics.
              </div>
            )}
          </Card>
        </div>
        </>
      )}
    </div>
  );
};

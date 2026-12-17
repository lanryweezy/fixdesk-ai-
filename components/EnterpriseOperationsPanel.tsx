import React, { useState, useEffect, useCallback } from 'react';
import { Card } from './common/Card';
import { useToast } from '../services/ToastContext';
import type { AuthSession, FixDeskApiClient } from '../services/apiClient';
import { saveSession } from '../services/apiClient';

interface EnterpriseOperationsPanelProps {
  apiClient: FixDeskApiClient;
  isOrgAdmin: boolean;
  onSwitchedWorkspace?: (session: AuthSession) => void;
}

export const EnterpriseOperationsPanel: React.FC<EnterpriseOperationsPanelProps> = ({
  apiClient,
  isOrgAdmin,
  onSwitchedWorkspace,
}) => {
  const { addToast } = useToast();

  // Item #21: Custom SLA Policies & Alerts
  const [slaHigh, setSlaHigh] = useState(240);
  const [slaMedium, setSlaMedium] = useState(1440);
  const [slaLow, setSlaLow] = useState(4320);
  const [slaWarn, setSlaWarn] = useState(30);
  const [slaAlerts, setSlaAlerts] = useState<any[]>([]);

  // Item #23: Employee Onboarding / Offboarding
  const [lcType, setLcType] = useState<'onboarding' | 'offboarding'>('offboarding');
  const [lcName, setLcName] = useState('');
  const [lcEmail, setLcEmail] = useState('');
  const [lcDept, setLcDept] = useState('Engineering');
  const [isRunningLc, setIsRunningLc] = useState(false);

  // Item #22: IT Assets
  const [assetsData, setAssetsData] = useState<{ assets: any[]; summary: any }>({
    assets: [],
    summary: { totalAssets: 0, unusedSoftwareSeats: 0, estimatedMonthlyWasteUsd: 0 },
  });
  const [assetType, setAssetType] = useState<'hardware' | 'software'>('software');
  const [assetName, setAssetName] = useState('');
  const [assetSerial, setAssetSerial] = useState('');
  const [assetSeatsTotal, setAssetSeatsTotal] = useState(10);
  const [assetSeatsUsed, setAssetSeatsUsed] = useState(7);
  const [assetCost, setAssetCost] = useState(250);

  // Item #24: Forms & Approvals
  const [forms, setForms] = useState<any[]>([]);
  const [approvals, setApprovals] = useState<any[]>([]);
  const [newFormName, setNewFormName] = useState('');
  const [newFormApprover, setNewFormApprover] = useState('');

  // Item #26: Multi-Tenant MSP Console
  const [mspData, setMspData] = useState<{ clients: any[]; rollup: any }>({
    clients: [],
    rollup: { totalClientOrgs: 0, totalManagedEndpoints: 0, totalMonthlyRetainerUsd: 0 },
  });
  const [mspClientName, setMspClientName] = useState('');
  const [mspRetainer, setMspRetainer] = useState(1000);

  const loadAll = useCallback(async () => {
    try {
      const [sla, alerts, assets, frms, aprs] = await Promise.all([
        apiClient.getSlaPolicy().catch(() => null),
        apiClient.listSlaAlerts().catch(() => []),
        apiClient.listAssets().catch(() => ({ assets: [], summary: { totalAssets: 0, unusedSoftwareSeats: 0, estimatedMonthlyWasteUsd: 0 } })),
        apiClient.listForms().catch(() => []),
        apiClient.listApprovals().catch(() => []),
      ]);
      if (sla) {
        setSlaHigh(sla.highMinutes);
        setSlaMedium(sla.mediumMinutes);
        setSlaLow(sla.lowMinutes);
        setSlaWarn(sla.breachWarningMinutes);
      }
      setSlaAlerts(alerts || []);
      setAssetsData(assets);
      setForms(frms || []);
      setApprovals(aprs || []);
      if (isOrgAdmin) {
        const msp = await apiClient.listMspClients().catch(() => null);
        if (msp) setMspData(msp);
      }
    } catch {
      // Ignore partial load failures
    }
  }, [apiClient, isOrgAdmin]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const inputClass =
    'w-full px-2.5 py-1.5 text-xs bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none focus:border-[#111113] dark:focus:border-white';

  return (
    <div className="space-y-5">
      {/* Item #26: Multi-Tenant MSP Parent Console */}
      {isOrgAdmin && (
        <Card className="p-0 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A] flex items-center justify-between">
            <div>
              <h2 className="text-xs font-mono uppercase tracking-wider text-[#71717A]">
                MSP Multi-Client Console
              </h2>
              <p className="text-[11px] text-[#71717A] mt-0.5">
                Provision and switch across client organizations from a single IT login.
              </p>
            </div>
            <div className="font-mono text-[11px] text-[#111113] dark:text-white tabular-nums">
              {mspData.rollup.totalClientOrgs} Clients · ${mspData.rollup.totalMonthlyRetainerUsd.toLocaleString()}/mo
            </div>
          </div>
          <div className="p-5 space-y-4">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!mspClientName.trim()) return;
                try {
                  await apiClient.createMspClient({
                    clientName: mspClientName.trim(),
                    monthlyRetainerUsd: Number(mspRetainer) || 0,
                  });
                  setMspClientName('');
                  addToast(`Provisioned client workspace "${mspClientName.trim()}"`, 'success');
                  await loadAll();
                } catch (err) {
                  addToast((err as Error).message, 'error');
                }
              }}
              className="grid grid-cols-1 sm:grid-cols-12 gap-2"
            >
              <input
                type="text"
                value={mspClientName}
                onChange={(e) => setMspClientName(e.target.value)}
                placeholder="Client company name (e.g. Zenith Logistics)"
                className={`${inputClass} sm:col-span-6`}
              />
              <input
                type="number"
                min={0}
                value={mspRetainer}
                onChange={(e) => setMspRetainer(Number(e.target.value))}
                placeholder="Monthly retainer ($)"
                className={`${inputClass} sm:col-span-3 font-mono`}
              />
              <button
                type="submit"
                disabled={!mspClientName.trim()}
                className="sm:col-span-3 py-1.5 px-3 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium disabled:opacity-40"
              >
                Add Client Org
              </button>
            </form>

            {mspData.clients.length > 0 && (
              <div className="divide-y divide-[#E6E5E0] dark:divide-[#26262B] rounded-md border border-[#E6E5E0] dark:border-[#26262B]">
                {mspData.clients.map((c) => (
                  <div key={c.organizationId} className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                    <div>
                      <div className="font-medium text-[#111113] dark:text-[#F4F4F5]">{c.name}</div>
                      <div className="font-mono text-[10px] text-[#71717A]">
                        {c.endpoints} endpoints · {c.openTickets} open tickets · ${c.monthlyRetainerUsd}/mo
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const switched = await apiClient.switchMspClient(c.organizationId);
                          const nextSession: AuthSession = {
                            serverUrl: apiClient.getServerUrl(),
                            token: switched.token,
                            user: switched.user,
                            organization: switched.organization,
                          };
                          saveSession(nextSession);
                          onSwitchedWorkspace?.(nextSession);
                          addToast(`Switched into ${switched.organization.name}`, 'success');
                        } catch (err) {
                          addToast((err as Error).message, 'error');
                        }
                      }}
                      className="px-2.5 py-1 rounded border border-[#E6E5E0] dark:border-[#26262B] hover:border-[#111113] dark:hover:border-white text-[11px] font-medium"
                    >
                      Switch Workspace
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Card>
      )}

      {/* Item #21: Custom SLA Policies & Breach Alerts */}
      <Card className="p-0 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A] flex items-center justify-between">
          <h2 className="text-xs font-mono uppercase tracking-wider text-[#71717A]">
            SLA Policies &amp; Escalation Timers
          </h2>
          {slaAlerts.length > 0 && (
            <span className="px-2 py-0.5 rounded bg-red-100 dark:bg-red-950/50 text-red-700 dark:text-red-300 font-mono text-[10px]">
              {slaAlerts.length} SLA alert(s)
            </span>
          )}
        </div>
        <div className="p-5 space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-[10px] font-mono uppercase text-[#71717A] mb-1">High (mins)</label>
              <input type="number" value={slaHigh} onChange={(e) => setSlaHigh(Number(e.target.value))} className={`${inputClass} font-mono`} />
            </div>
            <div>
              <label className="block text-[10px] font-mono uppercase text-[#71717A] mb-1">Medium (mins)</label>
              <input type="number" value={slaMedium} onChange={(e) => setSlaMedium(Number(e.target.value))} className={`${inputClass} font-mono`} />
            </div>
            <div>
              <label className="block text-[10px] font-mono uppercase text-[#71717A] mb-1">Low (mins)</label>
              <input type="number" value={slaLow} onChange={(e) => setSlaLow(Number(e.target.value))} className={`${inputClass} font-mono`} />
            </div>
            <div>
              <label className="block text-[10px] font-mono uppercase text-[#71717A] mb-1">Warn Before (mins)</label>
              <input type="number" value={slaWarn} onChange={(e) => setSlaWarn(Number(e.target.value))} className={`${inputClass} font-mono`} />
            </div>
          </div>
          {isOrgAdmin && (
            <button
              type="button"
              onClick={async () => {
                try {
                  await apiClient.saveSlaPolicy({
                    highMinutes: slaHigh,
                    mediumMinutes: slaMedium,
                    lowMinutes: slaLow,
                    breachWarningMinutes: slaWarn,
                  });
                  addToast('SLA policy saved', 'success');
                  await loadAll();
                } catch (err) {
                  addToast((err as Error).message, 'error');
                }
              }}
              className="px-3.5 py-1.5 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium"
            >
              Save SLA Policy
            </button>
          )}
        </div>
      </Card>

      {/* Item #23: Employee Onboarding & Offboarding Checklists */}
      <Card className="p-0 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A]">
          <h2 className="text-xs font-mono uppercase tracking-wider text-[#71717A]">
            Employee Onboarding &amp; Offboarding Automation
          </h2>
        </div>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!lcName.trim() || !lcEmail.trim()) return;
            setIsRunningLc(true);
            try {
              const res = await apiClient.runLifecycleWorkflow({
                type: lcType,
                employeeName: lcName.trim(),
                employeeEmail: lcEmail.trim(),
                department: lcDept,
              });
              setLcName('');
              setLcEmail('');
              addToast(
                `${lcType === 'offboarding' ? 'Offboarding' : 'Onboarding'} ticket ${res.ticketId} created${
                  res.identityResults.length > 0 ? ` (${res.identityResults.length} IdP actions run)` : ''
                }`,
                'success'
              );
            } catch (err) {
              addToast((err as Error).message, 'error');
            } finally {
              setIsRunningLc(false);
            }
          }}
          className="p-5 grid grid-cols-1 sm:grid-cols-12 gap-2.5"
        >
          <select
            value={lcType}
            onChange={(e) => setLcType(e.target.value as any)}
            className={`${inputClass} sm:col-span-3`}
          >
            <option value="offboarding">Offboard Employee</option>
            <option value="onboarding">Onboard New Hire</option>
          </select>
          <input
            type="text"
            required
            value={lcName}
            onChange={(e) => setLcName(e.target.value)}
            placeholder="Employee full name"
            className={`${inputClass} sm:col-span-3`}
          />
          <input
            type="email"
            required
            value={lcEmail}
            onChange={(e) => setLcEmail(e.target.value)}
            placeholder="employee@company.com"
            className={`${inputClass} sm:col-span-3`}
          />
          <button
            type="submit"
            disabled={isRunningLc}
            className="sm:col-span-3 py-1.5 px-3 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium disabled:opacity-40"
          >
            {isRunningLc ? 'Running...' : 'Launch Workflow'}
          </button>
        </form>
      </Card>

      {/* Item #22: IT Asset Management & Unused Software Seat Waste */}
      <Card className="p-0 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A] flex items-center justify-between">
          <h2 className="text-xs font-mono uppercase tracking-wider text-[#71717A]">
            IT Assets &amp; Software License Waste
          </h2>
          <span className="font-mono text-[11px] text-[#52525B] dark:text-[#A1A1AA]">
            Unused seats: {assetsData.summary.unusedSoftwareSeats} (${assetsData.summary.estimatedMonthlyWasteUsd}/mo waste)
          </span>
        </div>
        <div className="p-5 space-y-3">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!assetName.trim()) return;
              try {
                await apiClient.createAsset({
                  assetType,
                  name: assetName.trim(),
                  serialOrKey: assetSerial.trim() || undefined,
                  seatsTotal: assetSeatsTotal,
                  seatsUsed: assetSeatsUsed,
                  monthlyCostUsd: assetCost,
                });
                setAssetName('');
                setAssetSerial('');
                addToast('Asset recorded', 'success');
                await loadAll();
              } catch (err) {
                addToast((err as Error).message, 'error');
              }
            }}
            className="grid grid-cols-2 sm:grid-cols-12 gap-2"
          >
            <select value={assetType} onChange={(e) => setAssetType(e.target.value as any)} className={`${inputClass} sm:col-span-2`}>
              <option value="software">Software</option>
              <option value="hardware">Hardware</option>
            </select>
            <input type="text" required value={assetName} onChange={(e) => setAssetName(e.target.value)} placeholder="Name (e.g. Figma / MacBook Pro)" className={`${inputClass} sm:col-span-4`} />
            <input type="number" min={1} value={assetSeatsTotal} onChange={(e) => setAssetSeatsTotal(Number(e.target.value))} placeholder="Seats" className={`${inputClass} sm:col-span-2 font-mono`} title="Total seats" />
            <input type="number" min={0} value={assetSeatsUsed} onChange={(e) => setAssetSeatsUsed(Number(e.target.value))} placeholder="Used" className={`${inputClass} sm:col-span-2 font-mono`} title="Used seats" />
            <button type="submit" className="sm:col-span-2 py-1.5 px-2.5 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium">
              Add
            </button>
          </form>

          {assetsData.assets.length > 0 && (
            <div className="divide-y divide-[#E6E5E0] dark:divide-[#26262B] rounded-md border border-[#E6E5E0] dark:border-[#26262B]">
              {assetsData.assets.slice(0, 8).map((a) => (
                <div key={a.id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                  <div>
                    <span className="font-mono text-[10px] uppercase text-[#71717A] mr-2">{a.assetType}</span>
                    <span className="font-medium text-[#111113] dark:text-[#F4F4F5]">{a.name}</span>
                  </div>
                  <div className="flex items-center gap-3 font-mono text-[11px] text-[#71717A]">
                    <span>
                      {a.seatsUsed}/{a.seatsTotal} seats
                    </span>
                    {isOrgAdmin && (
                      <button
                        type="button"
                        onClick={async () => {
                          await apiClient.deleteAsset(a.id);
                          await loadAll();
                        }}
                        className="text-red-600 hover:underline font-sans text-[11px]"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Card>

      {/* Item #24: Custom Request Forms & Manager Approvals */}
      <Card className="p-0 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A] flex items-center justify-between">
          <h2 className="text-xs font-mono uppercase tracking-wider text-[#71717A]">
            Custom Request Forms &amp; Manager Approvals
          </h2>
          <span className="font-mono text-[11px] text-[#71717A]">
            {approvals.filter((a) => a.status === 'pending').length} pending approval(s)
          </span>
        </div>
        <div className="p-5 space-y-3">
          {isOrgAdmin && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newFormName.trim()) return;
                try {
                  await apiClient.createForm({
                    name: newFormName.trim(),
                    requiresApproval: true,
                    approverEmail: newFormApprover.trim() || undefined,
                  });
                  setNewFormName('');
                  setNewFormApprover('');
                  addToast('Approval form created', 'success');
                  await loadAll();
                } catch (err) {
                  addToast((err as Error).message, 'error');
                }
              }}
              className="grid grid-cols-1 sm:grid-cols-12 gap-2"
            >
              <input type="text" value={newFormName} onChange={(e) => setNewFormName(e.target.value)} placeholder="Form name (e.g. VPN Access Request)" className={`${inputClass} sm:col-span-5`} />
              <input type="email" value={newFormApprover} onChange={(e) => setNewFormApprover(e.target.value)} placeholder="Approver email (optional)" className={`${inputClass} sm:col-span-4`} />
              <button type="submit" disabled={!newFormName.trim()} className="sm:col-span-3 py-1.5 px-3 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium disabled:opacity-40">
                Create Form
              </button>
            </form>
          )}
          {forms.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {forms.map((f) => (
                <span key={f.id} className="px-2 py-1 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[11px]">
                  {f.name}
                </span>
              ))}
            </div>
          )}
          {approvals.filter((a) => a.status === 'pending').map((apr) => (
            <div key={apr.id} className="px-3 py-2 rounded border border-amber-300 dark:border-amber-800 bg-amber-50/50 dark:bg-amber-950/20 flex items-center justify-between gap-2 text-xs">
              <div>
                <span className="font-mono text-[10px] mr-1.5">{apr.ticket_id}</span>
                <span>Requested by <strong>{apr.requester_name}</strong></span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={async () => {
                    await apiClient.decideApproval(apr.id, true, 'Approved via Operations Console');
                    addToast('Request approved', 'success');
                    await loadAll();
                  }}
                  className="px-2.5 py-1 rounded bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-[11px] font-medium"
                >
                  Approve
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await apiClient.decideApproval(apr.id, false, 'Rejected via Operations Console');
                    addToast('Request rejected', 'info');
                    await loadAll();
                  }}
                  className="px-2.5 py-1 rounded border border-red-300 text-red-700 dark:text-red-400 text-[11px]"
                >
                  Reject
                </button>
              </div>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
};

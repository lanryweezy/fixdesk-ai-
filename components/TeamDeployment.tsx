import React, { useState, useEffect, useCallback } from 'react';
import ReactMarkdown from 'react-markdown';
import { Card } from './common/Card';
import { PlusIcon, TrashIcon, PaperAirplaneIcon } from './icons/Icons';
import { useToast } from '../services/ToastContext';
import type {
  FixDeskApiClient,
  AuthOrganization,
  OrgMember,
  ServerUserRole,
} from '../services/apiClient';

interface TeamDeploymentProps {
  apiClient: FixDeskApiClient;
  organization: AuthOrganization;
  isOrgAdmin: boolean;
  onOrganizationUpdated: (org: AuthOrganization) => void;
}

export const TeamDeployment: React.FC<TeamDeploymentProps> = ({
  apiClient,
  organization,
  isOrgAdmin,
  onOrganizationUpdated,
}) => {
  const { addToast } = useToast();
  const [members, setMembers] = useState<OrgMember[]>([]);
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<ServerUserRole>('end_user');
  const [isAdding, setIsAdding] = useState(false);

  // Org Workspace Bot Presence (Admin configures once; employees never configure anything)
  const [botDisplayName, setBotDisplayName] = useState('FixDesk AI');
  const [botHandle, setBotHandle] = useState('@fixdesk');
  const [channels, setChannels] = useState({
    slack: true,
    teams: true,
    skype: true,
    clickup: false,
  });
  const [isSavingChannels, setIsSavingChannels] = useState(false);

  // Live Bot Simulator state
  const [simChannel, setSimChannel] = useState<'slack' | 'teams' | 'skype' | 'clickup'>('slack');
  const [simSender, setSimSender] = useState('Alex Employee');
  const [simConversationId, setSimConversationId] = useState(() => `SIM-${Date.now()}`);
  const [simInput, setSimInput] = useState('');
  const [isSimulating, setIsSimulating] = useState(false);
  const [simMessages, setSimMessages] = useState<
    Array<{ from: 'employee' | 'bot'; text: string; meta?: string }>
  >([]);
  const [downloads, setDownloads] = useState<
    Array<{
      id: string;
      name: string;
      platform: string;
      filename: string;
      description: string;
      available: boolean;
      sizeBytes: number;
      downloadUrl: string;
    }>
  >([]);

  const loadMembers = useCallback(async () => {
    try {
      const list = await apiClient.listOrgUsers();
      setMembers(list);
    } catch {
      // Ignore if non-admin
    }
  }, [apiClient]);

  useEffect(() => {
    void loadMembers();
    apiClient
      .getOrgChannels()
      .then((ch) => {
        setBotDisplayName(ch.botDisplayName || 'FixDesk AI');
        setBotHandle(ch.botHandle || '@fixdesk');
        setChannels({
          slack: Boolean(ch.slack),
          teams: Boolean(ch.teams),
          skype: Boolean(ch.skype),
          clickup: Boolean(ch.clickup),
        });
      })
      .catch(() => {});
    fetch(`${apiClient.getBaseUrl()}/api/downloads/manifest`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (Array.isArray(data?.items)) setDownloads(data.items);
      })
      .catch(() => {});
  }, [loadMembers, apiClient]);

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newEmail.trim() || newPassword.length < 6) return;
    setIsAdding(true);
    try {
      const created = await apiClient.createOrgUser({
        name: newName.trim(),
        email: newEmail.trim(),
        password: newPassword,
        role: newRole,
      });
      setMembers((prev) => [...prev, created]);
      setNewName('');
      setNewEmail('');
      setNewPassword('');
      addToast(`Added ${created.name} (${created.role})`, 'success');
    } catch (err) {
      addToast((err as Error).message, 'error');
    } finally {
      setIsAdding(false);
    }
  };

  const handleRotateToken = async () => {
    try {
      const { enrollmentToken } = await apiClient.rotateEnrollmentToken();
      onOrganizationUpdated({ ...organization, enrollmentToken });
      addToast('Enrollment token rotated', 'success');
    } catch (err) {
      addToast((err as Error).message, 'error');
    }
  };

  const handleChangeRole = async (member: OrgMember, nextRole: ServerUserRole) => {
    try {
      const updated = await apiClient.updateOrgUserRole(member.id, nextRole);
      setMembers((prev) => prev.map((m) => (m.id === member.id ? updated : m)));
      addToast(`Updated ${member.name} to ${nextRole.replace('_', ' ')}`, 'success');
    } catch (err) {
      addToast((err as Error).message, 'error');
    }
  };

  const handleDeleteMember = async (member: OrgMember) => {
    if (!confirm(`Remove ${member.name} (${member.email}) from ${organization.name}?`)) return;
    try {
      await apiClient.deleteOrgUser(member.id);
      setMembers((prev) => prev.filter((m) => m.id !== member.id));
      addToast(`Removed ${member.name}`, 'info');
    } catch (err) {
      addToast((err as Error).message, 'error');
    }
  };

  const handleSaveChannels = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingChannels(true);
    try {
      await apiClient.updateOrgChannels({
        botDisplayName,
        botHandle,
        ...channels,
      });
      addToast('Workspace bot presence updated for all employees', 'success');
    } catch (err) {
      addToast((err as Error).message, 'error');
    } finally {
      setIsSavingChannels(false);
    }
  };

  const handleCopySlackManifest = () => {
    const manifest = {
      display_information: {
        name: botDisplayName || 'FixDesk AI',
        description: 'Autonomous Tier-1 IT support teammate that fixes issues or escalates to IT.',
        background_color: '#111113',
      },
      features: {
        bot_user: {
          display_name: botDisplayName || 'FixDesk AI',
          always_online: true,
        },
      },
      oauth_config: {
        scopes: {
          bot: ['app_mentions:read', 'im:history', 'im:read', 'im:write', 'chat:write', 'users:read'],
        },
      },
      settings: {
        event_subscriptions: {
          request_url: `${apiClient.getServerUrl()}/api/bots/slack/events?secret=${organization.webhookSecret || 'YOUR_SECRET'}`,
          bot_events: ['app_mention', 'message.im'],
        },
      },
    };
    navigator.clipboard.writeText(JSON.stringify(manifest, null, 2));
    addToast('Slack App Manifest JSON copied — paste at api.slack.com/apps', 'success');
  };

  const handleSendSimTurn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!simInput.trim() || isSimulating) return;
    const text = simInput.trim();
    setSimInput('');
    setSimMessages((prev) => [...prev, { from: 'employee', text }]);
    setIsSimulating(true);
    try {
      const res = await apiClient.simulateBotTurn({
        channel: simChannel,
        conversationId: simConversationId,
        senderName: simSender.trim() || 'Alex Employee',
        text,
      });
      setSimMessages((prev) => [
        ...prev,
        {
          from: 'bot',
          text: res.replyText,
          meta: res.escalatedToHuman
            ? `Escalated -> ${res.assignedTechnician || 'Human IT'} (${res.ticketId})`
            : `AI Resolved (${res.ticketId})`,
        },
      ]);
    } catch (err) {
      addToast((err as Error).message, 'error');
    } finally {
      setIsSimulating(false);
    }
  };

  const webhookUrl = `${apiClient.getServerUrl()}/api/webhooks/inbound-ticket`;

  return (
    <div className="space-y-6">
      {/* Team Members & RBAC */}
      <Card className="p-0 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A] flex items-center justify-between">
          <h2 className="text-xs font-mono uppercase tracking-wider text-[#71717A]">
            Team &amp; Access ({organization.name})
          </h2>
          <span className="text-[11px] font-mono text-[#71717A] tabular-nums">
            {members.length} members
          </span>
        </div>

        <div className="p-5 space-y-5">
          <div className="divide-y divide-[#E6E5E0] dark:divide-[#26262B]">
            {members.map((m) => (
              <div key={m.id} className="py-2.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-7 h-7 rounded bg-[#F4F3EF] dark:bg-[#1E1E22] border border-[#E6E5E0] dark:border-[#2E2E35] text-[#111113] dark:text-[#F4F4F5] font-mono text-[11px] font-medium flex items-center justify-center shrink-0">
                    {m.avatar}
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-[#111113] dark:text-[#F4F4F5] truncate">
                      {m.name}
                    </p>
                    <p className="text-[11px] text-[#71717A] truncate">{m.email}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {isOrgAdmin ? (
                    <>
                      <select
                        value={m.role}
                        onChange={(e) => void handleChangeRole(m, e.target.value as ServerUserRole)}
                        className="px-2 py-1 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[11px] font-mono text-[#3F3F46] dark:text-[#D4D4D8] outline-none"
                      >
                        <option value="end_user">end user</option>
                        <option value="technician">technician</option>
                        <option value="org_admin">org admin</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => void handleDeleteMember(m)}
                        className="p-1 text-[#71717A] hover:text-red-600 rounded"
                        title={`Remove ${m.name}`}
                      >
                        <TrashIcon className="w-3.5 h-3.5" />
                      </button>
                    </>
                  ) : (
                    <span className="px-2 py-0.5 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[10px] font-mono uppercase text-[#52525B] dark:text-[#A1A1AA]">
                      {m.role.replace('_', ' ')}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>

          {isOrgAdmin && (
            <form
              onSubmit={handleAddMember}
              className="pt-4 border-t border-[#E6E5E0] dark:border-[#26262B] grid grid-cols-1 md:grid-cols-5 gap-2"
            >
              <input
                type="text"
                required
                placeholder="Full name"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                className="px-2.5 py-1.5 text-xs bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
              />
              <input
                type="email"
                required
                placeholder="Email"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                className="px-2.5 py-1.5 text-xs bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
              />
              <input
                type="password"
                required
                minLength={6}
                placeholder="Temp password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="px-2.5 py-1.5 text-xs bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
              />
              <select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as ServerUserRole)}
                className="px-2.5 py-1.5 text-xs bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
              >
                <option value="end_user">Employee (End User)</option>
                <option value="technician">IT Engineer</option>
                <option value="org_admin">Org Admin</option>
              </select>
              <button
                type="submit"
                disabled={isAdding}
                className="inline-flex items-center justify-center gap-1 px-3 py-1.5 bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium rounded-md hover:opacity-90 disabled:opacity-40"
              >
                <PlusIcon className="w-3.5 h-3.5" />
                Add user
              </button>
            </form>
          )}
        </div>
      </Card>

      {/* Org-Wide AI Bot Presence (Admin Installs Once -> Employees Just Chat Like Any Teammate) */}
      {isOrgAdmin && (
        <Card className="p-0 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A] flex items-center justify-between">
            <h2 className="text-xs font-mono uppercase tracking-wider text-[#71717A]">
              Company Chat Teammate Setup (One-Time Admin Install)
            </h2>
            <button
              type="button"
              onClick={handleCopySlackManifest}
              className="px-2.5 py-1 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#18181B] text-[11px] font-medium text-[#111113] dark:text-[#F4F4F5] hover:border-[#111113] dark:hover:border-white"
            >
              Copy Slack App Manifest
            </button>
          </div>

          <form onSubmit={handleSaveChannels} className="p-5 space-y-4 text-xs">
            <p className="text-[#52525B] dark:text-[#A1A1AA]">
              Install FixDesk once into your company&apos;s Slack, Microsoft Teams, Skype, or ClickUp workspace. Employees never configure anything—they just message{' '}
              <strong className="text-[#111113] dark:text-white">{botDisplayName}</strong> ({botHandle}) like a normal teammate.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-[#52525B] dark:text-[#A1A1AA] mb-1">
                  Teammate Display Name
                </label>
                <input
                  type="text"
                  value={botDisplayName}
                  onChange={(e) => setBotDisplayName(e.target.value)}
                  className="w-full px-3 py-1.5 text-xs bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[#52525B] dark:text-[#A1A1AA] mb-1">
                  Chat Handle / Mention
                </label>
                <input
                  type="text"
                  value={botHandle}
                  onChange={(e) => setBotHandle(e.target.value)}
                  className="w-full px-3 py-1.5 text-xs font-mono bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 pt-1">
              {(
                [
                  ['slack', 'Slack Workspace'],
                  ['teams', 'Microsoft Teams'],
                  ['skype', 'Skype'],
                  ['clickup', 'ClickUp'],
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="inline-flex items-center gap-2 text-xs text-[#3F3F46] dark:text-[#D4D4D8]">
                  <input
                    type="checkbox"
                    checked={channels[key]}
                    onChange={(e) => setChannels((prev) => ({ ...prev, [key]: e.target.checked }))}
                    className="accent-[#111113]"
                  />
                  {label}
                </label>
              ))}
              <button
                type="submit"
                disabled={isSavingChannels}
                className="sm:ml-auto px-3.5 py-1.5 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium hover:opacity-90 disabled:opacity-40"
              >
                {isSavingChannels ? 'Saving...' : 'Save channels'}
              </button>
            </div>

            <div className="pt-4 border-t border-[#E6E5E0] dark:border-[#26262B] space-y-2">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-2">
                <div className="min-w-0">
                  <p className="font-medium text-[#111113] dark:text-[#F4F4F5]">
                    Device Enrollment Token
                  </p>
                  <code className="block mt-1 px-2.5 py-1.5 bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded font-mono text-[11px] text-[#3F3F46] dark:text-[#D4D4D8] break-all">
                    {organization.enrollmentToken || 'Hidden'}
                  </code>
                </div>
                <button
                  type="button"
                  onClick={() => void handleRotateToken()}
                  className="px-3 py-1.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#18181B] text-xs font-medium text-[#111113] dark:text-[#F4F4F5] hover:bg-[#FAF9F7] dark:hover:bg-[#1F1F24] shrink-0 self-start md:self-center"
                >
                  Rotate token
                </button>
              </div>

              <p className="font-medium text-[#111113] dark:text-[#F4F4F5]">
                Admin Bot Webhook Endpoints
              </p>
              <code className="block px-2.5 py-1.5 bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded font-mono text-[11px] text-[#52525B] dark:text-[#A1A1AA] break-all">
                Slack Events Bot: POST {apiClient.getServerUrl()}/api/bots/slack/events
              </code>
              <code className="block px-2.5 py-1.5 bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded font-mono text-[11px] text-[#52525B] dark:text-[#A1A1AA] break-all">
                Teams / Skype Bot: POST {apiClient.getServerUrl()}/api/bots/microsoft/messages
              </code>
              <code className="block px-2.5 py-1.5 bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded font-mono text-[11px] text-[#52525B] dark:text-[#A1A1AA] break-all">
                ClickUp Two-Way Webhook: POST {apiClient.getServerUrl()}/api/bots/clickup/webhook
              </code>
              <code className="block px-2.5 py-1.5 bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded font-mono text-[11px] text-[#52525B] dark:text-[#A1A1AA] break-all">
                Generic Inbound Webhook: POST {webhookUrl}
              </code>
              <p className="text-[11px] text-[#71717A]">
                Header:{' '}
                <code className="font-mono">
                  X-FixDesk-Webhook-Secret: {organization.webhookSecret || 'Hidden'}
                </code>
              </p>
            </div>
          </form>
        </Card>
      )}

      {/* Live Bot Simulator (Test chatting as an employee on Slack / Teams / Skype / ClickUp) */}
      <Card className="p-0 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-mono uppercase tracking-wider text-[#71717A]">
              Live Teammate Bot Simulator
            </h2>
            <p className="text-[11px] text-[#71717A] mt-0.5">
              Test how employees experience messaging {botDisplayName} ({botHandle}) directly in Slack, Teams, Skype, or ClickUp.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setSimMessages([]);
              setSimConversationId(`SIM-${Date.now()}`);
            }}
            className="text-[11px] text-[#71717A] hover:text-[#111113] dark:hover:text-white"
          >
            New thread
          </button>
        </div>

        <div className="p-5 space-y-3">
          <div className="flex flex-wrap gap-2">
            <select
              value={simChannel}
              onChange={(e) => setSimChannel(e.target.value as any)}
              className="px-2.5 py-1.5 text-xs bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
            >
              <option value="slack">Slack DM ({botHandle})</option>
              <option value="teams">Microsoft Teams</option>
              <option value="skype">Skype</option>
              <option value="clickup">ClickUp Task Comment</option>
            </select>
            <input
              type="text"
              value={simSender}
              onChange={(e) => setSimSender(e.target.value)}
              placeholder="Simulated employee name"
              className="px-2.5 py-1.5 text-xs bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
            />
          </div>

          <div className="rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#0F0F12] p-3.5 min-h-[150px] max-h-[280px] overflow-y-auto space-y-2.5">
            {simMessages.length === 0 ? (
              <div className="py-6 text-center text-xs text-[#71717A]">
                Try typing <span className="font-mono">&quot;My WireGuard VPN disconnects every 5 minutes&quot;</span>, then reply{' '}
                <span className="font-mono">&quot;still not working&quot;</span> to watch automatic human IT escalation.
              </div>
            ) : (
              simMessages.map((m, idx) => (
                <div
                  key={idx}
                  className={`flex ${m.from === 'employee' ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-[85%] px-3 py-2 rounded-md text-xs ${
                      m.from === 'employee'
                        ? 'bg-[#111113] dark:bg-white text-white dark:text-[#09090B]'
                        : 'bg-white dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] text-[#111113] dark:text-[#E4E4E7]'
                    }`}
                  >
                    {m.meta && (
                      <div className="text-[10px] font-mono text-[#71717A] mb-1">{m.meta}</div>
                    )}
                    <div className="prose prose-xs dark:prose-invert max-w-none">
                      <ReactMarkdown>{m.text}</ReactMarkdown>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>

          <form onSubmit={handleSendSimTurn} className="flex gap-2">
            <input
              type="text"
              value={simInput}
              onChange={(e) => setSimInput(e.target.value)}
              placeholder={`Message ${botDisplayName} on ${simChannel}...`}
              className="flex-1 px-3 py-2 text-xs bg-white dark:bg-[#131316] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
            />
            <button
              type="submit"
              disabled={!simInput.trim() || isSimulating}
              className="px-3 py-2 bg-[#111113] dark:bg-white text-white dark:text-[#09090B] rounded-md hover:opacity-90 disabled:opacity-40"
              aria-label="Send simulated message"
            >
              <PaperAirplaneIcon className="w-4 h-4" />
            </button>
          </form>
        </div>
      </Card>

      {/* Native Rust Desktop & Endpoint Download Center */}
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
              Native Rust Desktop App (Tauri v2), Endpoint Agents &amp; Colab GPU
            </div>
            <h3 className="text-sm font-semibold text-[#111113] dark:text-[#F4F4F5] mt-0.5">
              Direct Downloads From This FixDesk Server
            </h3>
          </div>
          <span className="text-[10px] font-mono text-[#71717A]">
            Enrollment Token: {organization.enrollmentToken}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {downloads.map((item) => (
            <div
              key={item.id}
              className="p-3.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] flex flex-col justify-between gap-3"
            >
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-[#71717A]">
                  <span>{item.platform}</span>
                  <span>
                    {item.available
                      ? item.sizeBytes >= 1024 * 1024
                        ? `${(item.sizeBytes / (1024 * 1024)).toFixed(1)} MB`
                        : `${Math.max(1, Math.round(item.sizeBytes / 1024))} KB`
                      : 'Build via npm run tauri:build'}
                  </span>
                </div>
                <div className="text-xs font-semibold text-[#111113] dark:text-[#F4F4F5]">
                  {item.name}
                </div>
                <p className="text-[11px] text-[#52525B] dark:text-[#A1A1AA] leading-relaxed">
                  {item.description}
                </p>
              </div>
              {item.available ? (
                <a
                  href={`${apiClient.getBaseUrl()}${item.downloadUrl}`}
                  download={item.filename}
                  className="inline-flex items-center justify-center px-3 py-1.5 text-xs font-medium rounded bg-[#111113] dark:bg-white text-white dark:text-[#09090B] hover:opacity-90"
                >
                  Download {item.filename}
                </a>
              ) : (
                <code className="block px-2 py-1 text-[10px] font-mono rounded bg-[#0E0E11] text-[#E4E4E7]">
                  npm run tauri:build
                </code>
              )}
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
};

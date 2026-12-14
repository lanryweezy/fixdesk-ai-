import React, { useState, useEffect, useCallback } from 'react';
import { Card } from './common/Card';
import { PlusIcon, TrashIcon } from './icons/Icons';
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

  const loadMembers = useCallback(async () => {
    try {
      const list = await apiClient.listOrgUsers();
      setMembers(list);
    } catch {
      // Ignore if technician/end_user
    }
  }, [apiClient]);

  useEffect(() => {
    void loadMembers();
  }, [loadMembers]);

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

  const webhookUrl = `${apiClient.getServerUrl()}/api/webhooks/inbound-ticket`;

  return (
    <div className="space-y-6">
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
                <option value="end_user">End User</option>
                <option value="technician">IT Technician</option>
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

      {isOrgAdmin && (
        <Card className="p-0 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A]">
            <h2 className="text-xs font-mono uppercase tracking-wider text-[#71717A]">
              Fleet Enrollment &amp; Chat Bot Endpoints
            </h2>
          </div>

          <div className="p-5 space-y-4 text-xs">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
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

            <div className="pt-4 border-t border-[#E6E5E0] dark:border-[#26262B] space-y-2">
              <p className="font-medium text-[#111113] dark:text-[#F4F4F5]">
                Two-Way Chat Bots &amp; Inbound Ticket Webhook
              </p>
              <code className="block px-2.5 py-1.5 bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded font-mono text-[11px] text-[#52525B] dark:text-[#A1A1AA] break-all">
                Teams / Skype Bot: POST {apiClient.getServerUrl()}/api/bots/microsoft/messages
              </code>
              <code className="block px-2.5 py-1.5 bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded font-mono text-[11px] text-[#52525B] dark:text-[#A1A1AA] break-all">
                Slack Events Bot: POST {apiClient.getServerUrl()}/api/bots/slack/events
              </code>
              <code className="block px-2.5 py-1.5 bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded font-mono text-[11px] text-[#52525B] dark:text-[#A1A1AA] break-all">
                ClickUp Two-Way Webhook: POST {apiClient.getServerUrl()}/api/bots/clickup/webhook
              </code>
              <code className="block px-2.5 py-1.5 bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded font-mono text-[11px] text-[#52525B] dark:text-[#A1A1AA] break-all">
                Inbound Webhook: POST {webhookUrl}
              </code>
              <p className="text-[11px] text-[#71717A]">
                Header:{' '}
                <code className="font-mono">
                  X-FixDesk-Webhook-Secret: {organization.webhookSecret || 'Hidden'}
                </code>
              </p>
            </div>
          </div>
        </Card>
      )}
    </div>
  );
};

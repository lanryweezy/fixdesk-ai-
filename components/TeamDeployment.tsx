import React, { useState, useEffect, useCallback } from 'react';
import { Card } from './common/Card';
import { UserGroupIcon, PlusIcon, ShieldCheckIcon } from './icons/Icons';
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

  const webhookUrl = `${apiClient.getServerUrl()}/api/webhooks/inbound-ticket`;

  return (
    <div className="space-y-6">
      <Card className="p-0 overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/50 flex items-center gap-3">
          <UserGroupIcon className="w-5 h-5 text-brand-primary" />
          <h3 className="font-bold text-slate-800 dark:text-slate-100">
            Team Members &amp; Role-Based Access ({organization.name})
          </h3>
        </div>
        <div className="p-6 space-y-6">
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {members.map((m) => (
              <div key={m.id} className="py-3 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-full bg-brand-primary/10 text-brand-primary font-bold text-xs flex items-center justify-center">
                    {m.avatar}
                  </div>
                  <div>
                    <p className="text-sm font-bold text-slate-800 dark:text-slate-100">{m.name}</p>
                    <p className="text-xs text-slate-500">{m.email}</p>
                  </div>
                </div>
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200">
                  {m.role.replace('_', ' ')}
                </span>
              </div>
            ))}
          </div>

          {isOrgAdmin && (
            <form
              onSubmit={handleAddMember}
              className="pt-4 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 md:grid-cols-5 gap-3"
            >
              <input
                type="text"
                required
                placeholder="Full name"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                className="px-3 py-2 text-xs bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg"
              />
              <input
                type="email"
                required
                placeholder="Email"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                className="px-3 py-2 text-xs bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg"
              />
              <input
                type="password"
                required
                minLength={6}
                placeholder="Temp password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="px-3 py-2 text-xs bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg"
              />
              <select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as ServerUserRole)}
                className="px-3 py-2 text-xs bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg font-semibold"
              >
                <option value="end_user">End User</option>
                <option value="technician">IT Technician</option>
                <option value="org_admin">Org Admin</option>
              </select>
              <button
                type="submit"
                disabled={isAdding}
                className="flex items-center justify-center gap-1 px-4 py-2 bg-brand-primary text-white text-xs font-bold rounded-lg hover:opacity-90 disabled:opacity-50"
              >
                <PlusIcon className="w-4 h-4" />
                Add User
              </button>
            </form>
          )}
        </div>
      </Card>

      {isOrgAdmin && (
        <Card className="p-0 overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/50 flex items-center gap-3">
            <ShieldCheckIcon className="w-5 h-5 text-emerald-500" />
            <h3 className="font-bold text-slate-800 dark:text-slate-100">
              Fleet Enrollment &amp; Inbound Ticket Webhook
            </h3>
          </div>
          <div className="p-6 space-y-4 text-xs">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-2">
              <div>
                <p className="font-bold text-slate-700 dark:text-slate-200">
                  Device Enrollment Token (MDM / GPO / Intune / Jamf)
                </p>
                <code className="block mt-1 px-2.5 py-1.5 bg-slate-100 dark:bg-slate-900 rounded font-mono text-[11px]">
                  {organization.enrollmentToken || 'Hidden'}
                </code>
              </div>
              <button
                type="button"
                onClick={handleRotateToken}
                className="px-3 py-1.5 bg-slate-800 text-white font-bold rounded-lg hover:bg-slate-700 self-start md:self-center"
              >
                Rotate Token
              </button>
            </div>

            <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-2">
              <p className="font-bold text-slate-700 dark:text-slate-200">
                Two-Way Chat Bots (Microsoft Teams / Skype / Slack) &amp; Inbound Ticket Webhook
              </p>
              <code className="block px-2.5 py-1.5 bg-slate-100 dark:bg-slate-900 rounded font-mono text-[11px] break-all">
                Teams / Skype Bot: POST {apiClient.getServerUrl()}/api/bots/microsoft/messages
              </code>
              <code className="block px-2.5 py-1.5 bg-slate-100 dark:bg-slate-900 rounded font-mono text-[11px] break-all">
                Slack Events Bot: POST {apiClient.getServerUrl()}/api/bots/slack/events
              </code>
              <code className="block px-2.5 py-1.5 bg-slate-100 dark:bg-slate-900 rounded font-mono text-[11px] break-all">
                Inbound Webhook: POST {webhookUrl}
              </code>
              <p className="text-slate-500">
                Header: <code className="font-mono">X-FixDesk-Webhook-Secret: {organization.webhookSecret || 'Hidden'}</code>
              </p>
            </div>
          </div>
        </Card>
      )}
    </div>
  );
};

import React, { useState, useEffect, useCallback } from 'react';
import { Card } from './common/Card';
import { ShieldCheckIcon, BoltIcon, TrashIcon, PlusIcon } from './icons/Icons';
import { useToast } from '../services/ToastContext';
import type { FixDeskApiClient } from '../services/apiClient';

interface EnterpriseIntegrationsProps {
  apiClient: FixDeskApiClient;
  isOrgAdmin: boolean;
}

export const EnterpriseIntegrations: React.FC<EnterpriseIntegrationsProps> = ({
  apiClient,
  isOrgAdmin,
}) => {
  const { addToast } = useToast();

  // OIDC SSO state
  const [issuerUrl, setIssuerUrl] = useState('');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [allowedDomains, setAllowedDomains] = useState('');
  const [ssoEnabled, setSsoEnabled] = useState(false);
  const [scimToken, setScimToken] = useState<string | null>(null);

  // Outbound integrations state
  const [integrations, setIntegrations] = useState<
    Array<{ id: string; type: string; name: string; endpointUrl: string; enabled: boolean }>
  >([]);
  const [intType, setIntType] = useState<'slack' | 'teams' | 'jira' | 'servicenow' | 'webhook'>('slack');
  const [intName, setIntName] = useState('');
  const [intUrl, setIntUrl] = useState('');
  const [intSecret, setIntSecret] = useState('');

  const loadAll = useCallback(async () => {
    try {
      const ints = await apiClient.listIntegrations();
      setIntegrations(ints);
      if (isOrgAdmin) {
        const sso = await apiClient.getSsoConfig();
        if (sso) {
          setIssuerUrl(sso.issuerUrl || '');
          setClientId(sso.clientId || '');
          setAllowedDomains((sso.allowedDomains || []).join(', '));
          setSsoEnabled(Boolean(sso.enabled));
        }
      }
    } catch {
      // Non-admin or unavailable
    }
  }, [apiClient, isOrgAdmin]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveSso = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiClient.saveSsoConfig({
        issuerUrl,
        clientId,
        clientSecret: clientSecret || undefined,
        allowedDomains: allowedDomains
          .split(',')
          .map((d) => d.trim())
          .filter(Boolean),
        enabled: ssoEnabled,
      });
      setClientSecret('');
      addToast('OIDC SSO configuration saved', 'success');
    } catch (err) {
      addToast((err as Error).message, 'error');
    }
  };

  const handleTestDiscovery = async () => {
    if (!issuerUrl.trim()) return;
    try {
      const res = await apiClient.discoverSso(issuerUrl.trim());
      if (res.ok) addToast('OIDC discovery verified successfully', 'success');
      else addToast(res.error || 'Discovery failed', 'error');
    } catch (err) {
      addToast((err as Error).message, 'error');
    }
  };

  const handleRotateScim = async () => {
    try {
      const res = await apiClient.rotateScimToken();
      setScimToken(res.scimToken);
      addToast('New SCIM 2.0 bearer token generated (copy now)', 'success');
    } catch (err) {
      addToast((err as Error).message, 'error');
    }
  };

  const handleAddIntegration = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!intName.trim() || !intUrl.trim()) return;
    try {
      const created = await apiClient.createIntegration({
        type: intType,
        name: intName.trim(),
        endpointUrl: intUrl.trim(),
        secret: intSecret.trim() || undefined,
      });
      setIntegrations((prev) => [created, ...prev]);
      setIntName('');
      setIntUrl('');
      setIntSecret('');
      addToast(`Integration "${created.name}" connected`, 'success');
    } catch (err) {
      addToast((err as Error).message, 'error');
    }
  };

  const handleDeleteIntegration = async (id: string) => {
    await apiClient.deleteIntegration(id);
    setIntegrations((prev) => prev.filter((i) => i.id !== id));
    addToast('Integration removed', 'info');
  };

  if (!isOrgAdmin) return null;

  return (
    <div className="space-y-6">
      <Card className="p-0 overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/50 flex items-center gap-3">
          <ShieldCheckIcon className="w-5 h-5 text-brand-primary" />
          <h3 className="font-bold text-slate-800 dark:text-slate-100">
            Enterprise Identity: OIDC SSO &amp; SCIM 2.0 Directory Sync
          </h3>
        </div>
        <div className="p-6 space-y-6">
          <form onSubmit={handleSaveSso} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">
                  OIDC Issuer URL (Entra ID / Okta / Google)
                </label>
                <input
                  type="url"
                  required
                  value={issuerUrl}
                  onChange={(e) => setIssuerUrl(e.target.value)}
                  placeholder="https://login.microsoftonline.com/<tenant>/v2.0"
                  className="w-full px-3 py-2 text-xs font-mono bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">
                  Client ID
                </label>
                <input
                  type="text"
                  required
                  value={clientId}
                  onChange={(e) => setClientId(e.target.value)}
                  placeholder="oidc-client-id"
                  className="w-full px-3 py-2 text-xs font-mono bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">
                  Client Secret (Optional for PKCE)
                </label>
                <input
                  type="password"
                  value={clientSecret}
                  onChange={(e) => setClientSecret(e.target.value)}
                  placeholder="Leave blank to keep existing secret"
                  className="w-full px-3 py-2 text-xs bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">
                  Allowed Email Domains (comma-separated)
                </label>
                <input
                  type="text"
                  value={allowedDomains}
                  onChange={(e) => setAllowedDomains(e.target.value)}
                  placeholder="acme.com, subsidiary.com"
                  className="w-full px-3 py-2 text-xs bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg"
                />
              </div>
            </div>
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={ssoEnabled}
                  onChange={(e) => setSsoEnabled(e.target.checked)}
                />
                Enable OIDC SSO for this organization
              </label>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handleTestDiscovery}
                  className="px-3 py-2 text-xs font-bold rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300"
                >
                  Test Discovery
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-bold rounded-lg bg-brand-primary text-white"
                >
                  Save SSO Config
                </button>
              </div>
            </div>
          </form>

          <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="text-xs">
              <p className="font-bold text-slate-700 dark:text-slate-200">
                SCIM 2.0 Provisioning Endpoint
              </p>
              <code className="block mt-1 font-mono text-[11px] text-slate-500">
                {apiClient.getServerUrl()}/scim/v2/Users
              </code>
              {scimToken && (
                <code className="block mt-2 p-2 rounded bg-amber-50 border border-amber-200 text-amber-900 font-mono text-[11px] break-all">
                  Bearer {scimToken}
                </code>
              )}
            </div>
            <button
              type="button"
              onClick={handleRotateScim}
              className="px-3 py-2 bg-slate-800 text-white text-xs font-bold rounded-lg hover:bg-slate-700 self-start"
            >
              Generate SCIM Bearer Token
            </button>
          </div>
        </div>
      </Card>

      <Card className="p-0 overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/50 flex items-center gap-3">
          <BoltIcon className="w-5 h-5 text-brand-primary" />
          <h3 className="font-bold text-slate-800 dark:text-slate-100">
            ITSM &amp; ChatOps Integrations (Slack, Teams, Jira, ServiceNow, Webhooks)
          </h3>
        </div>
        <div className="p-6 space-y-4">
          {integrations.length > 0 && (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {integrations.map((item) => (
                <div key={item.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-bold text-slate-800 dark:text-slate-100">
                      {item.name}{' '}
                      <span className="ml-1 px-2 py-0.5 text-[10px] uppercase rounded bg-indigo-100 text-indigo-700">
                        {item.type}
                      </span>
                    </p>
                    <p className="text-xs font-mono text-slate-400 truncate max-w-md">
                      {item.endpointUrl}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteIntegration(item.id)}
                    className="p-1.5 text-slate-400 hover:text-red-500"
                  >
                    <TrashIcon className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <form onSubmit={handleAddIntegration} className="grid grid-cols-1 md:grid-cols-5 gap-2">
            <select
              value={intType}
              onChange={(e) => setIntType(e.target.value as any)}
              className="px-3 py-2 text-xs font-bold bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg"
            >
              <option value="slack">Slack Webhook</option>
              <option value="teams">Microsoft Teams</option>
              <option value="jira">Jira Service Mgmt</option>
              <option value="servicenow">ServiceNow</option>
              <option value="webhook">Signed Webhook</option>
            </select>
            <input
              type="text"
              required
              value={intName}
              onChange={(e) => setIntName(e.target.value)}
              placeholder="Name (e.g. #it-alerts)"
              className="px-3 py-2 text-xs bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg"
            />
            <input
              type="url"
              required
              value={intUrl}
              onChange={(e) => setIntUrl(e.target.value)}
              placeholder="https://hooks.slack.com/..."
              className="px-3 py-2 text-xs font-mono bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg"
            />
            <input
              type="password"
              value={intSecret}
              onChange={(e) => setIntSecret(e.target.value)}
              placeholder="API Token / HMAC Secret"
              className="px-3 py-2 text-xs bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg"
            />
            <button
              type="submit"
              className="flex items-center justify-center gap-1 px-4 py-2 bg-brand-primary text-white text-xs font-bold rounded-lg"
            >
              <PlusIcon className="w-4 h-4" />
              Connect
            </button>
          </form>
        </div>
      </Card>
    </div>
  );
};

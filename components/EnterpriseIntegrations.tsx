import React, { useState, useEffect, useCallback } from 'react';
import { Card } from './common/Card';
import { TrashIcon, PlusIcon } from './icons/Icons';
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

  const [issuerUrl, setIssuerUrl] = useState('');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [allowedDomains, setAllowedDomains] = useState('');
  const [ssoEnabled, setSsoEnabled] = useState(false);
  const [scimToken, setScimToken] = useState<string | null>(null);

  const [integrations, setIntegrations] = useState<
    Array<{ id: string; type: string; name: string; endpointUrl: string; enabled: boolean }>
  >([]);
  const [intType, setIntType] = useState<'slack' | 'teams' | 'clickup' | 'jira' | 'servicenow' | 'webhook'>(
    'slack'
  );
  const [intName, setIntName] = useState('');
  const [intUrl, setIntUrl] = useState('');
  const [intSecret, setIntSecret] = useState('');

  // Identity Action Connector (Entra ID / Okta / Google / Simulation)
  const [idProvider, setIdProvider] = useState<'simulation' | 'entra_id' | 'okta' | 'google_workspace'>('simulation');
  const [idTenant, setIdTenant] = useState('');
  const [idClientId, setIdClientId] = useState('');
  const [idSecret, setIdSecret] = useState('');
  const [idHasSecret, setIdHasSecret] = useState(false);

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
        const idConn = await apiClient.getIdentityConnector().catch(() => null);
        if (idConn) {
          setIdProvider(idConn.provider);
          setIdTenant(idConn.tenantOrDomain || '');
          setIdClientId(idConn.clientId || '');
          setIdHasSecret(Boolean(idConn.hasSecret));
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
      if (res.ok) addToast('OIDC discovery verified', 'success');
      else addToast(res.error || 'Discovery failed', 'error');
    } catch (err) {
      addToast((err as Error).message, 'error');
    }
  };

  const handleRotateScim = async () => {
    try {
      const res = await apiClient.rotateScimToken();
      setScimToken(res.scimToken);
      addToast('New SCIM 2.0 bearer token generated', 'success');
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
      addToast(`Connected ${created.name}`, 'success');
    } catch (err) {
      addToast((err as Error).message, 'error');
    }
  };

  const handleDeleteIntegration = async (id: string) => {
    await apiClient.deleteIntegration(id);
    setIntegrations((prev) => prev.filter((i) => i.id !== id));
    addToast('Integration removed', 'info');
  };

  const handleSaveIdentityConnector = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const saved = await apiClient.saveIdentityConnector({
        provider: idProvider,
        tenantOrDomain: idTenant,
        clientId: idClientId,
        secret: idSecret.trim() || undefined,
        enabled: true,
      });
      setIdHasSecret(Boolean(saved.hasSecret));
      setIdSecret('');
      addToast(`Saved Identity Action Connector (${idProvider})`, 'success');
    } catch (err) {
      addToast((err as Error).message, 'error');
    }
  };

  if (!isOrgAdmin) return null;

  return (
    <div className="space-y-6">
      <Card className="p-0 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A]">
          <h2 className="text-xs font-mono uppercase tracking-wider text-[#71717A]">
            Identity: OIDC SSO &amp; SCIM 2.0
          </h2>
        </div>

        <div className="p-5 space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-mono text-[#71717A]">QUICK PRESETS:</span>
            <button
              type="button"
              onClick={() => {
                setIssuerUrl('https://login.microsoftonline.com/common/v2.0');
                setSsoEnabled(true);
                addToast('Filled Microsoft Entra ID OIDC issuer preset (replace "common" with your Tenant ID for single-tenant)', 'info');
              }}
              className="px-2.5 py-1 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[11px] font-medium text-[#111113] dark:text-[#F4F4F5] hover:border-[#111113] dark:hover:border-white"
            >
              Microsoft Entra ID (M365)
            </button>
            <button
              type="button"
              onClick={() => {
                setIssuerUrl('https://accounts.google.com');
                setSsoEnabled(true);
                addToast('Filled Google Workspace OIDC issuer preset', 'info');
              }}
              className="px-2.5 py-1 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[11px] font-medium text-[#111113] dark:text-[#F4F4F5] hover:border-[#111113] dark:hover:border-white"
            >
              Google Workspace
            </button>
            <button
              type="button"
              onClick={() => {
                setIssuerUrl('https://your-domain.okta.com/oauth2/default');
                setSsoEnabled(true);
                addToast('Filled Okta OIDC issuer preset', 'info');
              }}
              className="px-2.5 py-1 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[11px] font-medium text-[#111113] dark:text-[#F4F4F5] hover:border-[#111113] dark:hover:border-white"
            >
              Okta
            </button>
          </div>
          <form onSubmit={handleSaveSso} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-[#52525B] dark:text-[#A1A1AA] mb-1">
                  OIDC Issuer URL (Entra ID / Okta / Google)
                </label>
                <input
                  type="url"
                  required
                  value={issuerUrl}
                  onChange={(e) => setIssuerUrl(e.target.value)}
                  placeholder="https://login.microsoftonline.com/<tenant>/v2.0"
                  className="w-full px-3 py-1.5 text-xs font-mono bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[#52525B] dark:text-[#A1A1AA] mb-1">
                  Client ID
                </label>
                <input
                  type="text"
                  required
                  value={clientId}
                  onChange={(e) => setClientId(e.target.value)}
                  placeholder="oidc-client-id"
                  className="w-full px-3 py-1.5 text-xs font-mono bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[#52525B] dark:text-[#A1A1AA] mb-1">
                  Client Secret (Optional for PKCE)
                </label>
                <input
                  type="password"
                  value={clientSecret}
                  onChange={(e) => setClientSecret(e.target.value)}
                  placeholder="Leave blank to keep existing"
                  className="w-full px-3 py-1.5 text-xs bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[#52525B] dark:text-[#A1A1AA] mb-1">
                  Allowed Email Domains
                </label>
                <input
                  type="text"
                  value={allowedDomains}
                  onChange={(e) => setAllowedDomains(e.target.value)}
                  placeholder="acme.com, subsidiary.com"
                  className="w-full px-3 py-1.5 text-xs bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-xs text-[#3F3F46] dark:text-[#D4D4D8]">
                <input
                  type="checkbox"
                  checked={ssoEnabled}
                  onChange={(e) => setSsoEnabled(e.target.checked)}
                  className="accent-[#111113]"
                />
                Enable OIDC SSO for this organization
              </label>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => void handleTestDiscovery()}
                  className="px-3 py-1.5 text-xs font-medium rounded-md border border-[#E6E5E0] dark:border-[#26262B] text-[#3F3F46] dark:text-[#D4D4D8] hover:bg-[#FAF9F7] dark:hover:bg-[#1D1D21]"
                >
                  Test discovery
                </button>
                <button
                  type="submit"
                  className="px-3.5 py-1.5 text-xs font-medium rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] hover:opacity-90"
                >
                  Save SSO
                </button>
              </div>
            </div>
          </form>

          <div className="pt-4 border-t border-[#E6E5E0] dark:border-[#26262B] flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="text-xs min-w-0">
              <p className="font-medium text-[#111113] dark:text-[#F4F4F5]">
                SCIM 2.0 Provisioning Endpoint
              </p>
              <code className="block mt-1 font-mono text-[11px] text-[#71717A] break-all">
                {apiClient.getServerUrl()}/scim/v2/Users
              </code>
              {scimToken && (
                <code className="block mt-2 p-2 rounded bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-amber-900 dark:text-amber-200 font-mono text-[11px] break-all">
                  Bearer {scimToken}
                </code>
              )}
            </div>
            <button
              type="button"
              onClick={() => void handleRotateScim()}
              className="px-3 py-1.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#18181B] text-xs font-medium text-[#111113] dark:text-[#F4F4F5] hover:bg-[#FAF9F7] dark:hover:bg-[#1F1F24] shrink-0 self-start"
            >
              Generate SCIM token
            </button>
          </div>
        </div>
      </Card>

      <Card className="p-0 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A] flex items-center justify-between">
          <h2 className="text-xs font-mono uppercase tracking-wider text-[#71717A]">
            Identity Action Connector (Unlock / MFA / Password / Licenses)
          </h2>
          <span className="text-[10px] font-mono text-[#71717A]">
            {idProvider === 'simulation' ? 'SAFE DRY-RUN' : idHasSecret ? 'LIVE READY' : 'KEY NEEDED'}
          </span>
        </div>
        <form onSubmit={handleSaveIdentityConnector} className="p-5 space-y-4">
          <p className="text-xs text-[#52525B] dark:text-[#A1A1AA]">
            Lets IT engineers execute 1-click account unlock, session revocation, password reset, MFA reset, and license checks directly from tickets.
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-[#52525B] dark:text-[#A1A1AA] mb-1">
                Directory Provider
              </label>
              <select
                value={idProvider}
                onChange={(e) => setIdProvider(e.target.value as any)}
                className="w-full px-3 py-1.5 text-xs bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
              >
                <option value="simulation">Simulation / Dry-Run (Safe Testing)</option>
                <option value="entra_id">Microsoft Entra ID (Graph API)</option>
                <option value="okta">Okta Directory API</option>
                <option value="google_workspace">Google Workspace Admin SDK</option>
              </select>
            </div>
            {idProvider !== 'simulation' && (
              <>
                <div>
                  <label className="block text-[11px] font-medium text-[#52525B] dark:text-[#A1A1AA] mb-1">
                    {idProvider === 'entra_id'
                      ? 'Azure Tenant ID'
                      : idProvider === 'okta'
                      ? 'Okta Org URL (e.g. company.okta.com)'
                      : 'Google Workspace Domain'}
                  </label>
                  <input
                    type="text"
                    value={idTenant}
                    onChange={(e) => setIdTenant(e.target.value)}
                    placeholder={idProvider === 'okta' ? 'acme.okta.com' : 'tenant-id'}
                    className="w-full px-3 py-1.5 text-xs font-mono bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
                  />
                </div>
                {idProvider === 'entra_id' && (
                  <div>
                    <label className="block text-[11px] font-medium text-[#52525B] dark:text-[#A1A1AA] mb-1">
                      App Registration Client ID
                    </label>
                    <input
                      type="text"
                      value={idClientId}
                      onChange={(e) => setIdClientId(e.target.value)}
                      placeholder="graph-client-id"
                      className="w-full px-3 py-1.5 text-xs font-mono bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
                    />
                  </div>
                )}
                <div>
                  <label className="block text-[11px] font-medium text-[#52525B] dark:text-[#A1A1AA] mb-1">
                    {idProvider === 'okta'
                      ? 'Okta SSWS API Token'
                      : idProvider === 'entra_id'
                      ? 'Client Secret'
                      : 'Admin OAuth Token'}
                  </label>
                  <input
                    type="password"
                    value={idSecret}
                    onChange={(e) => setIdSecret(e.target.value)}
                    placeholder={idHasSecret ? 'Stored (enter new secret to rotate)' : 'Paste secret token'}
                    className="w-full px-3 py-1.5 text-xs font-mono bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
                  />
                </div>
              </>
            )}
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              className="px-3.5 py-1.5 text-xs font-medium rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] hover:opacity-90"
            >
              Save Identity Connector
            </button>
          </div>
        </form>
      </Card>

      <Card className="p-0 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A]">
          <h2 className="text-xs font-mono uppercase tracking-wider text-[#71717A]">
            Outbound ChatOps &amp; Task Sync (Slack, Teams, ClickUp, Jira, ServiceNow)
          </h2>
        </div>

        <div className="p-5 space-y-4">
          {integrations.length > 0 && (
            <div className="divide-y divide-[#E6E5E0] dark:divide-[#26262B]">
              {integrations.map((item) => (
                <div key={item.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-medium text-[#111113] dark:text-[#F4F4F5]">
                        {item.name}
                      </span>
                      <span className="px-1.5 py-0.5 text-[10px] font-mono uppercase rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[#71717A]">
                        {item.type}
                      </span>
                    </div>
                    <p className="text-[11px] font-mono text-[#71717A] truncate max-w-md mt-0.5">
                      {item.endpointUrl}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteIntegration(item.id)}
                    className="p-1.5 text-[#71717A] hover:text-red-600"
                    aria-label={`Remove ${item.name}`}
                  >
                    <TrashIcon className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <form onSubmit={handleAddIntegration} className="grid grid-cols-1 md:grid-cols-5 gap-2">
            <select
              value={intType}
              onChange={(e) => setIntType(e.target.value as any)}
              className="px-2.5 py-1.5 text-xs bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
            >
              <option value="slack">Slack Webhook</option>
              <option value="teams">Microsoft Teams</option>
              <option value="clickup">ClickUp List API v2</option>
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
              className="px-2.5 py-1.5 text-xs bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
            />
            <input
              type="url"
              required
              value={intUrl}
              onChange={(e) => setIntUrl(e.target.value)}
              placeholder="https://hooks.slack.com/..."
              className="px-2.5 py-1.5 text-xs font-mono bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
            />
            <input
              type="password"
              value={intSecret}
              onChange={(e) => setIntSecret(e.target.value)}
              placeholder="Token / HMAC secret"
              className="px-2.5 py-1.5 text-xs bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
            />
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-1 px-3 py-1.5 bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium rounded-md hover:opacity-90"
            >
              <PlusIcon className="w-3.5 h-3.5" />
              Connect
            </button>
          </form>
        </div>
      </Card>
    </div>
  );
};

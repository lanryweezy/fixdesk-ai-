import React, { useState } from 'react';
import { FixDeskApiClient, getDefaultServerUrl } from '../services/apiClient';

interface LandingPageProps {
  onOpenAuth: (mode: 'login' | 'register') => void;
  onContinueOffline: () => void;
  onStartDemoSandbox?: () => Promise<void> | void;
}

const COMPARISON_ROWS = [
  {
    feature: 'Autonomous Tier-1 AI resolution (escalates only when needed)',
    fixdesk: 'Built-in (RAG + playbooks)',
    anydesk: 'No',
    rustdesk: 'No',
    meshAction1: 'Scripting only',
  },
  {
    feature: 'Two-way Teams, Skype & Slack support bot',
    fixdesk: 'Native webhook endpoints',
    anydesk: 'No',
    rustdesk: 'No',
    meshAction1: 'Alerts only',
  },
  {
    feature: 'Remote control engine & endpoint agent',
    fixdesk: 'WebRTC + Rust agent (817 KB)',
    anydesk: 'Proprietary DeskRT',
    rustdesk: 'Rust native (AGPL)',
    meshAction1: 'Web / Agent',
  },
  {
    feature: 'Adaptive bandwidth (480p-1080p), clipboard & P2P file transfer',
    fixdesk: 'Included',
    anydesk: 'Paid tiers',
    rustdesk: 'Included',
    meshAction1: 'Included',
  },
  {
    feature: 'Explicit user consent + OS Kill Switch (Ctrl+Shift+Esc)',
    fixdesk: 'Enforced by default',
    anydesk: 'Optional',
    rustdesk: 'Optional',
    meshAction1: 'Optional',
  },
  {
    feature: 'Device grouping, tags & fleet batch playbooks',
    fixdesk: 'Included',
    anydesk: 'Enterprise tier',
    rustdesk: 'Pro tier',
    meshAction1: 'Included',
  },
  {
    feature: 'Self-hosted Docker / Kubernetes + OIDC SSO + SCIM 2.0',
    fixdesk: 'Included (or one-time license)',
    anydesk: 'Enterprise quote',
    rustdesk: 'Pro license',
    meshAction1: 'MeshCentral / Paid',
  },
];

export const LandingPage: React.FC<LandingPageProps> = ({
  onOpenAuth,
  onContinueOffline,
  onStartDemoSandbox,
}) => {
  const [billingMode, setBillingMode] = useState<'saas' | 'perpetual'>('saas');
  const [annualBilling, setAnnualBilling] = useState(true);
  const [isLaunchingDemo, setIsLaunchingDemo] = useState(false);
  const [checkoutPlan, setCheckoutPlan] = useState<{ id: string; label: string; price: string } | null>(null);
  const [checkoutEmail, setCheckoutEmail] = useState('');
  const [checkoutProvider, setCheckoutProvider] = useState<'paystack' | 'lemonsqueezy'>('paystack');
  const [checkoutLoading, setCheckoutLoading] = useState(false);
  const [checkoutResultUrl, setCheckoutResultUrl] = useState<string | null>(null);
  const [checkoutError, setCheckoutError] = useState('');

  const handleCreateCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!checkoutPlan || !checkoutEmail.trim()) return;
    setCheckoutLoading(true);
    setCheckoutError('');
    setCheckoutResultUrl(null);
    try {
      const res = await FixDeskApiClient.createCheckoutSession(getDefaultServerUrl(), {
        provider: checkoutProvider,
        planId: checkoutPlan.id,
        email: checkoutEmail.trim(),
      });
      setCheckoutResultUrl(res.checkoutUrl);
    } catch (err) {
      setCheckoutError((err as Error).message || 'Could not initialize checkout.');
    } finally {
      setCheckoutLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FAF9F7] text-[#111113] font-sans selection:bg-[#111113] selection:text-white">
      {/* Top Navigation */}
      <header className="sticky top-0 z-30 bg-[#FAF9F7]/90 backdrop-blur border-b border-[#E6E5E0]">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-6 h-6 bg-[#111113] rounded-sm flex items-center justify-center text-white font-mono text-xs font-bold">
              F
            </div>
            <span className="font-semibold tracking-tight text-base">FixDesk</span>
            <span className="hidden sm:inline-block ml-1 px-1.5 py-0.5 text-[10px] font-mono uppercase tracking-wider border border-[#D4D3CE] text-[#52525B] rounded">
              v0.3
            </span>
          </div>

          <nav className="hidden md:flex items-center gap-7 text-sm text-[#52525B]">
            <a href="#workflow" className="hover:text-[#111113] transition-colors">
              How it works
            </a>
            <a href="#ai" className="hover:text-[#111113] transition-colors">
              AI Stack
            </a>
            <a href="#compare" className="hover:text-[#111113] transition-colors">
              Compare
            </a>
            <a href="#pricing" className="hover:text-[#111113] transition-colors">
              Pricing
            </a>
            <a href="#deploy" className="hover:text-[#111113] transition-colors">
              Deployment
            </a>
            <a href="#downloads" className="hover:text-[#111113] transition-colors">
              Download
            </a>
          </nav>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => onOpenAuth('login')}
              className="px-3.5 py-1.5 text-sm font-medium text-[#3F3F46] hover:text-[#111113] transition-colors"
            >
              Sign in
            </button>
            <button
              type="button"
              onClick={() => onOpenAuth('register')}
              className="px-4 py-2 text-sm font-medium bg-[#111113] text-white rounded-md hover:bg-[#27272A] transition-colors"
            >
              Create workspace
            </button>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section className="border-b border-[#E6E5E0]">
        <div className="max-w-6xl mx-auto px-6 py-20 lg:py-28 grid grid-cols-1 lg:grid-cols-12 gap-12 items-start">
          <div className="lg:col-span-7 space-y-6">
            <div className="inline-flex items-center gap-2 px-2.5 py-1 border border-[#DCDCD6] bg-white rounded-full text-xs font-mono text-[#3F3F46]">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-600" />
              Autonomous IT Operations + Native Rust Remote Control
            </div>

            <h1 className="text-4xl sm:text-5xl lg:text-[54px] font-semibold tracking-[-0.03em] leading-[1.06] text-[#09090B]">
              Fix IT tickets autonomously. Escalate to humans only when needed.
            </h1>

            <p className="text-lg text-[#52525B] leading-relaxed max-w-xl">
              Employees message FixDesk in Microsoft Teams, Skype, Slack, or the desktop tray.
              Your organization&apos;s AI checks verified runbooks, executes allowlisted OS
              diagnostics, and closes Tier-1 tickets automatically, handing off to an IT engineer
              with live Rust-powered remote desktop only when human intervention is required.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => onOpenAuth('register')}
                className="px-5 py-2.5 bg-[#111113] text-white text-sm font-medium rounded-md hover:bg-[#27272A] transition-colors"
              >
                Start free (up to 15 endpoints)
              </button>
              {onStartDemoSandbox && (
                <button
                  type="button"
                  disabled={isLaunchingDemo}
                  onClick={async () => {
                    setIsLaunchingDemo(true);
                    try {
                      await onStartDemoSandbox();
                    } finally {
                      setIsLaunchingDemo(false);
                    }
                  }}
                  className="px-5 py-2.5 bg-white border border-[#111113] text-[#111113] text-sm font-medium rounded-md hover:bg-[#F4F3EF] transition-colors disabled:opacity-50"
                >
                  {isLaunchingDemo ? 'Starting Sandbox...' : 'Try Live Sandbox (No Signup)'}
                </button>
              )}
              <a
                href="#pricing"
                className="px-5 py-2.5 bg-white border border-[#D4D3CE] text-[#111113] text-sm font-medium rounded-md hover:border-[#111113] transition-colors"
              >
                View SaaS &amp; one-time pricing
              </a>
              <button
                type="button"
                onClick={onContinueOffline}
                className="px-3 py-2.5 text-xs font-mono text-[#52525B] hover:text-[#111113] underline underline-offset-4"
              >
                Open standalone local mode
              </button>
            </div>

            <div className="pt-6 grid grid-cols-3 gap-6 border-t border-[#E6E5E0] max-w-lg">
              <div>
                <p className="font-mono text-xs text-[#71717A] uppercase">Endpoint footprint</p>
                <p className="text-sm font-semibold mt-1">817 KB Rust agent</p>
              </div>
              <div>
                <p className="font-mono text-xs text-[#71717A] uppercase">Chat channels</p>
                <p className="text-sm font-semibold mt-1">Teams, Skype, Slack</p>
              </div>
              <div>
                <p className="font-mono text-xs text-[#71717A] uppercase">Licensing</p>
                <p className="text-sm font-semibold mt-1">Cloud or one-time</p>
              </div>
            </div>
          </div>

          {/* Live Technical Architecture Trace */}
          <div className="lg:col-span-5">
            <div className="bg-white border border-[#DFDFDA] rounded-lg shadow-[0_1px_2px_rgba(0,0,0,0.04)] overflow-hidden">
              <div className="px-4 py-2.5 border-b border-[#ECECE7] bg-[#F5F4F0] flex items-center justify-between">
                <span className="font-mono text-[11px] text-[#52525B]">
                  pipeline / autonomous-tier1-resolution
                </span>
                <span className="font-mono text-[10px] text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">
                  ACTIVE
                </span>
              </div>
              <div className="p-5 font-mono text-xs space-y-4 text-[#27272A]">
                <div className="space-y-1">
                  <div className="text-[10px] uppercase tracking-wider text-[#71717A]">
                    01. Inbound (Teams / Skype / Slack / Tray)
                  </div>
                  <div className="p-2.5 bg-[#FAF9F7] border border-[#ECECE7] rounded">
                    &quot;WireGuard VPN drops every 5 mins on ACME-WIN-14&quot;
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="text-[10px] uppercase tracking-wider text-[#71717A]">
                    02. Org RAG + Safe OS Playbook (pb-net-diag)
                  </div>
                  <div className="p-2.5 bg-[#111113] text-[#E4E4E7] rounded space-y-1 text-[11px]">
                    <div>$ ipconfig /all &rarr; DNS stale (10.0.1.x redacted)</div>
                    <div>$ nslookup internal.acme &rarr; timeout</div>
                    <div className="text-emerald-400">
                      KB Match SOL-84A2 (score 0.89): Reset adapter DNS
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  <div className="p-3 border border-emerald-200 bg-emerald-50/50 rounded">
                    <div className="text-[10px] font-bold text-emerald-800 uppercase">
                      Confidence &ge; 0.72
                    </div>
                    <div className="text-[11px] text-[#27272A] mt-1">
                      AI resolves &amp; replies directly in employee chat.
                    </div>
                  </div>
                  <div className="p-3 border border-amber-200 bg-amber-50/50 rounded">
                    <div className="text-[10px] font-bold text-amber-800 uppercase">
                      Cannot Fix / Hardware
                    </div>
                    <div className="text-[11px] text-[#27272A] mt-1">
                      Routes to least-loaded engineer + 1-click WebRTC remote.
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Core Pillars */}
      <section id="workflow" className="border-b border-[#E6E5E0]">
        <div className="max-w-6xl mx-auto px-6 py-20">
          <div className="max-w-2xl mb-14">
            <p className="font-mono text-xs uppercase tracking-wider text-[#71717A]">
              Architecture
            </p>
            <h2 className="text-3xl font-semibold tracking-tight mt-2">
              Built for real IT queues, not demo chatbots.
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 border-t border-l border-[#E6E5E0]">
            <div className="p-8 border-r border-b border-[#E6E5E0] bg-white">
              <p className="font-mono text-xs text-[#71717A]">01 / FIX FIRST</p>
              <h3 className="text-lg font-semibold mt-3">
                Autonomous Tier-1 with hard guardrails
              </h3>
              <p className="text-sm text-[#52525B] mt-2 leading-relaxed">
                Every ticket runs against your organization&apos;s vector-indexed Knowledge Base
                and allowlisted OS diagnostic playbooks. Shell metacharacters are rejected,
                PII is scrubbed before prompts leave the server, and low-confidence or hardware
                cases escalate straight to the least-loaded engineer.
              </p>
            </div>

            <div className="p-8 border-r border-b border-[#E6E5E0] bg-white">
              <p className="font-mono text-xs text-[#71717A]">02 / CHATOPS</p>
              <h3 className="text-lg font-semibold mt-3">
                Two-way Skype, Microsoft Teams &amp; Slack
              </h3>
              <p className="text-sm text-[#52525B] mt-2 leading-relaxed">
                Employees stay in Microsoft Teams, Skype, or Slack. FixDesk maintains threaded
                ticket state automatically, resolving routine issues in chat and pinging IT
                channels with full diagnostic transcripts when escalating to a human.
              </p>
            </div>

            <div className="p-8 border-r border-b border-[#E6E5E0] bg-white">
              <p className="font-mono text-xs text-[#71717A]">03 / REMOTE &amp; FLEET</p>
              <h3 className="text-lg font-semibold mt-3">
                Rust-backed remote desktop &amp; fleet control
              </h3>
              <p className="text-sm text-[#52525B] mt-2 leading-relaxed">
                Encrypted WebRTC with STUN/TURN traversal, adaptive 480p-1080p quality,
                multi-monitor switching, clipboard sync, P2P file transfer, session video
                recording, explicit user consent, and an instant Ctrl+Shift+Esc kill switch.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* AI Architecture & Models */}
      <section id="ai" className="border-b border-[#E6E5E0] bg-white">
        <div className="max-w-6xl mx-auto px-6 py-20">
          <div className="max-w-2xl mb-12">
            <p className="font-mono text-xs uppercase tracking-wider text-[#71717A]">
              AI Model Stack
            </p>
            <h2 className="text-3xl font-semibold tracking-tight mt-2">
              Fast multimodal reasoning with zero vendor lock-in.
            </h2>
            <p className="text-sm text-[#52525B] mt-2 leading-relaxed">
              FixDesk separates reasoning, retrieval, and execution so you get sub-second ticket
              triage at pennies per incident, or bring your own API key in self-hosted deployments.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
            <div className="p-6 rounded-lg border border-[#E6E5E0] bg-[#FAF9F7]">
              <p className="font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
                Zero-Dependency Engine
              </p>
              <h3 className="text-sm font-semibold mt-2">FixDesk Built-in IT AI</h3>
              <p className="text-xs text-[#52525B] mt-2 leading-relaxed">
                Works out of the box with zero external API keys: 12 verified IT runbook domains,
                128-dim local semantic RAG, and hard hardware/security escalation guardrails.
              </p>
            </div>

            <div className="p-6 rounded-lg border border-[#E6E5E0] bg-[#FAF9F7]">
              <p className="font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
                Multi-Provider LLMs
              </p>
              <h3 className="text-sm font-semibold mt-2">OpenAI, Claude, Gemini &amp; Ollama</h3>
              <p className="text-xs text-[#52525B] mt-2 leading-relaxed">
                Switch models anytime in Settings: OpenAI GPT-4o, Anthropic Claude, Google Gemini,
                Groq/OpenRouter, or local Ollama for 100% air-gapped networks.
              </p>
            </div>

            <div className="p-6 rounded-lg border border-[#E6E5E0] bg-[#FAF9F7]">
              <p className="font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
                Computer-Use Planner
              </p>
              <h3 className="text-sm font-semibold mt-2">Pluggable Action Interface</h3>
              <p className="text-xs text-[#52525B] mt-2 leading-relaxed">
                Action plans flow through a strict JSON schema into our native Rust input sidecar,
                keeping model providers completely decoupled from endpoint execution.
              </p>
            </div>

            <div className="p-6 rounded-lg border border-[#E6E5E0] bg-[#FAF9F7]">
              <p className="font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
                Privacy &amp; BYOK
              </p>
              <h3 className="text-sm font-semibold mt-2">Pre-Prompt PII Scrubbing</h3>
              <p className="text-xs text-[#52525B] mt-2 leading-relaxed">
                Emails, tokens, IPs, and sensitive IDs are redacted before leaving your server.
                Self-hosted buyers plug in their own keys or Ollama with $0 AI markup.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Honest Comparison Table */}
      <section id="compare" className="border-b border-[#E6E5E0]">
        <div className="max-w-6xl mx-auto px-6 py-20">
          <div className="max-w-2xl mb-10">
            <p className="font-mono text-xs uppercase tracking-wider text-[#71717A]">
              Comparison
            </p>
            <h2 className="text-3xl font-semibold tracking-tight mt-2">
              Remote access, endpoint management, and AI triage in one stack.
            </h2>
            <p className="text-sm text-[#52525B] mt-2">
              Instead of paying separately for a ticketing tool, a remote viewer, and an RMM
              scripting tool, FixDesk unifies them around an AI-first resolution loop.
            </p>
          </div>

          <div className="overflow-x-auto border border-[#E6E5E0] rounded-lg bg-white">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="bg-[#FAF9F7] border-b border-[#E6E5E0] font-mono text-[11px] uppercase tracking-wider text-[#52525B]">
                  <th className="py-3.5 px-4">Capability</th>
                  <th className="py-3.5 px-4 text-[#09090B] bg-[#F2F1EC]">FixDesk AI</th>
                  <th className="py-3.5 px-4">AnyDesk / TeamViewer</th>
                  <th className="py-3.5 px-4">RustDesk / VNC</th>
                  <th className="py-3.5 px-4">MeshCentral / Action1</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#ECECE7]">
                {COMPARISON_ROWS.map((row) => (
                  <tr key={row.feature} className="hover:bg-[#FAF9F7]/60">
                    <td className="py-3.5 px-4 font-medium text-[#111113]">{row.feature}</td>
                    <td className="py-3.5 px-4 font-semibold text-[#09090B] bg-[#F8F7F4]">
                      {row.fixdesk}
                    </td>
                    <td className="py-3.5 px-4 text-[#52525B]">{row.anydesk}</td>
                    <td className="py-3.5 px-4 text-[#52525B]">{row.rustdesk}</td>
                    <td className="py-3.5 px-4 text-[#52525B]">{row.meshAction1}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Pricing Section: Cloud SaaS + One-Time Perpetual Licenses */}
      <section id="pricing" className="border-b border-[#E6E5E0] bg-white">
        <div className="max-w-6xl mx-auto px-6 py-20">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 mb-12">
            <div className="max-w-xl">
              <p className="font-mono text-xs uppercase tracking-wider text-[#71717A]">
                Pricing
              </p>
              <h2 className="text-3xl font-semibold tracking-tight mt-2">
                Managed Cloud SaaS or One-Time Self-Hosted License.
              </h2>
              <p className="text-sm text-[#52525B] mt-2">
                Unlimited IT technicians on every paid plan. Pay per managed endpoint in the cloud,
                or buy a perpetual self-hosted license once and run it on your own infrastructure.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="inline-flex p-1 rounded-md border border-[#E6E5E0] bg-[#FAF9F7]">
                <button
                  type="button"
                  onClick={() => setBillingMode('saas')}
                  className={`px-3.5 py-1.5 text-xs font-medium rounded transition-colors ${
                    billingMode === 'saas'
                      ? 'bg-[#111113] text-white'
                      : 'text-[#52525B] hover:text-[#111113]'
                  }`}
                >
                  Cloud SaaS
                </button>
                <button
                  type="button"
                  onClick={() => setBillingMode('perpetual')}
                  className={`px-3.5 py-1.5 text-xs font-medium rounded transition-colors ${
                    billingMode === 'perpetual'
                      ? 'bg-[#111113] text-white'
                      : 'text-[#52525B] hover:text-[#111113]'
                  }`}
                >
                  One-Time Self-Hosted
                </button>
              </div>

              {billingMode === 'saas' && (
                <button
                  type="button"
                  onClick={() => setAnnualBilling((v) => !v)}
                  className="px-3 py-1.5 rounded-md border border-[#E6E5E0] bg-white text-xs font-mono text-[#3F3F46] hover:border-[#111113]"
                >
                  {annualBilling ? 'Annual (-20%)' : 'Monthly'}
                </button>
              )}
            </div>
          </div>

          {billingMode === 'saas' ? (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {/* Starter Free */}
              <div className="p-7 rounded-lg border border-[#E6E5E0] bg-[#FAF9F7] flex flex-col justify-between">
                <div>
                  <div className="font-mono text-xs uppercase tracking-wider text-[#71717A]">
                    Starter
                  </div>
                  <div className="mt-3 flex items-baseline gap-1">
                    <span className="text-3xl font-semibold tracking-tight">$0</span>
                    <span className="text-xs text-[#71717A]">/ forever</span>
                  </div>
                  <p className="text-xs text-[#52525B] mt-2">
                    For small teams testing autonomous triage and remote support.
                  </p>
                  <ul className="mt-6 space-y-2.5 text-xs text-[#27272A]">
                    <li>Up to 15 enrolled endpoints</li>
                    <li>Up to 2 IT technicians</li>
                    <li>WebRTC remote desktop + Rust input sidecar</li>
                    <li>Ticketing, Knowledge Base &amp; allowlisted diagnostics</li>
                    <li>Bring your own Gemini API key (BYOK)</li>
                  </ul>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenAuth('register')}
                  className="mt-8 w-full py-2 px-4 rounded-md border border-[#D4D3CE] bg-white text-xs font-medium text-[#111113] hover:border-[#111113] transition-colors"
                >
                  Start free
                </button>
              </div>

              {/* Team Cloud */}
              <div className="p-7 rounded-lg border-2 border-[#111113] bg-white flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs uppercase tracking-wider text-[#111113]">
                      Team Cloud
                    </span>
                    <span className="font-mono text-[10px] uppercase px-2 py-0.5 rounded bg-[#111113] text-white">
                      Most popular
                    </span>
                  </div>
                  <div className="mt-3 flex items-baseline gap-1">
                    <span className="text-3xl font-semibold tracking-tight tabular-nums">
                      ${annualBilling ? '3.20' : '4'}
                    </span>
                    <span className="text-xs text-[#71717A]">/ endpoint / month</span>
                  </div>
                  <p className="text-xs text-[#52525B] mt-2">
                    Unlimited IT technicians. Minimum 25 endpoints (${annualBilling ? '80' : '100'}/mo).
                  </p>
                  <ul className="mt-6 space-y-2.5 text-xs text-[#27272A]">
                    <li>Autonomous Tier-1 AI Resolution (Gemini 2.5 Flash included)</li>
                    <li>Hosted FixDesk server + managed Coturn TURN relays</li>
                    <li>Two-way Microsoft Teams, Skype &amp; Slack bots</li>
                    <li>Fleet device groups &amp; batch OS playbooks</li>
                    <li>Session video recording, file transfer &amp; audit exports</li>
                  </ul>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenAuth('register')}
                  className="mt-8 w-full py-2 px-4 rounded-md bg-[#111113] text-white text-xs font-medium hover:bg-[#27272A] transition-colors"
                >
                  Create Team workspace
                </button>
              </div>

              {/* Enterprise Cloud */}
              <div className="p-7 rounded-lg border border-[#E6E5E0] bg-[#FAF9F7] flex flex-col justify-between">
                <div>
                  <div className="font-mono text-xs uppercase tracking-wider text-[#71717A]">
                    Enterprise
                  </div>
                  <div className="mt-3 flex items-baseline gap-1">
                    <span className="text-3xl font-semibold tracking-tight tabular-nums">
                      ${annualBilling ? '6.50' : '8'}
                    </span>
                    <span className="text-xs text-[#71717A]">/ endpoint / month</span>
                  </div>
                  <p className="text-xs text-[#52525B] mt-2">
                    For regulated organizations and 250+ device fleets.
                  </p>
                  <ul className="mt-6 space-y-2.5 text-xs text-[#27272A]">
                    <li>Everything in Team Cloud</li>
                    <li>OIDC PKCE SSO (Entra ID, Okta, Google) &amp; SCIM 2.0</li>
                    <li>Jira Service Management &amp; ServiceNow sync</li>
                    <li>Dedicated PostgreSQL + pgvector cluster</li>
                    <li>Custom model routing (Gemini / Claude / OpenAI / Ollama)</li>
                  </ul>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenAuth('register')}
                  className="mt-8 w-full py-2 px-4 rounded-md border border-[#D4D3CE] bg-white text-xs font-medium text-[#111113] hover:border-[#111113] transition-colors"
                >
                  Deploy Enterprise trial
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {/* SMB One-Time */}
              <div className="p-7 rounded-lg border border-[#E6E5E0] bg-[#FAF9F7] flex flex-col justify-between">
                <div>
                  <div className="font-mono text-xs uppercase tracking-wider text-[#71717A]">
                    SMB Perpetual
                  </div>
                  <div className="mt-3 flex items-baseline gap-1">
                    <span className="text-3xl font-semibold tracking-tight tabular-nums">$1,499</span>
                    <span className="text-xs text-[#71717A]">one-time</span>
                  </div>
                  <p className="text-xs text-[#52525B] mt-2">
                    Own forever on your own server. Zero monthly seat tax.
                  </p>
                  <ul className="mt-6 space-y-2.5 text-xs text-[#27272A]">
                    <li>Up to 100 enrolled endpoints, unlimited technicians</li>
                    <li>Docker Compose server + Coturn TURN + Rust agent</li>
                    <li>Teams, Skype &amp; Slack bots + autonomous AI triage</li>
                    <li>BYOK AI key (pay Google/OpenAI direct, $0 markup)</li>
                    <li>12 months of updates included (optional 20%/yr renewal)</li>
                  </ul>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setCheckoutPlan({ id: 'smb_perpetual', label: 'SMB Perpetual (100 endpoints)', price: '$1,499 one-time' })
                  }
                  className="mt-8 w-full py-2 px-4 rounded-md border border-[#111113] bg-white text-xs font-medium text-[#111113] hover:bg-[#111113] hover:text-white transition-colors"
                >
                  Buy SMB License (Instant Key)
                </button>
              </div>

              {/* Company Perpetual */}
              <div className="p-7 rounded-lg border-2 border-[#111113] bg-white flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs uppercase tracking-wider text-[#111113]">
                      Company Perpetual
                    </span>
                    <span className="font-mono text-[10px] uppercase px-2 py-0.5 rounded bg-[#111113] text-white">
                      Best value
                    </span>
                  </div>
                  <div className="mt-3 flex items-baseline gap-1">
                    <span className="text-3xl font-semibold tracking-tight tabular-nums">$4,999</span>
                    <span className="text-xs text-[#71717A]">one-time</span>
                  </div>
                  <p className="text-xs text-[#52525B] mt-2">
                    Replaces $20k+/yr TeamViewer + RMM subscriptions in one purchase.
                  </p>
                  <ul className="mt-6 space-y-2.5 text-xs text-[#27272A]">
                    <li>Up to 500 enrolled endpoints, unlimited technicians</li>
                    <li>OIDC SSO (Entra ID / Okta) + SCIM 2.0 provisioning</li>
                    <li>Jira Service Management &amp; ServiceNow integrations</li>
                    <li>Kubernetes + PostgreSQL + pgvector deployment kit</li>
                    <li>12 months of updates + guided deployment onboarding</li>
                  </ul>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setCheckoutPlan({ id: 'company_perpetual', label: 'Company Perpetual (500 endpoints)', price: '$4,999 one-time' })
                  }
                  className="mt-8 w-full py-2 px-4 rounded-md bg-[#111113] text-white text-xs font-medium hover:bg-[#27272A] transition-colors"
                >
                  Buy Company License (Instant Key)
                </button>
              </div>

              {/* Air-Gapped Site License */}
              <div className="p-7 rounded-lg border border-[#E6E5E0] bg-[#FAF9F7] flex flex-col justify-between">
                <div>
                  <div className="font-mono text-xs uppercase tracking-wider text-[#71717A]">
                    Site / Air-Gapped
                  </div>
                  <div className="mt-3 flex items-baseline gap-1">
                    <span className="text-3xl font-semibold tracking-tight tabular-nums">$14,999</span>
                    <span className="text-xs text-[#71717A]">one-time</span>
                  </div>
                  <p className="text-xs text-[#52525B] mt-2">
                    For MSPs, banks, defense, and private on-prem networks.
                  </p>
                  <ul className="mt-6 space-y-2.5 text-xs text-[#27272A]">
                    <li>Unlimited endpoints across multiple organizations</li>
                    <li>Air-gapped local LLM / Ollama + offline vector RAG</li>
                    <li>White-label branding &amp; custom signed Rust binaries</li>
                    <li>Source-available escrow access</li>
                    <li>Dedicated implementation engineer &amp; custom playbooks</li>
                  </ul>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenAuth('register')}
                  className="mt-8 w-full py-2 px-4 rounded-md border border-[#D4D3CE] bg-white text-xs font-medium text-[#111113] hover:border-[#111113] transition-colors"
                >
                  Contact for Site License
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Deployment Section */}
      <section id="deploy" className="border-b border-[#E6E5E0]">
        <div className="max-w-6xl mx-auto px-6 py-20">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-10">
            <div>
              <p className="font-mono text-xs uppercase tracking-wider text-[#71717A]">
                Deployment
              </p>
              <h2 className="text-3xl font-semibold tracking-tight mt-2">
                5-minute SMB launch or air-gapped Enterprise fleet.
              </h2>
              <p className="text-sm text-[#52525B] mt-3 leading-relaxed">
                Run multi-tenant on a single container with built-in SQLite + Coturn TURN relay,
                scale horizontally with PostgreSQL + pgvector and Kubernetes, and enroll laptops
                silently via Microsoft Intune, GPO, Jamf, or Kandji.
              </p>
              <ul className="mt-6 space-y-2.5 text-sm text-[#27272A]">
                <li className="flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#111113]" />
                  OIDC PKCE SSO (Microsoft Entra ID, Okta, Google Workspace)
                </li>
                <li className="flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#111113]" />
                  SCIM 2.0 automatic employee provisioning and deprovisioning
                </li>
                <li className="flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#111113]" />
                  Native Jira Service Management, ServiceNow, Slack, Teams, and Skype hooks
                </li>
              </ul>
            </div>

            <div className="space-y-4">
              <div className="bg-[#111113] text-[#F4F4F5] rounded-lg p-5 font-mono text-xs space-y-2">
                <div className="text-[#A1A1AA]"># Self-host server + Web Admin Portal + TURN relay</div>
                <div>docker compose --profile turn up -d</div>
                <div className="pt-3 text-[#A1A1AA]"># Zero-touch Windows fleet enrollment (Intune / GPO)</div>
                <div className="break-all">
                  .\deploy\install-windows.ps1 -ServerUrl &quot;https://support.acme.com&quot; -EnrollmentToken &quot;fxenroll_...&quot;
                </div>
                <div className="pt-3 text-[#A1A1AA]"># Zero-touch macOS fleet enrollment (Jamf / Kandji)</div>
                <div className="break-all">
                  sudo ./deploy/install-macos.sh &quot;https://support.acme.com&quot; &quot;fxenroll_...&quot;
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Direct Rust Desktop & Agent Download Center */}
      <section id="downloads" className="border-b border-[#E6E5E0] bg-white">
        <div className="max-w-6xl mx-auto px-6 py-20 space-y-8">
          <div className="max-w-2xl">
            <div className="font-mono text-xs uppercase tracking-wider text-[#71717A]">
              Native Rust Downloads (Zero Electron Bloat)
            </div>
            <h2 className="text-3xl font-semibold tracking-tight text-[#09090B] mt-2">
              Download the Rust Desktop App, Endpoint Agent, and Colab GPU Server
            </h2>
            <p className="text-sm text-[#52525B] mt-2 leading-relaxed">
              Served directly from your FixDesk server. Deploy lightweight Rust binaries across employee workstations or launch a $0/mo Google Colab GPU vision grounder for Computer-Use 5.0.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {[
              {
                id: 'fixdesk-agent-win64',
                badge: 'RUST AGENT',
                title: 'FixDesk Endpoint Agent (.exe)',
                desc: 'Native Rust Windows background service for live telemetry, patch management, PTY terminal, and allowlisted OS playbooks.',
                cta: 'Download fixdesk-agent.exe',
              },
              {
                id: 'fixdesk-input-win64',
                badge: 'COMPUTER-USE 5.0',
                title: 'Rust UIA + OCR Input Engine (.exe)',
                desc: '15 native OS input primitives, Windows UI Automation InvokePattern, WinRT OCR, window switcher, and atomic batches.',
                cta: 'Download fixdesk-input.exe',
              },
              {
                id: 'install-windows-ps1',
                badge: 'FLEET DEPLOY',
                title: 'Windows Silent Installer (.ps1)',
                desc: 'Zero-touch Intune / GPO PowerShell script that installs and enrolls endpoints silently in one command.',
                cta: 'Download install-windows.ps1',
              },
              {
                id: 'install-macos-sh',
                badge: 'MACOS / JAMF',
                title: 'macOS Fleet Installer (.sh)',
                desc: 'Automated LaunchDaemon enrollment script for MacBooks managed by Jamf, Kandji, or Mosyle.',
                cta: 'Download install-macos.sh',
              },
              {
                id: 'fixdesk-desktop-tauri',
                badge: 'RUST TAURI v2',
                title: 'FixDesk Desktop App (Tauri v2)',
                desc: 'Native ~10 MB Rust + WebView2 desktop shell replacing Electron. Run "npm run tauri:build" to package your signed installer.',
                cta: 'Download Desktop Installer',
              },
              {
                id: 'colab-gpu-notebook',
                badge: 'FREE COLAB GPU',
                title: 'Colab GPU Vision Notebook (.ipynb)',
                desc: 'Run 4-bit UI-TARS-1.5-7B or Qwen2.5-VL-7B on a free/Pro Google Colab GPU over a Cloudflare Tunnel for $0/mo API fees.',
                cta: 'Download Colab Notebook',
              },
            ].map((dl) => (
              <div
                key={dl.id}
                className="p-5 rounded-lg border border-[#E6E5E0] bg-[#FAF9F7] flex flex-col justify-between gap-4"
              >
                <div className="space-y-1.5">
                  <div className="font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
                    {dl.badge}
                  </div>
                  <h3 className="text-sm font-semibold text-[#111113]">{dl.title}</h3>
                  <p className="text-xs text-[#52525B] leading-relaxed">{dl.desc}</p>
                </div>
                <a
                  href={`/api/downloads/${dl.id}`}
                  download
                  className="inline-flex items-center justify-center px-3.5 py-2 text-xs font-medium rounded-md bg-[#111113] text-white hover:bg-[#27272A] transition-colors"
                >
                  {dl.cta}
                </a>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Footer CTA */}
      <footer className="py-16">
        <div className="max-w-6xl mx-auto px-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6">
          <div>
            <p className="text-lg font-semibold tracking-tight">Ready to deploy FixDesk?</p>
            <p className="text-sm text-[#52525B] mt-1">
              Create your organization workspace or sign in to an existing server.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => onOpenAuth('login')}
              className="px-4 py-2 text-sm font-medium border border-[#D4D3CE] bg-white rounded-md hover:border-[#111113] transition-colors"
            >
              Sign in
            </button>
            <button
              type="button"
              onClick={() => onOpenAuth('register')}
              className="px-5 py-2 text-sm font-medium bg-[#111113] text-white rounded-md hover:bg-[#27272A] transition-colors"
            >
              Create workspace
            </button>
          </div>
        </div>
      </footer>
      {checkoutPlan && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E6E5E0] rounded-lg p-6 max-w-md w-full space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-mono text-[10px] uppercase tracking-wider text-[#71717A]">
                  Instant License Delivery (FXLIC-...)
                </div>
                <h3 className="text-base font-semibold text-[#111113] mt-0.5">
                  {checkoutPlan.label} — {checkoutPlan.price}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  setCheckoutPlan(null);
                  setCheckoutResultUrl(null);
                  setCheckoutError('');
                }}
                className="text-xs text-[#71717A] hover:text-[#111113]"
              >
                Close
              </button>
            </div>
            <form onSubmit={handleCreateCheckout} className="space-y-3">
              <div>
                <label className="block font-mono text-[10px] uppercase text-[#71717A] mb-1">
                  Delivery Email (signed FXLIC key sent here automatically)
                </label>
                <input
                  type="email"
                  required
                  value={checkoutEmail}
                  onChange={(e) => setCheckoutEmail(e.target.value)}
                  placeholder="it-admin@company.com"
                  className="w-full px-3 py-2 text-xs rounded-md border border-[#DFDFDA] bg-[#FAF9F7] outline-none focus:border-[#111113]"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setCheckoutProvider('paystack')}
                  className={`py-2 px-3 rounded-md text-xs font-medium border ${
                    checkoutProvider === 'paystack'
                      ? 'bg-[#111113] text-white border-[#111113]'
                      : 'bg-white text-[#3F3F46] border-[#DFDFDA]'
                  }`}
                >
                  Paystack (NGN / Card)
                </button>
                <button
                  type="button"
                  onClick={() => setCheckoutProvider('lemonsqueezy')}
                  className={`py-2 px-3 rounded-md text-xs font-medium border ${
                    checkoutProvider === 'lemonsqueezy'
                      ? 'bg-[#111113] text-white border-[#111113]'
                      : 'bg-white text-[#3F3F46] border-[#DFDFDA]'
                  }`}
                >
                  LemonSqueezy (USD / Global)
                </button>
              </div>
              {checkoutError && (
                <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded p-2">
                  {checkoutError}
                </div>
              )}
              {checkoutResultUrl ? (
                <div className="p-3 rounded-md bg-emerald-50 border border-emerald-200 space-y-2 text-xs">
                  <div className="font-medium text-emerald-900">
                    Checkout session ready. Complete payment to receive your signed FXLIC-... key automatically:
                  </div>
                  <a
                    href={checkoutResultUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="block w-full text-center py-2 px-3 rounded bg-[#111113] text-white font-medium hover:opacity-90"
                  >
                    Proceed to {checkoutProvider === 'paystack' ? 'Paystack' : 'LemonSqueezy'} Checkout &rarr;
                  </a>
                </div>
              ) : (
                <button
                  type="submit"
                  disabled={checkoutLoading}
                  className="w-full py-2.5 rounded-md bg-[#111113] text-white text-xs font-medium hover:bg-[#27272A] disabled:opacity-50"
                >
                  {checkoutLoading ? 'Preparing checkout...' : 'Continue to Payment'}
                </button>
              )}
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

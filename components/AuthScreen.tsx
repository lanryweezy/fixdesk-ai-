import React, { useState } from 'react';
import { Card } from './common/Card';
import { BrainCircuit, ShieldCheckIcon } from './icons/Icons';
import {
  FixDeskApiClient,
  getDefaultServerUrl,
  type AuthSession,
} from '../services/apiClient';

interface AuthScreenProps {
  initialMode?: 'login' | 'register';
  onAuthenticated: (session: AuthSession) => void;
  onContinueOffline: () => void;
  onBackToLanding?: () => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  initialMode = 'login',
  onAuthenticated,
  onContinueOffline,
  onBackToLanding,
}) => {
  const [mode, setMode] = useState<'login' | 'register'>(initialMode);
  const [serverUrl, setServerUrl] = useState(getDefaultServerUrl());
  const [organizationName, setOrganizationName] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setIsSubmitting(true);
    try {
      const session =
        mode === 'register'
          ? await FixDeskApiClient.register(serverUrl, {
              organizationName,
              name,
              email,
              password,
            })
          : await FixDeskApiClient.login(serverUrl, { email, password });
      onAuthenticated(session);
    } catch (err) {
      setError((err as Error).message || 'Authentication failed');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-100 dark:bg-slate-900 p-4 font-sans">
      <Card className="max-w-md w-full p-8 shadow-2xl">
        <div className="text-center mb-6">
          <BrainCircuit className="w-12 h-12 text-brand-primary mx-auto mb-3" />
          <h1 className="text-2xl font-black text-slate-800 dark:text-slate-100">
            FixDesk AI Platform
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            {mode === 'login'
              ? 'Sign in to your organization workspace'
              : 'Create a new SMB or Enterprise IT organization'}
          </p>
        </div>

        <div className="flex bg-slate-100 dark:bg-slate-800 p-1 rounded-xl mb-6">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError('');
            }}
            className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all ${
              mode === 'login'
                ? 'bg-white dark:bg-slate-700 text-brand-primary shadow-sm'
                : 'text-slate-500'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('register');
              setError('');
            }}
            className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all ${
              mode === 'register'
                ? 'bg-white dark:bg-slate-700 text-brand-primary shadow-sm'
                : 'text-slate-500'
            }`}
          >
            Create Organization
          </button>
        </div>

        {error && (
          <div className="mb-4 p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs font-medium">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
              FixDesk Server URL
            </label>
            <input
              type="url"
              required
              value={serverUrl}
              onChange={(e) => setServerUrl(e.target.value)}
              placeholder="http://localhost:4000"
              className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm font-mono text-slate-800 dark:text-slate-100 outline-none focus:ring-2 focus:ring-brand-primary"
            />
          </div>

          {mode === 'register' && (
            <>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                  Company / Organization Name
                </label>
                <input
                  type="text"
                  required
                  value={organizationName}
                  onChange={(e) => setOrganizationName(e.target.value)}
                  placeholder="Acme Corp"
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm text-slate-800 dark:text-slate-100 outline-none focus:ring-2 focus:ring-brand-primary"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                  Admin Full Name
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Alex Smith"
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm text-slate-800 dark:text-slate-100 outline-none focus:ring-2 focus:ring-brand-primary"
                />
              </div>
            </>
          )}

          <div>
            <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
              Work Email
            </label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@company.com"
              className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm text-slate-800 dark:text-slate-100 outline-none focus:ring-2 focus:ring-brand-primary"
            />
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
              Password
            </label>
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimum 6 characters"
              className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm text-slate-800 dark:text-slate-100 outline-none focus:ring-2 focus:ring-brand-primary"
            />
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full py-3 bg-brand-primary hover:bg-brand-secondary text-white font-bold rounded-xl shadow-lg transition-all disabled:opacity-50"
          >
            {isSubmitting
              ? 'Connecting...'
              : mode === 'register'
              ? 'Create Organization & Sign In'
              : 'Sign In'}
          </button>
        </form>

        <div className="mt-6 pt-5 border-t border-slate-200 dark:border-slate-700 text-center space-y-2">
          {onBackToLanding && (
            <button
              type="button"
              onClick={onBackToLanding}
              className="block mx-auto text-xs font-semibold text-slate-500 hover:text-brand-primary transition-colors"
            >
              Back to product overview
            </button>
          )}
          <button
            type="button"
            onClick={onContinueOffline}
            className="text-xs font-semibold text-slate-500 hover:text-brand-primary transition-colors"
          >
            Continue in Standalone Local Mode (single machine)
          </button>
          <p className="text-[11px] text-slate-400 flex items-center justify-center gap-1">
            <ShieldCheckIcon className="w-3.5 h-3.5" />
            Start local server with: <code className="font-mono">npm run server</code>
          </p>
        </div>
      </Card>
    </div>
  );
};

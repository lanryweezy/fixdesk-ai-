import React, { useState } from 'react';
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

  const inputClass =
    'w-full px-3 py-2 bg-[#FAF9F7] border border-[#DFDFDA] rounded-md text-sm text-[#111113] placeholder:text-[#A1A1AA] outline-none focus:bg-white focus:border-[#111113] transition-colors';

  return (
    <div className="min-h-screen flex flex-col justify-center items-center bg-[#FAF9F7] text-[#111113] p-6 font-sans">
      <div className="w-full max-w-[400px]">
        <div className="flex items-center justify-between mb-8">
          <div className="flex items-center gap-2.5">
            <div className="w-6 h-6 bg-[#111113] rounded-sm flex items-center justify-center text-white font-mono text-xs font-bold">
              F
            </div>
            <span className="font-semibold tracking-tight text-base">FixDesk</span>
          </div>
          {onBackToLanding && (
            <button
              type="button"
              onClick={onBackToLanding}
              className="text-xs font-medium text-[#71717A] hover:text-[#111113] transition-colors"
            >
              &larr; Overview
            </button>
          )}
        </div>

        <div className="bg-white border border-[#E6E5E0] rounded-lg p-6">
          <h1 className="text-xl font-semibold tracking-tight text-[#09090B]">
            {mode === 'login' ? 'Sign in to workspace' : 'Create organization'}
          </h1>
          <p className="text-xs text-[#71717A] mt-1">
            {mode === 'login'
              ? 'Authenticate with your FixDesk server account.'
              : 'Provision a new multi-tenant IT workspace and admin account.'}
          </p>

          <div className="grid grid-cols-2 gap-1 bg-[#F5F4F0] p-1 rounded-md mt-5 mb-5 border border-[#ECECE7]">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError('');
              }}
              className={`py-1.5 text-xs font-medium rounded transition-colors ${
                mode === 'login'
                  ? 'bg-white text-[#111113] border border-[#E6E5E0]'
                  : 'text-[#71717A] hover:text-[#111113]'
              }`}
            >
              Sign in
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError('');
              }}
              className={`py-1.5 text-xs font-medium rounded transition-colors ${
                mode === 'register'
                  ? 'bg-white text-[#111113] border border-[#E6E5E0]'
                  : 'text-[#71717A] hover:text-[#111113]'
              }`}
            >
              Create org
            </button>
          </div>

          {error && (
            <div className="mb-4 px-3 py-2 rounded-md bg-red-50 border border-red-200 text-red-700 text-xs font-medium">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3.5">
            <div>
              <label className="block font-mono text-[10px] uppercase tracking-wider text-[#71717A] mb-1">
                Server URL
              </label>
              <input
                type="url"
                required
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
                placeholder="http://localhost:4000"
                className={`${inputClass} font-mono text-xs`}
              />
            </div>

            {mode === 'register' && (
              <>
                <div>
                  <label className="block font-mono text-[10px] uppercase tracking-wider text-[#71717A] mb-1">
                    Organization Name
                  </label>
                  <input
                    type="text"
                    required
                    value={organizationName}
                    onChange={(e) => setOrganizationName(e.target.value)}
                    placeholder="Acme Corp"
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className="block font-mono text-[10px] uppercase tracking-wider text-[#71717A] mb-1">
                    Admin Full Name
                  </label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Alex Smith"
                    className={inputClass}
                  />
                </div>
              </>
            )}

            <div>
              <label className="block font-mono text-[10px] uppercase tracking-wider text-[#71717A] mb-1">
                Work Email
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="admin@company.com"
                className={inputClass}
              />
            </div>

            <div>
              <label className="block font-mono text-[10px] uppercase tracking-wider text-[#71717A] mb-1">
                Password
              </label>
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimum 6 characters"
                className={inputClass}
              />
            </div>

            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full py-2.5 bg-[#111113] hover:bg-[#27272A] text-white text-sm font-medium rounded-md transition-colors disabled:opacity-50 mt-2"
            >
              {isSubmitting
                ? 'Connecting...'
                : mode === 'register'
                ? 'Create organization'
                : 'Sign in'}
            </button>
          </form>
        </div>

        <div className="mt-5 text-center space-y-1.5">
          <button
            type="button"
            onClick={onContinueOffline}
            className="text-xs font-medium text-[#71717A] hover:text-[#111113] underline underline-offset-4 transition-colors"
          >
            Continue in standalone local mode
          </button>
          <p className="font-mono text-[11px] text-[#A1A1AA]">
            Local server: npm run server
          </p>
        </div>
      </div>
    </div>
  );
};

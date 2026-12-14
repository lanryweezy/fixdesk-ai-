import React, { useState, useRef, useEffect } from 'react';
import Peer from 'simple-peer';
import { useToast } from '../services/ToastContext';
import { SpinnerIcon } from './icons/Icons';
import { getActiveApiClient } from '../services/apiClientRef';

interface StartRemoteSessionProps {
  ticketId?: string;
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];

export const StartRemoteSession: React.FC<StartRemoteSessionProps> = ({ ticketId }) => {
  const { addToast } = useToast();
  const [offer, setOffer] = useState('');
  const [answer, setAnswer] = useState('');
  const [isConnected, setIsConnected] = useState(false);
  const [iceServers, setIceServers] = useState<RTCIceServer[]>(DEFAULT_ICE_SERVERS);
  const [screenSources, setScreenSources] = useState<Array<{ id: string; name: string }>>([]);
  const [selectedSourceId, setSelectedSourceId] = useState<string>('');
  const [receivedFiles, setReceivedFiles] = useState<Array<{ name: string; dataUrl: string }>>([]);
  const [driverStatus, setDriverStatus] = useState<{
    name: string;
    available: boolean;
    armed: boolean;
    platform: string;
  }>({ name: 'loading', available: false, armed: false, platform: 'unknown' });
  const peerRef = useRef<Peer.Instance | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const apiClient = getActiveApiClient();
  const isCloudMode = Boolean(apiClient);

  useEffect(() => {
    window.electronAPI?.getInputDriverStatus?.().then(setDriverStatus).catch(() => {});
    window.electronAPI
      ?.getScreenSources?.({ types: ['screen', 'window'] })
      .then((sources) => {
        setScreenSources(sources || []);
        const primary = sources?.find((s) => s.id.startsWith('screen:')) || sources?.[0];
        if (primary) setSelectedSourceId(primary.id);
      })
      .catch(() => {});
    const offKill = window.electronAPI?.onRemoteKillSwitch?.(() => {
      setDriverStatus((prev) => ({ ...prev, armed: false }));
      addToast('Kill switch triggered (Ctrl+Shift+Esc): Remote mouse/keyboard control disabled.', 'info');
    });
    return () => {
      if (typeof offKill === 'function') offKill();
      void window.electronAPI?.setRemoteControlArmed?.(false);
    };
  }, [addToast]);

  useEffect(() => {
    if (!apiClient) return;
    apiClient
      .getIceServers()
      .then((res) => {
        if (res.iceServers?.length) setIceServers(res.iceServers);
      })
      .catch(() => {});

    const offSignal = apiClient.on('remote:signal', (payload) => {
      if (ticketId && payload.ticketId && payload.ticketId !== ticketId) return;
      if (payload.signal?.type === 'answer' && peerRef.current) {
        setAnswer(JSON.stringify(payload.signal));
        peerRef.current.signal(payload.signal);
      }
    });

    const offEnd = apiClient.on('remote:end', () => {
      handleStopSession();
    });

    return () => {
      offSignal();
      offEnd();
    };
  }, [apiClient, ticketId]);

  // Standalone fallback polling
  useEffect(() => {
    if (isCloudMode || !ticketId || !offer || isConnected) return;
    const interval = setInterval(async () => {
      const session = await window.electronAPI.getRemoteSession(ticketId);
      if (session?.answer && session.answer !== answer) {
        setAnswer(session.answer);
        handleConnect(session.answer);
      }
    }, 3000);
    return () => clearInterval(interval);
  }, [isCloudMode, ticketId, offer, isConnected, answer]);

  const handleStopSession = () => {
    void window.electronAPI?.setRemoteControlArmed?.(false).then(setDriverStatus);
    apiClient?.sendRealtime('remote:end', {});
    peerRef.current?.destroy();
    peerRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setIsConnected(false);
    setOffer('');
    setAnswer('');
  };

  const handleToggleRemoteControl = async () => {
    if (!window.electronAPI?.setRemoteControlArmed) return;
    const next = await window.electronAPI.setRemoteControlArmed(!driverStatus.armed);
    setDriverStatus(next);
    addToast(
      next.armed
        ? 'Technician mouse/keyboard control enabled (press Ctrl+Shift+Esc anytime to revoke).'
        : 'Remote control disarmed (view-only mode).',
      'info'
    );
  };

  const handleGenerateOffer = async () => {
    try {
      let stream: MediaStream;
      if (window.electronAPI?.getScreenSources) {
        const sources =
          screenSources.length > 0
            ? screenSources
            : await window.electronAPI.getScreenSources({ types: ['screen', 'window'] });
        const chosen =
          sources.find((s) => s.id === selectedSourceId) ||
          sources.find((s) => s.id.startsWith('screen:')) ||
          sources[0];
        if (chosen) {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: {
              mandatory: {
                chromeMediaSource: 'desktop',
                chromeMediaSourceId: chosen.id,
              },
            } as any,
          });
        } else {
          stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
        }
      } else {
        stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      }

      streamRef.current = stream;

      const peer = new Peer({
        initiator: true,
        trickle: false,
        stream,
        config: { iceServers },
      });

      peer.on('signal', async (data) => {
        const offerStr = JSON.stringify(data);
        setOffer(offerStr);
        if (apiClient) {
          apiClient.sendRealtime('remote:signal', { ticketId, signal: data });
          addToast('Screen share offer sent to IT support automatically', 'success');
        } else if (ticketId) {
          await window.electronAPI.upsertRemoteSession({
            ticketId,
            offer: offerStr,
            updatedAt: new Date().toISOString(),
          });
          addToast('Offer saved for local session', 'success');
        }
      });

      peer.on('connect', () => {
        setIsConnected(true);
        addToast('IT Technician connected to your screen', 'success');
      });

      peer.on('data', (data) => {
        try {
          const command = JSON.parse(String(data));
          if (command.channel === 'clipboard-sync' && typeof command.payload?.text === 'string') {
            navigator.clipboard?.writeText(command.payload.text).catch(() => {});
            addToast('Technician synced clipboard text', 'info');
            return;
          }
          if (command.channel === 'file-transfer' && command.payload?.name && command.payload?.dataUrl) {
            setReceivedFiles((prev) => [
              { name: command.payload.name, dataUrl: command.payload.dataUrl },
              ...prev,
            ]);
            addToast(`Technician sent file: ${command.payload.name}`, 'success');
            return;
          }
          if (command.channel === 'quality-preset') {
            const track = streamRef.current?.getVideoTracks()?.[0];
            if (track?.applyConstraints) {
              const p = command.payload?.preset;
              const constraints =
                p === 'low'
                  ? { width: { max: 854 }, height: { max: 480 }, frameRate: { max: 15 } }
                  : p === 'hd'
                  ? { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { max: 60 } }
                  : { width: { max: 1280 }, height: { max: 720 }, frameRate: { max: 30 } };
              void track.applyConstraints(constraints).catch(() => {});
            }
            return;
          }
          window.electronAPI?.send(command.channel, command.payload);
        } catch {
          // Ignore malformed control payload
        }
      });

      peer.on('close', () => {
        handleStopSession();
      });

      peer.on('error', (err) => {
        console.error('Peer connection error:', err);
        addToast(`Connection error: ${err.message}`, 'error');
        handleStopSession();
      });

      peerRef.current = peer;
    } catch (error) {
      console.error('Error generating offer:', error);
      addToast(`Could not start remote session: ${(error as Error).message}`, 'error');
    }
  };

  const handleConnect = (answerStr?: string) => {
    const finalAnswer = answerStr || answer;
    if (peerRef.current && finalAnswer) {
      try {
        peerRef.current.signal(JSON.parse(finalAnswer));
      } catch (error) {
        addToast('Invalid answer format.', 'error');
        console.error('Error signaling answer:', error);
      }
    }
  };

  return (
    <div className="p-8 font-sans max-w-3xl mx-auto">
      <h1 className="text-2xl font-bold mb-2 text-slate-800 dark:text-slate-100">
        Start Remote Support Session
      </h1>
      <p className="text-sm text-slate-500 mb-6">
        {isCloudMode
          ? 'Your screen share offer is relayed automatically to your IT technician via the FixDesk Server.'
          : 'Standalone mode: copy and exchange the WebRTC handshake strings manually.'}
      </p>
      {ticketId && (
        <div className="mb-6 p-4 bg-blue-50 border-l-4 border-blue-400 text-blue-700 rounded-r-lg">
          <p className="font-semibold">Session for Ticket: {ticketId}</p>
        </div>
      )}

      {!isConnected ? (
        <div className="space-y-6">
          <div className="space-y-3">
            {screenSources.length > 1 && (
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">
                  Select Display / Window to Share
                </label>
                <select
                  value={selectedSourceId}
                  onChange={(e) => setSelectedSourceId(e.target.value)}
                  disabled={Boolean(offer)}
                  className="px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-semibold text-slate-700 dark:text-slate-200"
                >
                  {screenSources.map((src) => (
                    <option key={src.id} value={src.id}>
                      {src.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <button
              onClick={handleGenerateOffer}
              disabled={Boolean(offer)}
              className="bg-brand-primary hover:bg-brand-secondary text-white font-bold py-3 px-6 rounded-xl shadow-lg disabled:bg-slate-400"
            >
              Start Sharing Screen
            </button>

            {offer && isCloudMode && (
              <div className="mt-4 p-4 bg-amber-50 border border-amber-200 rounded-xl flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <SpinnerIcon className="w-4 h-4 animate-spin text-amber-600" />
                  <span className="text-xs font-semibold text-amber-700">
                    Offer sent automatically. Waiting for technician to connect...
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleStopSession}
                  className="text-xs font-bold text-red-600 hover:underline"
                >
                  Cancel
                </button>
              </div>
            )}

            {offer && !isCloudMode && !ticketId && (
              <div className="mt-4">
                <p className="text-sm text-slate-600">Copy this offer and send it to IT:</p>
                <textarea
                  readOnly
                  value={offer}
                  className="w-full h-32 p-2 mt-1 border rounded bg-slate-100 font-mono text-xs"
                  onClick={(e) => (e.target as HTMLTextAreaElement).select()}
                />
              </div>
            )}
          </div>

          {offer && !isCloudMode && !ticketId && (
            <div>
              <h2 className="text-lg font-semibold mb-1">Step 2: Paste Admin Answer</h2>
              <textarea
                value={answer}
                onChange={(e) => setAnswer(e.target.value)}
                className="w-full h-32 p-2 mt-1 border rounded font-mono text-xs"
                placeholder="Paste the answer JSON here..."
              />
              <button
                onClick={() => handleConnect()}
                disabled={!answer}
                className="mt-2 bg-green-600 hover:bg-green-700 text-white font-bold py-2 px-4 rounded disabled:bg-slate-400"
              >
                Establish Connection
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="p-6 bg-emerald-50 border-2 border-emerald-500 text-emerald-800 rounded-2xl space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 className="font-bold text-lg">Screen Share Active</h2>
              <p className="text-sm">
                An IT technician is viewing your screen. Press <code className="font-mono font-bold">Ctrl+Shift+Esc</code> or click Stop anytime to revoke control immediately.
              </p>
            </div>
            <button
              type="button"
              onClick={handleStopSession}
              className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white font-bold rounded-xl text-sm shrink-0"
            >
              Stop Sharing (Kill Switch)
            </button>
          </div>
          <div className="pt-3 border-t border-emerald-200 flex items-center justify-between gap-4">
            <div className="text-xs">
              <p className="font-bold">
                Input Driver: {driverStatus.name} ({driverStatus.available ? 'Ready' : 'View-Only'})
              </p>
              <p className="text-emerald-700">
                {driverStatus.armed
                  ? 'Mouse and keyboard control is ARMED for the connected technician.'
                  : 'Currently view-only. Toggle to grant mouse/keyboard input control.'}
              </p>
            </div>
            <button
              type="button"
              disabled={!driverStatus.available}
              onClick={() => void handleToggleRemoteControl()}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition-all disabled:opacity-50 ${
                driverStatus.armed
                  ? 'bg-amber-600 hover:bg-amber-700 text-white'
                  : 'bg-emerald-700 hover:bg-emerald-800 text-white'
              }`}
            >
              {driverStatus.armed ? 'Revoke Input Control' : 'Allow Mouse & Keyboard Control'}
            </button>
          </div>
          <div className="pt-3 border-t border-emerald-200 flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file || !peerRef.current) return;
                  const reader = new FileReader();
                  reader.onloadend = () => {
                    peerRef.current?.send(
                      JSON.stringify({
                        channel: 'file-transfer',
                        payload: { name: file.name, dataUrl: String(reader.result || '') },
                      })
                    );
                    addToast(`Sent ${file.name} to technician`, 'success');
                  };
                  reader.readAsDataURL(file);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="px-3 py-1.5 bg-white text-emerald-800 border border-emerald-300 rounded-lg text-xs font-bold hover:bg-emerald-100"
              >
                Send File to Technician
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const text = await navigator.clipboard.readText();
                    if (!text || !peerRef.current) return;
                    peerRef.current.send(
                      JSON.stringify({ channel: 'clipboard-sync', payload: { text } })
                    );
                    addToast('Clipboard sent to technician', 'success');
                  } catch {
                    addToast('Clipboard permission unavailable', 'error');
                  }
                }}
                className="px-3 py-1.5 bg-white text-emerald-800 border border-emerald-300 rounded-lg text-xs font-bold hover:bg-emerald-100"
              >
                Push Clipboard
              </button>
            </div>
            {receivedFiles.length > 0 && (
              <div className="flex items-center gap-2 flex-wrap text-xs">
                <span className="font-bold">From IT:</span>
                {receivedFiles.map((f, i) => (
                  <a
                    key={i}
                    href={f.dataUrl}
                    download={f.name}
                    className="underline font-semibold"
                  >
                    {f.name}
                  </a>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

import React, { useState, useRef, useEffect } from 'react';
import Peer from 'simple-peer';
import { useToast } from '../services/ToastContext';
import { SpinnerIcon } from './icons/Icons';
import { Card } from './common/Card';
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
      addToast('Kill switch triggered (Ctrl+Shift+Esc): Remote input control disabled.', 'info');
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
        ? 'Technician input control armed (press Ctrl+Shift+Esc anytime to revoke).'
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
          addToast('Screen share offer sent to IT support', 'success');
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
    <div className="max-w-3xl mx-auto space-y-5">
      <div className="pb-4 border-b border-[#E6E5E0] dark:border-[#26262B]">
        <div className="flex items-center gap-2.5">
          <h1 className="text-xl font-semibold tracking-tight text-[#111113] dark:text-[#F4F4F5]">
            Remote Support Session
          </h1>
          {ticketId && (
            <span className="text-[11px] font-mono text-[#71717A] bg-[#F4F3EF] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] px-1.5 py-0.5 rounded">
              {ticketId}
            </span>
          )}
        </div>
        <p className="text-xs text-[#71717A] dark:text-[#A1A1AA] mt-1">
          {isCloudMode
            ? 'Encrypted WebRTC stream signaled through your FixDesk server. Control stays view-only until you arm it.'
            : 'Standalone mode: copy and exchange the WebRTC handshake strings manually.'}
        </p>
      </div>

      {!isConnected ? (
        <Card className="p-6 space-y-5">
          {screenSources.length > 1 && (
            <div>
              <label className="block text-[11px] font-mono uppercase tracking-wider text-[#71717A] mb-1.5">
                Display or Window
              </label>
              <select
                value={selectedSourceId}
                onChange={(e) => setSelectedSourceId(e.target.value)}
                disabled={Boolean(offer)}
                className="w-full max-w-sm px-3 py-1.5 bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-xs text-[#111113] dark:text-[#F4F4F5] outline-none"
              >
                {screenSources.map((src) => (
                  <option key={src.id} value={src.id}>
                    {src.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="flex items-center gap-3">
            <button
              onClick={() => void handleGenerateOffer()}
              disabled={Boolean(offer)}
              className="px-4 py-2 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium hover:opacity-90 disabled:opacity-40 transition-opacity"
            >
              Start Sharing Screen
            </button>
            <span className="text-[11px] text-[#71717A]">
              Global kill switch: <code className="font-mono">Ctrl+Shift+Esc</code>
            </span>
          </div>

          {offer && isCloudMode && (
            <div className="p-3.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 text-xs text-[#3F3F46] dark:text-[#D4D4D8]">
                <SpinnerIcon className="w-3.5 h-3.5 text-[#71717A]" />
                <span>Offer sent. Waiting for IT technician to accept...</span>
              </div>
              <button
                type="button"
                onClick={handleStopSession}
                className="text-xs font-medium text-red-600 hover:underline"
              >
                Cancel
              </button>
            </div>
          )}

          {offer && !isCloudMode && !ticketId && (
            <div className="space-y-4 pt-3 border-t border-[#E6E5E0] dark:border-[#26262B]">
              <div>
                <label className="block text-xs font-medium text-[#3F3F46] dark:text-[#D4D4D8] mb-1">
                  1. Copy Offer for Technician
                </label>
                <textarea
                  readOnly
                  value={offer}
                  className="w-full h-28 p-2.5 border border-[#E6E5E0] dark:border-[#26262B] rounded-md bg-[#FAF9F7] dark:bg-[#18181B] font-mono text-[11px]"
                  onClick={(e) => (e.target as HTMLTextAreaElement).select()}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#3F3F46] dark:text-[#D4D4D8] mb-1">
                  2. Paste Technician Answer
                </label>
                <textarea
                  value={answer}
                  onChange={(e) => setAnswer(e.target.value)}
                  className="w-full h-28 p-2.5 border border-[#E6E5E0] dark:border-[#26262B] rounded-md bg-white dark:bg-[#18181B] font-mono text-[11px]"
                  placeholder="Paste answer JSON..."
                />
                <button
                  onClick={() => handleConnect()}
                  disabled={!answer}
                  className="mt-2 px-4 py-1.5 bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium rounded-md disabled:opacity-40"
                >
                  Establish Connection
                </button>
              </div>
            </div>
          )}
        </Card>
      ) : (
        <Card className="p-6 space-y-5 border-emerald-300 dark:border-emerald-900">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-2.5">
              <span className="mt-1.5 w-2 h-2 rounded-full bg-emerald-600 shrink-0" />
              <div>
                <h2 className="text-sm font-semibold text-[#111113] dark:text-[#F4F4F5]">
                  Screen Share Active
                </h2>
                <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] mt-0.5">
                  Press <code className="font-mono">Ctrl+Shift+Esc</code> or click Stop anytime to end the session.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleStopSession}
              className="px-3.5 py-1.5 bg-red-600 hover:bg-red-700 text-white text-xs font-medium rounded-md shrink-0 self-start sm:self-center"
            >
              Stop Sharing
            </button>
          </div>

          <div className="pt-4 border-t border-[#E6E5E0] dark:border-[#26262B] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs">
              <p className="font-medium text-[#111113] dark:text-[#F4F4F5]">
                Input Driver: <span className="font-mono">{driverStatus.name}</span> (
                {driverStatus.available ? 'Ready' : 'View-Only'})
              </p>
              <p className="text-[#71717A] mt-0.5">
                {driverStatus.armed
                  ? 'Mouse and keyboard control is ARMED for the connected technician.'
                  : 'View-only mode. Grant consent to allow remote mouse and keyboard input.'}
              </p>
            </div>
            <button
              type="button"
              disabled={!driverStatus.available}
              onClick={() => void handleToggleRemoteControl()}
              className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors disabled:opacity-40 shrink-0 ${
                driverStatus.armed
                  ? 'bg-amber-600 hover:bg-amber-700 text-white'
                  : 'bg-[#111113] dark:bg-white text-white dark:text-[#09090B]'
              }`}
            >
              {driverStatus.armed ? 'Revoke Input Control' : 'Allow Input Control'}
            </button>
          </div>

          <div className="pt-4 border-t border-[#E6E5E0] dark:border-[#26262B] flex flex-wrap items-center justify-between gap-3">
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
                className="px-3 py-1.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#18181B] text-xs font-medium text-[#111113] dark:text-[#F4F4F5] hover:bg-[#FAF9F7] dark:hover:bg-[#1F1F24]"
              >
                Send file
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
                className="px-3 py-1.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#18181B] text-xs font-medium text-[#111113] dark:text-[#F4F4F5] hover:bg-[#FAF9F7] dark:hover:bg-[#1F1F24]"
              >
                Push clipboard
              </button>
            </div>

            {receivedFiles.length > 0 && (
              <div className="flex items-center gap-2 flex-wrap text-xs">
                <span className="text-[#71717A]">From IT:</span>
                {receivedFiles.map((f, i) => (
                  <a
                    key={i}
                    href={f.dataUrl}
                    download={f.name}
                    className="underline text-[#111113] dark:text-white font-medium"
                  >
                    {f.name}
                  </a>
                ))}
              </div>
            )}
          </div>
        </Card>
      )}
    </div>
  );
};

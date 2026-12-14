import React, { useState, useRef, useEffect } from 'react';
import Peer from 'simple-peer';
import { RecordedAction, Solution } from '../types';
import { SaveSolutionModal } from './SaveSolutionModal';
import { Card } from './common/Card';
import { useToast } from '../services/ToastContext';
import { getActiveApiClient } from '../services/apiClientRef';
import { backend } from '../services/backend';
import {
  SpinnerIcon,
  VideoCameraIcon,
  StopIcon,
  DocumentCheckIcon,
  ShieldCheckIcon,
} from './icons/Icons';

interface RemoteControlViewProps {
  ticketId?: string;
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];

export const RemoteControlView: React.FC<RemoteControlViewProps> = ({ ticketId }) => {
  const { addToast } = useToast();
  const [offer, setOffer] = useState('');
  const [answer, setAnswer] = useState('');
  const [isPolling, setIsPolling] = useState(false);
  const [isConnected, setIsConnected] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [recordedActions, setRecordedActions] = useState<RecordedAction[]>([]);
  const [isSaveModalOpen, setIsSaveModalOpen] = useState(false);
  const [iceServers, setIceServers] = useState<RTCIceServer[]>(DEFAULT_ICE_SERVERS);
  const [remotePeerUserId, setRemotePeerUserId] = useState<string | undefined>(undefined);
  const [clipboardDraft, setClipboardDraft] = useState('');
  const [receivedFiles, setReceivedFiles] = useState<Array<{ name: string; dataUrl: string; from: string }>>([]);
  const [isVideoRecording, setIsVideoRecording] = useState(false);
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [qualityPreset, setQualityPreset] = useState<'low' | 'balanced' | 'hd'>('balanced');

  const peerRef = useRef<Peer.Instance | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const videoRecorderRef = useRef<MediaRecorder | null>(null);
  const videoChunksRef = useRef<Blob[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const apiClient = getActiveApiClient();
  const isCloudMode = Boolean(apiClient);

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
      if (payload.signal?.type === 'offer') {
        const offerJson = JSON.stringify(payload.signal);
        setOffer(offerJson);
        setRemotePeerUserId(payload.fromUserId);
        addToast('Received live WebRTC offer from user', 'success');
      } else if (peerRef.current && payload.signal) {
        try {
          peerRef.current.signal(payload.signal);
        } catch {
          // Ignore duplicate ICE/SDP frames
        }
      }
    });

    const offConsent = apiClient.on('remote:consent', (payload) => {
      if (payload.accepted) {
        addToast('User accepted remote session. Waiting for stream offer...', 'success');
      } else {
        addToast('User declined remote session request.', 'error');
      }
    });

    const offEnd = apiClient.on('remote:end', () => {
      if (peerRef.current) peerRef.current.destroy();
      setIsConnected(false);
      addToast('Remote session ended by peer.', 'info');
    });

    return () => {
      offSignal();
      offConsent();
      offEnd();
    };
  }, [apiClient, ticketId, addToast]);

  // Standalone local fallback polling
  useEffect(() => {
    if (isCloudMode || !ticketId || isConnected || offer) return;
    setIsPolling(true);
    const interval = setInterval(async () => {
      const session = await window.electronAPI.getRemoteSession(ticketId);
      if (session?.offer) {
        setOffer(session.offer);
        addToast('Received remote session offer', 'success');
        clearInterval(interval);
        setIsPolling(false);
      }
    }, 3000);
    return () => {
      clearInterval(interval);
      setIsPolling(false);
    };
  }, [isCloudMode, ticketId, isConnected, offer, addToast]);

  const handleAcceptOffer = () => {
    try {
      const peer = new Peer({
        initiator: false,
        trickle: false,
        config: { iceServers },
      });

      peer.on('signal', async (data) => {
        const answerStr = JSON.stringify(data);
        setAnswer(answerStr);
        if (apiClient) {
          apiClient.sendRealtime('remote:signal', {
            ticketId,
            toUserId: remotePeerUserId,
            signal: data,
          });
          addToast('WebRTC answer relayed automatically via server', 'success');
        } else if (ticketId) {
          await window.electronAPI.upsertRemoteSession({
            ticketId,
            answer: answerStr,
            updatedAt: new Date().toISOString(),
          });
          addToast('Answer saved for local session', 'success');
        }
      });

      peer.on('stream', (stream) => {
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
        }
      });

      peer.on('data', (raw) => {
        try {
          const msg = JSON.parse(String(raw));
          if (msg.channel === 'clipboard-sync' && typeof msg.payload?.text === 'string') {
            navigator.clipboard?.writeText(msg.payload.text).catch(() => {});
            setClipboardDraft(msg.payload.text);
            addToast('Synced clipboard from remote device', 'info');
          } else if (msg.channel === 'file-transfer' && msg.payload?.name && msg.payload?.dataUrl) {
            setReceivedFiles((prev) => [
              { name: msg.payload.name, dataUrl: msg.payload.dataUrl, from: 'Remote Machine' },
              ...prev,
            ]);
            addToast(`Received file: ${msg.payload.name}`, 'success');
          }
        } catch {
          // Ignore malformed data frames
        }
      });

      peer.on('connect', () => {
        setIsConnected(true);
        addToast('Connected to remote screen', 'success');
      });

      peer.on('close', () => {
        setIsConnected(false);
        peerRef.current = null;
      });

      peer.on('error', (err) => {
        console.error('Peer connection error:', err);
        addToast(`Connection error: ${err.message}`, 'error');
        setIsConnected(false);
      });

      peer.signal(JSON.parse(offer));
      peerRef.current = peer;
    } catch (error) {
      addToast('Invalid offer format. Ensure the full JSON offer string was pasted.', 'error');
      console.error('Error accepting offer:', error);
    }
  };

  const sendCommand = (channel: string, payload: any) => {
    if (peerRef.current && isConnected) {
      peerRef.current.send(JSON.stringify({ channel, payload }));
      if (isRecording) {
        const actionType = channel.replace('robot-mouse-', '').replace('robot-key-', '');
        if (actionType === 'move' || actionType === 'click' || actionType === 'tap') {
          const normalized = actionType === 'tap' ? 'key' : actionType;
          setRecordedActions((prev) => [...prev, { type: normalized as any, payload }]);
        }
      }
    }
  };

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !isConnected) return;

    let lastMoveSent = 0;

    const getNormalizedCoords = (e: MouseEvent) => {
      const { left, top, width, height } = view.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(1, (e.clientX - left) / width)),
        y: Math.max(0, Math.min(1, (e.clientY - top) / height)),
      };
    };

    const buttonName = (btn: number): 'left' | 'right' | 'middle' =>
      btn === 2 ? 'right' : btn === 1 ? 'middle' : 'left';

    const handleMouseMove = (e: MouseEvent) => {
      const now = performance.now();
      if (now - lastMoveSent < 16) return; // ~60Hz throttle
      lastMoveSent = now;
      const coords = getNormalizedCoords(e);
      sendCommand('robot-input-action', { type: 'move', ...coords });
    };

    const handleMouseDown = (e: MouseEvent) => {
      e.preventDefault();
      view.focus();
      const coords = getNormalizedCoords(e);
      sendCommand('robot-input-action', {
        type: 'mouse_down',
        button: buttonName(e.button),
        ...coords,
      });
    };

    const handleMouseUp = (e: MouseEvent) => {
      e.preventDefault();
      const coords = getNormalizedCoords(e);
      sendCommand('robot-input-action', {
        type: 'mouse_up',
        button: buttonName(e.button),
        ...coords,
      });
    };

    const handleContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      const deltaY = Math.sign(e.deltaY) * Math.max(1, Math.round(Math.abs(e.deltaY) / 40));
      const deltaX = Math.sign(e.deltaX) * Math.max(0, Math.round(Math.abs(e.deltaX) / 40));
      sendCommand('robot-input-action', { type: 'scroll', deltaX, deltaY });
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
      e.preventDefault();
      const modifiers: Array<'ctrl' | 'shift' | 'alt' | 'meta'> = [];
      if (e.ctrlKey) modifiers.push('ctrl');
      if (e.shiftKey) modifiers.push('shift');
      if (e.altKey) modifiers.push('alt');
      if (e.metaKey) modifiers.push('meta');
      sendCommand('robot-input-action', {
        type: 'key',
        key: e.key,
        modifiers: modifiers.length > 0 ? modifiers : undefined,
      });
    };

    view.addEventListener('mousemove', handleMouseMove);
    view.addEventListener('mousedown', handleMouseDown);
    view.addEventListener('mouseup', handleMouseUp);
    view.addEventListener('contextmenu', handleContextMenu);
    view.addEventListener('wheel', handleWheel, { passive: false });
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      view.removeEventListener('mousemove', handleMouseMove);
      view.removeEventListener('mousedown', handleMouseDown);
      view.removeEventListener('mouseup', handleMouseUp);
      view.removeEventListener('contextmenu', handleContextMenu);
      view.removeEventListener('wheel', handleWheel);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isConnected, isRecording]);

  useEffect(() => {
    if (!isConnected) {
      setRttMs(null);
      return;
    }
    const timer = setInterval(async () => {
      const pc = (peerRef.current as any)?._pc as RTCPeerConnection | undefined;
      if (!pc?.getStats) return;
      try {
        const stats = await pc.getStats();
        stats.forEach((report: any) => {
          if (report.type === 'candidate-pair' && report.state === 'succeeded' && typeof report.currentRoundTripTime === 'number') {
            setRttMs(Math.round(report.currentRoundTripTime * 1000));
          }
        });
      } catch {
        // Ignore stats read error
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [isConnected]);

  const handleSendClipboard = async () => {
    try {
      const text = clipboardDraft.trim() || (await navigator.clipboard.readText());
      if (!text) return;
      sendCommand('clipboard-sync', { text });
      setClipboardDraft(text);
      addToast('Clipboard pushed to remote machine', 'success');
    } catch {
      addToast('Unable to read clipboard. Paste text in the sync box first.', 'error');
    }
  };

  const handleSendFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      addToast('P2P quick transfer supports files up to 10 MB.', 'error');
      return;
    }
    const reader = new FileReader();
    reader.onloadend = () => {
      const dataUrl = String(reader.result || '');
      sendCommand('file-transfer', { name: file.name, size: file.size, dataUrl });
      addToast(`Sent ${file.name} over encrypted P2P channel`, 'success');
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleQualityChange = (preset: 'low' | 'balanced' | 'hd') => {
    setQualityPreset(preset);
    sendCommand('quality-preset', { preset });
    addToast(`Requested ${preset.toUpperCase()} stream quality`, 'info');
  };

  const handleToggleVideoRecording = () => {
    if (isVideoRecording) {
      videoRecorderRef.current?.stop();
      setIsVideoRecording(false);
      return;
    }
    if (!streamRef.current) return;
    videoChunksRef.current = [];
    const rec = new MediaRecorder(streamRef.current, { mimeType: 'video/webm' });
    rec.ondataavailable = (ev) => {
      if (ev.data.size > 0) videoChunksRef.current.push(ev.data);
    };
    rec.onstop = () => {
      const blob = new Blob(videoChunksRef.current, { type: 'video/webm' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `fixdesk-remote-session-${new Date().toISOString().replace(/[:.]/g, '-')}.webm`;
      a.click();
      URL.revokeObjectURL(url);
      addToast('Session recording saved (.webm)', 'success');
    };
    rec.start();
    videoRecorderRef.current = rec;
    setIsVideoRecording(true);
    addToast('Recording remote session video...', 'info');
  };

  const handleSaveSolution = async (solutionData: Omit<Solution, 'id'>) => {
    try {
      const finalSolutionData = {
        ...solutionData,
        problemDescription: ticketId
          ? `[Ticket: ${ticketId}] ${solutionData.problemDescription}`
          : solutionData.problemDescription,
      };
      await backend.createSolution(finalSolutionData);
      addToast('Solution saved to Knowledge Base', 'success');
    } catch (error) {
      addToast(`Error saving solution: ${(error as Error).message}`, 'error');
    }
    setRecordedActions([]);
  };

  if (isConnected) {
    return (
      <div className="flex flex-col h-full space-y-4">
        <header className="flex items-center justify-between px-2">
          <div className="flex items-center gap-4">
            <div className="p-2 bg-red-500 rounded-lg">
              <VideoCameraIcon className="w-5 h-5 text-white" />
            </div>
            <div>
              <h2 className="text-xl font-black text-slate-800 dark:text-white tracking-tight">
                Live Remote Session
              </h2>
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">
                {isCloudMode ? 'Server-Signaled WebRTC (STUN/TURN)' : 'Local P2P Session'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {rttMs !== null && (
              <span className="px-2.5 py-1.5 rounded-lg bg-slate-900 text-emerald-400 font-mono text-[11px] font-bold">
                {rttMs} ms RTT
              </span>
            )}
            <select
              value={qualityPreset}
              onChange={(e) => handleQualityChange(e.target.value as 'low' | 'balanced' | 'hd')}
              className="px-2.5 py-1.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-700 dark:text-slate-200"
              title="Adaptive Stream Quality"
            >
              <option value="low">Low BW (480p / 15fps)</option>
              <option value="balanced">Balanced (720p / 30fps)</option>
              <option value="hd">HD Graphics (1080p / 60fps)</option>
            </select>
            <button
              type="button"
              onClick={() => void handleSendClipboard()}
              className="px-3 py-2 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold hover:border-brand-primary"
            >
              Sync Clipboard
            </button>
            <input ref={fileInputRef} type="file" onChange={handleSendFile} className="hidden" />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-3 py-2 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold hover:border-brand-primary"
            >
              Send File
            </button>
            <button
              type="button"
              onClick={handleToggleVideoRecording}
              className={`px-3 py-2 rounded-xl text-xs font-bold transition-all ${
                isVideoRecording
                  ? 'bg-rose-600 text-white'
                  : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700'
              }`}
            >
              {isVideoRecording ? 'Stop Video Rec' : 'Record Video'}
            </button>
            <button
              onClick={() => {
                if (isRecording) {
                  setIsSaveModalOpen(true);
                  setIsRecording(false);
                } else {
                  setRecordedActions([]);
                  setIsRecording(true);
                }
              }}
              className={`flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-bold transition-all ${
                isRecording
                  ? 'bg-red-500 text-white shadow-lg'
                  : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:border-red-500'
              }`}
            >
              {isRecording ? (
                <StopIcon className="w-4 h-4" />
              ) : (
                <div className="w-2.5 h-2.5 bg-red-500 rounded-full animate-pulse"></div>
              )}
              {isRecording ? 'Save Playbook' : 'Record Steps'}
            </button>

            <button
              onClick={() => {
                apiClient?.sendRealtime('remote:end', { toUserId: remotePeerUserId });
                if (peerRef.current) peerRef.current.destroy();
                setIsConnected(false);
              }}
              className="px-4 py-2 bg-slate-800 dark:bg-slate-700 text-white text-xs font-bold rounded-xl hover:bg-slate-900 transition-all"
            >
              End Session
            </button>
          </div>
        </header>

        {receivedFiles.length > 0 && (
          <div className="px-3 py-2 bg-indigo-50 dark:bg-slate-800 rounded-xl flex items-center gap-3 flex-wrap text-xs">
            <span className="font-bold text-brand-primary">Received Files:</span>
            {receivedFiles.map((f, idx) => (
              <a
                key={idx}
                href={f.dataUrl}
                download={f.name}
                className="px-2.5 py-1 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-700 font-semibold text-slate-700 dark:text-slate-200 hover:text-brand-primary"
              >
                Download {f.name}
              </a>
            ))}
          </div>
        )}

        <div
          ref={viewRef}
          tabIndex={0}
          className="flex-1 bg-slate-950 rounded-3xl overflow-hidden relative shadow-2xl ring-1 ring-white/10 group focus:outline-none"
        >
          <video ref={videoRef} autoPlay className="w-full h-full object-contain" />
          {isRecording && (
            <div className="absolute top-6 right-6 flex items-center gap-2 px-3 py-1.5 bg-black/60 backdrop-blur-md rounded-full border border-white/10">
              <div className="w-2 h-2 bg-red-500 rounded-full animate-ping"></div>
              <span className="text-[10px] font-black text-white uppercase tracking-widest">
                Recording Actions ({recordedActions.length})
              </span>
            </div>
          )}
        </div>

        {isSaveModalOpen && (
          <SaveSolutionModal
            actions={recordedActions}
            onClose={() => setIsSaveModalOpen(false)}
            onSave={handleSaveSolution}
          />
        )}
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-slate-800 dark:text-slate-100">
          Remote Support Viewer
        </h1>
        <p className="text-sm text-slate-500 mt-1">
          {isCloudMode
            ? 'Connected to FixDesk Signaling Hub. Offers from users appear automatically once they grant consent.'
            : 'Standalone mode: paste a peer WebRTC offer below to connect.'}
        </p>
        {ticketId && (
          <p className="text-sm text-brand-primary font-semibold mt-1">Linked Ticket: {ticketId}</p>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card className="flex flex-col">
          <div className="flex items-center gap-3 mb-6">
            <div className="p-2 bg-brand-primary/10 rounded-xl text-brand-primary">
              <VideoCameraIcon className="w-5 h-5" />
            </div>
            <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100">
              1. Connection Offer
            </h2>
          </div>

          {isPolling ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center space-y-4 py-10">
              <SpinnerIcon className="w-10 h-10 text-brand-primary animate-spin" />
              <p className="text-sm font-bold text-slate-700 dark:text-slate-200 uppercase tracking-widest">
                Waiting for User
              </p>
            </div>
          ) : !offer ? (
            <div className="space-y-4 flex-1">
              <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                {isCloudMode
                  ? 'Listening over WebSockets for an incoming screen-share offer, or paste one manually below.'
                  : "Paste the user's WebRTC offer string below to generate a response."}
              </p>
              <textarea
                value={offer}
                onChange={(e) => setOffer(e.target.value)}
                className="w-full h-32 p-3 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl font-mono text-[10px] focus:ring-2 focus:ring-brand-primary outline-none transition-all resize-none"
                placeholder="Paste user offer JSON here..."
              />
              <button
                onClick={handleAcceptOffer}
                disabled={!offer || Boolean(answer)}
                className="w-full py-3 bg-brand-primary hover:bg-brand-secondary text-white font-bold rounded-xl shadow-lg transition-all disabled:bg-slate-300 disabled:shadow-none"
              >
                Process Offer &amp; Connect
              </button>
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-center space-y-6 py-10">
              <div className="w-16 h-16 bg-emerald-500/10 rounded-full flex items-center justify-center text-emerald-500">
                <DocumentCheckIcon className="w-8 h-8" />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-bold text-emerald-600 uppercase tracking-widest">
                  Offer Received
                </p>
                <p className="text-xs text-slate-500">
                  Ready to establish encrypted WebRTC screen session.
                </p>
              </div>
              <button
                onClick={handleAcceptOffer}
                disabled={Boolean(answer)}
                className="w-full py-3 bg-emerald-500 hover:bg-emerald-600 text-white font-bold rounded-xl shadow-lg transition-all disabled:opacity-50"
              >
                Connect to User
              </button>
            </div>
          )}
        </Card>

        <Card className="flex flex-col">
          <div className="flex items-center gap-3 mb-6">
            <div className="p-2 bg-slate-100 dark:bg-slate-800 rounded-xl text-slate-500">
              <ShieldCheckIcon className="w-5 h-5" />
            </div>
            <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100">
              2. Handshake Status
            </h2>
          </div>

          {answer ? (
            <div className="space-y-4 flex-1">
              <p className="text-xs font-bold text-slate-400 uppercase tracking-widest">
                {isCloudMode ? 'Answer Relayed Automatically' : 'Response String'}
              </p>
              <textarea
                readOnly
                value={answer}
                className="w-full h-32 p-3 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl font-mono text-[10px] text-slate-500 resize-none focus:outline-none"
                onClick={(e) => (e.target as HTMLTextAreaElement).select()}
              />
              {!isCloudMode && (
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(answer);
                    addToast('Copied response to clipboard', 'success');
                  }}
                  className="w-full py-3 bg-slate-800 text-white font-bold rounded-xl hover:bg-slate-900 transition-all text-xs"
                >
                  Copy Response String
                </button>
              )}
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-10 opacity-40">
              <ShieldCheckIcon className="w-12 h-12 text-slate-300 mb-4" />
              <p className="text-sm font-medium text-slate-400">
                ICE Servers Configured: {iceServers.length}
              </p>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
};

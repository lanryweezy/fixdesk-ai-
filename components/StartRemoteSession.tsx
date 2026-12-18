import React, { useState, useRef, useEffect, useCallback } from 'react';
import Peer from 'simple-peer';
import { useToast } from '../services/ToastContext';
import { SpinnerIcon } from './icons/Icons';
import { Card } from './common/Card';
import { getActiveApiClient } from '../services/apiClientRef';
import { desktopBridge } from '../services/desktopBridge';
import {
  applyAdaptiveBitrate,
  ChunkedFileReceiver,
  formatBytes,
  sendFileInChunks,
  type FileTransferProgress,
} from '../services/p2pTransfer';

interface StartRemoteSessionProps {
  ticketId?: string;
}

interface DisplayMeta {
  id: string;
  name: string;
  bounds?: { x: number; y: number; width: number; height: number };
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];

export const StartRemoteSession: React.FC<StartRemoteSessionProps> = ({ ticketId }) => {
  const { addToast } = useToast();
  const [offer, setOffer] = useState('');
  const [answer, setAnswer] = useState('');
  const [isConnected, setIsConnected] = useState(false);
  const [iceServers, setIceServers] = useState<RTCIceServer[]>(DEFAULT_ICE_SERVERS);
  const [screenSources, setScreenSources] = useState<DisplayMeta[]>([]);
  const [selectedSourceId, setSelectedSourceId] = useState<string>('');
  const [unattendedArmed, setUnattendedArmed] = useState(false);
  const [curtainActive, setCurtainActive] = useState(false);
  const [voiceActive, setVoiceActive] = useState(false);
  const [transfers, setTransfers] = useState<FileTransferProgress[]>([]);
  const [chatMessages, setChatMessages] = useState<
    Array<{ from: 'me' | 'tech'; text: string; at: string }>
  >([]);
  const [chatDraft, setChatDraft] = useState('');
  const [driverStatus, setDriverStatus] = useState<{
    name: string;
    available: boolean;
    armed: boolean;
    platform: string;
  }>({ name: 'loading', available: false, armed: false, platform: 'unknown' });

  const peerRef = useRef<Peer.Instance | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioStreamRef = useRef<MediaStream | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const receiverRef = useRef<ChunkedFileReceiver>(new ChunkedFileReceiver());
  const activeDisplayBoundsRef = useRef<
    { x: number; y: number; width: number; height: number } | undefined
  >(undefined);

  const apiClient = getActiveApiClient();
  const isCloudMode = Boolean(apiClient);

  const upsertTransfer = useCallback((p: FileTransferProgress) => {
    setTransfers((prev) => {
      const exists = prev.some((t) => t.transferId === p.transferId);
      if (exists) return prev.map((t) => (t.transferId === p.transferId ? p : t));
      return [p, ...prev];
    });
  }, []);

  const captureSourceStream = useCallback(async (sourceId?: string): Promise<MediaStream> => {
    if (window.electronAPI?.getScreenSources) {
      const sources = await window.electronAPI.getScreenSources({ types: ['screen', 'window'] });
      const chosen =
        sources.find((s) => s.id === sourceId) ||
        sources.find((s) => s.id.startsWith('screen:')) ||
        sources[0];
      if (chosen) {
        return navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            mandatory: {
              chromeMediaSource: 'desktop',
              chromeMediaSourceId: chosen.id,
            },
          } as any,
        });
      }
    }
    return navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
  }, []);

  useEffect(() => {
    window.electronAPI?.getInputDriverStatus?.().then(setDriverStatus).catch(() => {});
    Promise.all([
      window.electronAPI?.getScreenSources?.({ types: ['screen', 'window'] }).catch(() => []) ??
        Promise.resolve([]),
      window.electronAPI?.getDisplays?.().catch(() => []) ?? Promise.resolve([]),
    ]).then(([sources, displays]) => {
      const screenOnly = (sources || []).filter((s) => s.id.startsWith('screen:'));
      const enriched: DisplayMeta[] = (sources || []).map((src) => {
        const sIdx = screenOnly.findIndex((s) => s.id === src.id);
        const matchDisplay = sIdx >= 0 ? (displays || [])[sIdx] : undefined;
        return { id: src.id, name: matchDisplay?.label || src.name, bounds: matchDisplay?.bounds };
      });
      setScreenSources(enriched);
      const primary = enriched.find((s) => s.id.startsWith('screen:')) || enriched[0];
      if (primary) {
        setSelectedSourceId(primary.id);
        activeDisplayBoundsRef.current = primary.bounds;
      }
    });

    const offKill = window.electronAPI?.onRemoteKillSwitch?.(() => {
      setDriverStatus((prev) => ({ ...prev, armed: false }));
      setCurtainActive(false);
      addToast('Kill switch triggered (Ctrl+Shift+Esc): Remote input and privacy curtain disabled.', 'info');
    });
    return () => {
      if (typeof offKill === 'function') offKill();
      void window.electronAPI?.setRemoteControlArmed?.(false);
      void window.electronAPI?.setPrivacyCurtain?.(false);
    };
  }, [addToast]);

  const handleStopSession = useCallback(() => {
    void window.electronAPI?.setRemoteControlArmed?.(false).then(setDriverStatus);
    void window.electronAPI?.setPrivacyCurtain?.(false);
    setCurtainActive(false);
    apiClient?.sendRealtime('remote:end', {});
    peerRef.current?.destroy();
    peerRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    audioStreamRef.current?.getTracks().forEach((t) => t.stop());
    audioStreamRef.current = null;
    setVoiceActive(false);
    setIsConnected(false);
    setOffer('');
    setAnswer('');
  }, [apiClient]);

  const handleGenerateOffer = useCallback(
    async (opts?: { autoArm?: boolean; sourceId?: string }) => {
      try {
        const targetSource = opts?.sourceId || selectedSourceId;
        const stream = await captureSourceStream(targetSource);
        streamRef.current = stream;

        if (opts?.autoArm && window.electronAPI?.setRemoteControlArmed) {
          const armedStatus = await window.electronAPI.setRemoteControlArmed(true);
          setDriverStatus(armedStatus);
        }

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
            addToast(
              opts?.autoArm
                ? 'Unattended session offer sent automatically'
                : 'Screen share offer sent to IT support',
              'success'
            );
          } else if (ticketId) {
            await window.electronAPI.upsertRemoteSession({
              ticketId,
              offer: offerStr,
              updatedAt: new Date().toISOString(),
            });
            addToast('Offer saved for local session', 'success');
          }
        });

        peer.on('stream', (remoteStream) => {
          if (remoteAudioRef.current) {
            remoteAudioRef.current.srcObject = remoteStream;
          }
        });

        peer.on('connect', () => {
          setIsConnected(true);
          addToast('IT Technician connected to your screen', 'success');
          // Send display list so technician can switch monitors mid-session
          const displaysPayload = screenSources.filter((s) => s.id.startsWith('screen:'));
          if (displaysPayload.length > 0) {
            peer.send(
              JSON.stringify({
                channel: 'displays-list',
                payload: {
                  activeId: targetSource || displaysPayload[0]?.id,
                  displays: displaysPayload,
                },
              })
            );
          }
        });

        peer.on('data', async (raw) => {
          try {
            const command = JSON.parse(String(raw));

            if (receiverRef.current.handleMessage(command, upsertTransfer)) {
              return;
            }

            if (command.channel === 'clipboard-sync' && typeof command.payload?.text === 'string') {
              navigator.clipboard?.writeText(command.payload.text).catch(() => {});
              addToast('Technician synced clipboard text', 'info');
              return;
            }

            if (command.channel === 'file-transfer' && command.payload?.name && command.payload?.dataUrl) {
              upsertTransfer({
                transferId: `LEGACY-${Date.now()}`,
                name: command.payload.name,
                size: command.payload.size || 0,
                direction: 'download',
                transferredBytes: command.payload.size || 0,
                percent: 100,
                status: 'completed',
                downloadUrl: command.payload.dataUrl,
              });
              addToast(`Technician sent file: ${command.payload.name}`, 'success');
              return;
            }

            if (command.channel === 'session-chat' && typeof command.payload?.text === 'string') {
              setChatMessages((prev) => [
                ...prev,
                { from: 'tech', text: command.payload.text, at: new Date().toLocaleTimeString() },
              ]);
              return;
            }

            if (command.channel === 'privacy-curtain') {
              const enabled = Boolean(command.payload?.enabled);
              setCurtainActive(enabled);
              await window.electronAPI?.setPrivacyCurtain?.(enabled);
              return;
            }

            if (command.channel === 'click-preview' && typeof command.payload?.x === 'number') {
              await window.electronAPI?.showClickPreview?.({
                x: command.payload.x,
                y: command.payload.y,
                label: command.payload.label,
              });
              return;
            }

            if (command.channel === 'request-ui-tree') {
              const tree = (await desktopBridge.getUiTree().catch(() => null)) || {
                ok: false,
                windowTitle: '',
                openWindows: [],
                elements: [],
              };
              peerRef.current?.send(
                JSON.stringify({
                  channel: 'ui-tree-response',
                  payload: {
                    requestId: command.payload?.requestId,
                    windowTitle: tree.windowTitle || '',
                    openWindows: tree.openWindows || [],
                    elements: tree.elements || [],
                  },
                })
              );
              return;
            }

            if (command.channel === 'request-screen-ocr') {
              const ocrRes = (await desktopBridge.getScreenOcr().catch(() => null)) || {
                ok: false,
                blocks: [],
              };
              peerRef.current?.send(
                JSON.stringify({
                  channel: 'screen-ocr-response',
                  payload: {
                    requestId: command.payload?.requestId,
                    blocks: ocrRes.blocks || [],
                  },
                })
              );
              return;
            }

            if (command.channel === 'switch-display' && command.payload?.sourceId) {
              const nextSrcId = String(command.payload.sourceId);
              const matched = screenSources.find((s) => s.id === nextSrcId);
              activeDisplayBoundsRef.current = matched?.bounds;
              setSelectedSourceId(nextSrcId);
              const nextStream = await captureSourceStream(nextSrcId);
              const nextTrack = nextStream.getVideoTracks()[0];
              const oldTrack = streamRef.current?.getVideoTracks()[0];
              if (nextTrack && oldTrack && peerRef.current) {
                peerRef.current.replaceTrack(oldTrack, nextTrack, streamRef.current!);
                oldTrack.stop();
                streamRef.current = nextStream;
                addToast(`Switched shared monitor to ${matched?.name || nextSrcId}`, 'info');
              }
              return;
            }

            if (command.channel === 'bitrate-adapt') {
              const pc = (peerRef.current as any)?._pc as RTCPeerConnection | undefined;
              await applyAdaptiveBitrate(pc, {
                maxBitrateKbps: Number(command.payload?.maxBitrateKbps || 2000),
                maxFramerate: Number(command.payload?.maxFramerate || 30),
                losslessTextMode: Boolean(command.payload?.losslessTextMode),
              });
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

            // Inject active monitor virtual desktop bounds into mouse actions for multi-monitor accuracy
            const enrichedPayload =
              command.channel === 'robot-input-action' && activeDisplayBoundsRef.current
                ? { ...command.payload, displayBounds: activeDisplayBoundsRef.current }
                : command.payload;

            window.electronAPI?.send(command.channel, enrichedPayload);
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
    },
    [
      selectedSourceId,
      captureSourceStream,
      iceServers,
      apiClient,
      ticketId,
      screenSources,
      upsertTransfer,
      handleStopSession,
      addToast,
    ]
  );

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

    const offUnattended = apiClient.on('remote:unattended_connect', (payload) => {
      if (!unattendedArmed || isConnected) return;
      addToast(`Unattended access requested by ${payload.technicianName || 'IT Support'} — connecting...`, 'info');
      void handleGenerateOffer({ autoArm: true });
    });

    const offEnd = apiClient.on('remote:end', () => {
      handleStopSession();
    });

    return () => {
      offSignal();
      offUnattended();
      offEnd();
    };
  }, [apiClient, ticketId, unattendedArmed, isConnected, handleGenerateOffer, handleStopSession, addToast]);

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

  const handleToggleVoice = async () => {
    if (!peerRef.current) return;
    if (voiceActive) {
      audioStreamRef.current?.getTracks().forEach((t) => {
        t.enabled = false;
        t.stop();
      });
      audioStreamRef.current = null;
      setVoiceActive(false);
      addToast('Voice call muted', 'info');
      return;
    }
    try {
      const audio = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      audioStreamRef.current = audio;
      const track = audio.getAudioTracks()[0];
      if (track && streamRef.current) {
        peerRef.current.addTrack(track, streamRef.current);
      }
      setVoiceActive(true);
      addToast('Live voice audio connected', 'success');
    } catch {
      addToast('Microphone permission denied', 'error');
    }
  };

  const handleSendChat = (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatDraft.trim() || !peerRef.current) return;
    const text = chatDraft.trim();
    peerRef.current.send(JSON.stringify({ channel: 'session-chat', payload: { text } }));
    setChatMessages((prev) => [...prev, { from: 'me', text, at: new Date().toLocaleTimeString() }]);
    setChatDraft('');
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
      <audio ref={remoteAudioRef} autoPlay className="hidden" />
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
            ? 'Encrypted WebRTC stream signaled through your FixDesk server. Supports multi-monitor switching, 2 GB chunked file transfer, voice call, and privacy curtain.'
            : 'Standalone mode: copy and exchange the WebRTC handshake strings manually.'}
        </p>
      </div>

      {!isConnected ? (
        <Card className="p-6 space-y-5">
          {screenSources.length > 1 && (
            <div>
              <label className="block text-[11px] font-mono uppercase tracking-wider text-[#71717A] mb-1.5">
                Initial Display or Window ({screenSources.filter((s) => s.id.startsWith('screen:')).length} monitors detected)
              </label>
              <select
                value={selectedSourceId}
                onChange={(e) => {
                  setSelectedSourceId(e.target.value);
                  const m = screenSources.find((s) => s.id === e.target.value);
                  activeDisplayBoundsRef.current = m?.bounds;
                }}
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

          {isCloudMode && (
            <label className="flex items-start gap-2.5 p-3 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] cursor-pointer">
              <input
                type="checkbox"
                checked={unattendedArmed}
                onChange={(e) => setUnattendedArmed(e.target.checked)}
                className="mt-0.5 accent-[#111113]"
              />
              <div>
                <div className="text-xs font-medium text-[#111113] dark:text-[#F4F4F5]">
                  Standby for Unattended IT Access
                </div>
                <div className="text-[11px] text-[#71717A] mt-0.5">
                  Allows authenticated organization technicians to connect automatically without a click when this workstation is unattended. Press Ctrl+Shift+Esc anytime to revoke.
                </div>
              </div>
            </label>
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
                  Screen Share Active {curtainActive ? '· Privacy Curtain ON' : ''}
                </h2>
                <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] mt-0.5">
                  Press <code className="font-mono">Ctrl+Shift+Esc</code> or click Stop anytime to end the session.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void handleToggleVoice()}
                className={`px-3 py-1.5 rounded-md text-xs font-medium border ${
                  voiceActive
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-white dark:bg-[#18181B] text-[#111113] dark:text-[#F4F4F5] border-[#E6E5E0] dark:border-[#26262B]'
                }`}
              >
                {voiceActive ? 'Mute Voice' : 'Join Voice'}
              </button>
              <button
                type="button"
                onClick={handleStopSession}
                className="px-3.5 py-1.5 bg-red-600 hover:bg-red-700 text-white text-xs font-medium rounded-md"
              >
                Stop Sharing
              </button>
            </div>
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

          {/* Chunked 2 GB File Transfer & Clipboard */}
          <div className="pt-4 border-t border-[#E6E5E0] dark:border-[#26262B] space-y-3">
            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file || !peerRef.current) return;
                  try {
                    await sendFileInChunks(
                      file,
                      (msg) => peerRef.current?.send(JSON.stringify(msg)),
                      upsertTransfer
                    );
                    addToast(`Sent ${file.name} (${formatBytes(file.size)})`, 'success');
                  } catch (err) {
                    addToast((err as Error).message, 'error');
                  }
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="px-3 py-1.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#18181B] text-xs font-medium text-[#111113] dark:text-[#F4F4F5] hover:bg-[#FAF9F7] dark:hover:bg-[#1F1F24]"
              >
                Send file (up to 2 GB)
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

            {transfers.length > 0 && (
              <div className="space-y-1.5">
                {transfers.slice(0, 5).map((t) => (
                  <div
                    key={t.transferId}
                    className="flex items-center justify-between gap-2 text-xs px-2.5 py-1.5 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B]"
                  >
                    <span className="truncate font-mono">
                      [{t.direction === 'upload' ? 'UP' : 'DOWN'}] {t.name} ({formatBytes(t.size)})
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono text-[11px] text-[#71717A]">{t.percent}%</span>
                      {t.downloadUrl && (
                        <a
                          href={t.downloadUrl}
                          download={t.name}
                          className="underline text-[#111113] dark:text-white font-medium"
                        >
                          Save
                        </a>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Built-in Session Chat */}
          <div className="pt-4 border-t border-[#E6E5E0] dark:border-[#26262B] space-y-2">
            <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
              Session Chat With Technician
            </div>
            {chatMessages.length > 0 && (
              <div className="max-h-32 overflow-y-auto space-y-1.5 p-2.5 rounded bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B]">
                {chatMessages.map((m, idx) => (
                  <div key={idx} className="text-xs">
                    <span className="font-mono text-[10px] text-[#71717A] mr-1.5">
                      {m.from === 'me' ? 'You' : 'IT'} ({m.at}):
                    </span>
                    <span className="text-[#111113] dark:text-[#F4F4F5]">{m.text}</span>
                  </div>
                ))}
              </div>
            )}
            <form onSubmit={handleSendChat} className="flex gap-2">
              <input
                type="text"
                value={chatDraft}
                onChange={(e) => setChatDraft(e.target.value)}
                placeholder="Message IT technician..."
                className="flex-1 px-2.5 py-1.5 text-xs rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-[#111113] dark:text-[#F4F4F5] outline-none"
              />
              <button
                type="submit"
                disabled={!chatDraft.trim()}
                className="px-3 py-1.5 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium disabled:opacity-40"
              >
                Send
              </button>
            </form>
          </div>
        </Card>
      )}
    </div>
  );
};

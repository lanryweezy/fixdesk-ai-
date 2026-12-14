import React, { useState, useRef, useEffect } from 'react';
import Peer from 'simple-peer';
import { RecordedAction, Solution } from '../types';
import { SaveSolutionModal } from './SaveSolutionModal';
import { Card } from './common/Card';
import { useToast } from '../services/ToastContext';
import { getActiveApiClient } from '../services/apiClientRef';
import { backend } from '../services/backend';
import { SpinnerIcon, StopIcon } from './icons/Icons';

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
  const [receivedFiles, setReceivedFiles] = useState<
    Array<{ name: string; dataUrl: string; from: string }>
  >([]);
  const [isVideoRecording, setIsVideoRecording] = useState(false);
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [qualityPreset, setQualityPreset] = useState<'low' | 'balanced' | 'hd'>('balanced');

  // AI Computer-Use Co-Pilot state
  const [isCopilotOpen, setIsCopilotOpen] = useState(false);
  const [copilotGoal, setCopilotGoal] = useState('');
  const [copilotSteps, setCopilotSteps] = useState<string[]>([]);
  const [isPlanningStep, setIsPlanningStep] = useState(false);
  const [pendingProposal, setPendingProposal] = useState<{
    action: 'run_playbook' | 'click' | 'type' | 'key' | 'scroll' | 'done' | 'escalate';
    requiresApproval: true;
    reasoning: string;
    playbookId?: string;
    x?: number;
    y?: number;
    text?: string;
    key?: string;
    scrollDeltaY?: number;
  } | null>(null);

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
          addToast('WebRTC answer relayed automatically', 'success');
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
      if (now - lastMoveSent < 16) return;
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

    const handleContextMenu = (e: MouseEvent) => e.preventDefault();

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
          if (
            report.type === 'candidate-pair' &&
            report.state === 'succeeded' &&
            typeof report.currentRoundTripTime === 'number'
          ) {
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
      addToast('Unable to read clipboard.', 'error');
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

  const captureGridAnnotatedFrame = (): string | undefined => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return undefined;
    const canvas = document.createElement('canvas');
    const maxW = 1280;
    const scale = video.videoWidth > maxW ? maxW / video.videoWidth : 1;
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    // Draw subtle 10x10 normalized coordinate grid (0.1 .. 0.9) for high-precision VLM click grounding
    ctx.strokeStyle = 'rgba(37, 99, 235, 0.35)';
    ctx.lineWidth = 1;
    ctx.font = 'bold 11px monospace';
    ctx.fillStyle = 'rgba(37, 99, 235, 0.9)';
    for (let i = 1; i <= 9; i++) {
      const frac = i / 10;
      const gx = Math.round(canvas.width * frac);
      const gy = Math.round(canvas.height * frac);
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, canvas.height);
      ctx.stroke();
      ctx.fillText(frac.toFixed(1), gx + 2, 12);

      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(canvas.width, gy);
      ctx.stroke();
      ctx.fillText(frac.toFixed(1), 3, gy - 3);
    }
    return canvas.toDataURL('image/png');
  };

  const handlePlanCopilotStep = async () => {
    if (!apiClient || !copilotGoal.trim()) return;
    setIsPlanningStep(true);
    setPendingProposal(null);
    try {
      const screenshotBase64 = captureGridAnnotatedFrame();
      const proposal = await apiClient.proposeComputerUseStep({
        goal: copilotGoal.trim(),
        platform: 'win32',
        screenshotBase64,
        previousSteps: copilotSteps,
      });
      setPendingProposal(proposal);
    } catch (err) {
      addToast(`AI Co-Pilot failed: ${(err as Error).message}`, 'error');
    } finally {
      setIsPlanningStep(false);
    }
  };

  const handleApproveProposal = () => {
    if (!pendingProposal) return;
    const p = pendingProposal;
    if (p.action === 'click' && typeof p.x === 'number' && typeof p.y === 'number') {
      sendCommand('robot-input-action', { type: 'move', x: p.x, y: p.y });
      sendCommand('robot-input-action', { type: 'mouse_down', button: 'left', x: p.x, y: p.y });
      sendCommand('robot-input-action', { type: 'mouse_up', button: 'left', x: p.x, y: p.y });
      setCopilotSteps((prev) => [...prev, `CLICK (${p.x?.toFixed(2)}, ${p.y?.toFixed(2)}) - ${p.reasoning}`]);
      addToast('Executed approved click on remote machine', 'success');
    } else if (p.action === 'type' && p.text) {
      for (const ch of p.text) {
        sendCommand('robot-input-action', { type: 'key', key: ch });
      }
      setCopilotSteps((prev) => [...prev, `TYPE "${p.text}" - ${p.reasoning}`]);
      addToast('Executed approved text input on remote machine', 'success');
    } else if (p.action === 'key' && p.key) {
      sendCommand('robot-input-action', { type: 'key', key: p.key });
      setCopilotSteps((prev) => [...prev, `KEY ${p.key} - ${p.reasoning}`]);
      addToast(`Pressed ${p.key} on remote machine`, 'success');
    } else if (p.action === 'scroll') {
      sendCommand('robot-input-action', { type: 'scroll', deltaX: 0, deltaY: p.scrollDeltaY || 3 });
      setCopilotSteps((prev) => [...prev, `SCROLL (${p.scrollDeltaY || 3}) - ${p.reasoning}`]);
      addToast('Executed approved scroll on remote machine', 'success');
    } else if (p.action === 'run_playbook') {
      setCopilotSteps((prev) => [...prev, `PLAYBOOK ${p.playbookId} - ${p.reasoning}`]);
      addToast(`Recommended OS playbook: ${p.playbookId} (run from Fleet Devices)`, 'info');
    } else if (p.action === 'done') {
      setCopilotSteps((prev) => [...prev, `DONE - ${p.reasoning}`]);
      addToast('AI Co-Pilot reports goal complete', 'success');
    } else {
      setCopilotSteps((prev) => [...prev, `ESCALATE - ${p.reasoning}`]);
      addToast('AI Co-Pilot recommends manual technician control', 'info');
    }
    setPendingProposal(null);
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
      <div className="flex flex-col h-full space-y-3">
        <header className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#E6E5E0] dark:border-[#26262B]">
          <div className="flex items-center gap-2.5">
            <span className="w-2 h-2 rounded-full bg-emerald-600" />
            <h2 className="text-sm font-semibold text-[#111113] dark:text-[#F4F4F5]">
              Live Remote Session
            </h2>
            <span className="text-[11px] font-mono text-[#71717A]">
              {isCloudMode ? 'WebRTC STUN/TURN' : 'Local P2P'}
            </span>
            {rttMs !== null && (
              <span className="px-2 py-0.5 rounded bg-[#111113] text-emerald-400 font-mono text-[11px] tabular-nums">
                {rttMs} ms
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={qualityPreset}
              onChange={(e) => handleQualityChange(e.target.value as 'low' | 'balanced' | 'hd')}
              className="px-2.5 py-1.5 bg-white dark:bg-[#131316] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-xs text-[#3F3F46] dark:text-[#D4D4D8] outline-none"
              title="Stream quality"
            >
              <option value="low">480p / 15fps</option>
              <option value="balanced">720p / 30fps</option>
              <option value="hd">1080p / 60fps</option>
            </select>
            <button
              type="button"
              onClick={() => void handleSendClipboard()}
              className="px-2.5 py-1.5 bg-white dark:bg-[#131316] text-[#111113] dark:text-[#F4F4F5] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-xs font-medium hover:bg-[#FAF9F7] dark:hover:bg-[#1D1D21]"
            >
              Sync clipboard
            </button>
            <input ref={fileInputRef} type="file" onChange={handleSendFile} className="hidden" />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-2.5 py-1.5 bg-white dark:bg-[#131316] text-[#111113] dark:text-[#F4F4F5] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-xs font-medium hover:bg-[#FAF9F7] dark:hover:bg-[#1D1D21]"
            >
              Send file
            </button>
            <button
              type="button"
              onClick={handleToggleVideoRecording}
              className={`px-2.5 py-1.5 rounded-md text-xs font-medium border ${
                isVideoRecording
                  ? 'bg-red-600 text-white border-red-600'
                  : 'bg-white dark:bg-[#131316] text-[#111113] dark:text-[#F4F4F5] border-[#E6E5E0] dark:border-[#26262B]'
              }`}
            >
              {isVideoRecording ? 'Stop video' : 'Record video'}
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
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium border ${
                isRecording
                  ? 'bg-red-600 text-white border-red-600'
                  : 'bg-white dark:bg-[#131316] text-[#111113] dark:text-[#F4F4F5] border-[#E6E5E0] dark:border-[#26262B]'
              }`}
            >
              {isRecording ? <StopIcon className="w-3.5 h-3.5" /> : <span className="w-2 h-2 rounded-full bg-red-600" />}
              {isRecording ? 'Save playbook' : 'Record steps'}
            </button>
            {isCloudMode && (
              <button
                type="button"
                onClick={() => setIsCopilotOpen((v) => !v)}
                className={`px-2.5 py-1.5 rounded-md text-xs font-medium border ${
                  isCopilotOpen
                    ? 'bg-[#111113] text-white border-[#111113] dark:bg-white dark:text-[#09090B]'
                    : 'bg-white dark:bg-[#131316] text-[#111113] dark:text-[#F4F4F5] border-[#E6E5E0] dark:border-[#26262B]'
                }`}
              >
                {isCopilotOpen ? 'Hide AI Co-Pilot' : 'AI Co-Pilot'}
              </button>
            )}
            <button
              onClick={() => {
                apiClient?.sendRealtime('remote:end', { toUserId: remotePeerUserId });
                if (peerRef.current) peerRef.current.destroy();
                setIsConnected(false);
              }}
              className="px-3 py-1.5 bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium rounded-md hover:opacity-90"
            >
              End session
            </button>
          </div>
        </header>

        {receivedFiles.length > 0 && (
          <div className="px-3.5 py-2 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] flex items-center gap-3 flex-wrap text-xs">
            <span className="text-[#71717A] font-mono text-[11px]">RECEIVED FILES:</span>
            {receivedFiles.map((f, idx) => (
              <a
                key={idx}
                href={f.dataUrl}
                download={f.name}
                className="underline text-[#111113] dark:text-white font-medium"
              >
                {f.name}
              </a>
            ))}
          </div>
        )}

        <div className="flex-1 flex gap-3 min-h-0">
          <div
            ref={viewRef}
            tabIndex={0}
            className="flex-1 bg-[#09090B] rounded-lg border border-[#26262B] overflow-hidden relative focus:outline-none"
          >
            <video ref={videoRef} autoPlay className="w-full h-full object-contain" />
            {pendingProposal?.action === 'click' &&
              typeof pendingProposal.x === 'number' &&
              typeof pendingProposal.y === 'number' && (
                <div
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 z-20"
                  style={{
                    left: `${pendingProposal.x * 100}%`,
                    top: `${pendingProposal.y * 100}%`,
                  }}
                >
                  <div className="w-9 h-9 rounded-full border-2 border-[#2563EB] bg-[#2563EB]/20 flex items-center justify-center">
                    <div className="w-2 h-2 rounded-full bg-[#2563EB]" />
                  </div>
                  <div className="mt-1 px-1.5 py-0.5 rounded bg-[#111113]/90 text-white font-mono text-[10px] whitespace-nowrap">
                    AI TARGET ({pendingProposal.x.toFixed(2)}, {pendingProposal.y.toFixed(2)})
                  </div>
                </div>
              )}
            {isRecording && (
              <div className="absolute top-3 right-3 flex items-center gap-2 px-2.5 py-1 bg-[#111113]/90 rounded border border-[#26262B]">
                <span className="w-1.5 h-1.5 bg-red-500 rounded-full" />
                <span className="text-[10px] font-mono text-white uppercase">
                  REC ({recordedActions.length})
                </span>
              </div>
            )}
          </div>

          {isCopilotOpen && (
            <Card className="w-80 shrink-0 p-4 flex flex-col gap-3 overflow-y-auto">
              <div>
                <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                  Computer-Use Co-Pilot
                </div>
                <p className="text-[11px] text-[#52525B] dark:text-[#A1A1AA] mt-0.5">
                  Captures a 10x10 grid-grounded frame and proposes one human-approved action at a time.
                </p>
              </div>

              <div className="space-y-2">
                <textarea
                  rows={2}
                  value={copilotGoal}
                  onChange={(e) => setCopilotGoal(e.target.value)}
                  placeholder="e.g. Click Disconnect on WireGuard VPN or disable Outlook Work Offline"
                  className="w-full px-2.5 py-2 text-xs rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[#111113] dark:text-[#F4F4F5] outline-none resize-none"
                />
                <button
                  type="button"
                  disabled={!copilotGoal.trim() || isPlanningStep}
                  onClick={() => void handlePlanCopilotStep()}
                  className="w-full py-1.5 px-3 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium hover:opacity-90 disabled:opacity-40"
                >
                  {isPlanningStep ? 'Analyzing frame...' : 'Capture & Plan Next Step'}
                </button>
              </div>

              {pendingProposal && (
                <div className="p-3 rounded-md border border-[#2563EB]/40 bg-[#FAF9F7] dark:bg-[#18181B] space-y-2.5">
                  <div className="flex items-center justify-between text-[11px] font-mono">
                    <span className="uppercase text-[#2563EB] font-semibold">
                      {pendingProposal.action}
                    </span>
                    {typeof pendingProposal.x === 'number' && typeof pendingProposal.y === 'number' && (
                      <span className="text-[#71717A]">
                        ({pendingProposal.x.toFixed(2)}, {pendingProposal.y.toFixed(2)})
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[#111113] dark:text-[#F4F4F5] leading-relaxed">
                    {pendingProposal.reasoning}
                  </p>
                  {pendingProposal.text && (
                    <code className="block px-2 py-1 rounded bg-[#0E0E11] text-[#E4E4E7] font-mono text-[11px]">
                      {pendingProposal.text}
                    </code>
                  )}
                  <div className="flex gap-2 pt-1">
                    <button
                      type="button"
                      onClick={handleApproveProposal}
                      className="flex-1 py-1.5 rounded bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium hover:opacity-90"
                    >
                      Approve &amp; Execute
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingProposal(null)}
                      className="px-2.5 py-1.5 rounded border border-[#E6E5E0] dark:border-[#26262B] text-xs text-[#52525B] dark:text-[#A1A1AA]"
                    >
                      Reject
                    </button>
                  </div>
                </div>
              )}

              {copilotSteps.length > 0 && (
                <div className="pt-2 border-t border-[#E6E5E0] dark:border-[#26262B] space-y-1.5">
                  <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                    Step Log ({copilotSteps.length})
                  </div>
                  <div className="space-y-1 max-h-40 overflow-y-auto">
                    {copilotSteps.map((s, i) => (
                      <div
                        key={i}
                        className="text-[11px] font-mono text-[#52525B] dark:text-[#A1A1AA] bg-[#FAF9F7] dark:bg-[#18181B] px-2 py-1 rounded border border-[#E6E5E0] dark:border-[#26262B]"
                      >
                        {i + 1}. {s}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </Card>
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
    <div className="max-w-5xl mx-auto space-y-5">
      <div className="pb-4 border-b border-[#E6E5E0] dark:border-[#26262B]">
        <div className="flex items-center gap-2.5">
          <h1 className="text-xl font-semibold tracking-tight text-[#111113] dark:text-[#F4F4F5]">
            Remote Desktop Viewer
          </h1>
          {ticketId && (
            <span className="text-[11px] font-mono text-[#71717A] bg-[#F4F3EF] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] px-1.5 py-0.5 rounded">
              {ticketId}
            </span>
          )}
        </div>
        <p className="text-xs text-[#71717A] dark:text-[#A1A1AA] mt-1">
          {isCloudMode
            ? 'Listening on FixDesk WebSocket signaling hub. Incoming offers appear automatically when a user grants consent.'
            : 'Standalone mode: paste a peer WebRTC offer below to connect.'}
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <Card className="p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
              Step 1 · Connection Offer
            </div>

            {isPolling ? (
              <div className="py-12 text-center space-y-2">
                <SpinnerIcon className="w-5 h-5 text-[#71717A] mx-auto" />
                <p className="text-xs text-[#71717A]">Waiting for user stream offer...</p>
              </div>
            ) : !offer ? (
              <div className="space-y-3">
                <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] leading-relaxed">
                  {isCloudMode
                    ? 'Waiting for a WebSocket offer from the remote machine, or paste an offer JSON string manually.'
                    : "Paste the user's WebRTC offer string below to generate a response."}
                </p>
                <textarea
                  value={offer}
                  onChange={(e) => setOffer(e.target.value)}
                  className="w-full h-32 p-3 bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md font-mono text-[11px] text-[#111113] dark:text-[#F4F4F5] outline-none resize-none"
                  placeholder="Paste user offer JSON..."
                />
                <button
                  onClick={handleAcceptOffer}
                  disabled={!offer || Boolean(answer)}
                  className="w-full py-2 bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium rounded-md hover:opacity-90 disabled:opacity-40"
                >
                  Process Offer &amp; Connect
                </button>
              </div>
            ) : (
              <div className="py-8 text-center space-y-3">
                <div className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                  <span className="w-2 h-2 rounded-full bg-emerald-600" />
                  Offer received and ready
                </div>
                <p className="text-xs text-[#71717A]">
                  Establish encrypted peer-to-peer WebRTC screen session.
                </p>
                <button
                  onClick={handleAcceptOffer}
                  disabled={Boolean(answer)}
                  className="w-full py-2 bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium rounded-md hover:opacity-90 disabled:opacity-40"
                >
                  Connect to Machine
                </button>
              </div>
            )}
          </div>
        </Card>

        <Card className="p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
              Step 2 · Handshake &amp; ICE
            </div>

            {answer ? (
              <div className="space-y-3">
                <p className="text-xs text-[#52525B] dark:text-[#A1A1AA]">
                  {isCloudMode ? 'Answer relayed automatically via server.' : 'Copy this answer string back to the user:'}
                </p>
                <textarea
                  readOnly
                  value={answer}
                  className="w-full h-32 p-3 bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md font-mono text-[11px] text-[#71717A] resize-none outline-none"
                  onClick={(e) => (e.target as HTMLTextAreaElement).select()}
                />
                {!isCloudMode && (
                  <button
                    onClick={() => {
                      navigator.clipboard.writeText(answer);
                      addToast('Response copied to clipboard', 'success');
                    }}
                    className="w-full py-2 bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium rounded-md"
                  >
                    Copy Response
                  </button>
                )}
              </div>
            ) : (
              <div className="py-12 text-center space-y-1.5">
                <p className="text-xs font-mono text-[#71717A]">
                  ICE SERVERS CONFIGURED: {iceServers.length}
                </p>
                <p className="text-xs text-[#71717A]">
                  DTLS-SRTP media encryption with explicit local consent arming.
                </p>
              </div>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
};

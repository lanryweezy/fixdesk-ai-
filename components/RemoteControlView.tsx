import React, { useState, useRef, useEffect, useCallback } from 'react';
import Peer from 'simple-peer';
import { RecordedAction, Solution } from '../types';
import type { ManagedDevice } from '../services/apiClient';
import { SaveSolutionModal } from './SaveSolutionModal';
import { Card } from './common/Card';
import { useToast } from '../services/ToastContext';
import { getActiveApiClient } from '../services/apiClientRef';
import { backend } from '../services/backend';
import { SpinnerIcon, StopIcon } from './icons/Icons';
import {
  applyCodecPreference,
  ChunkedFileReceiver,
  formatBytes,
  sendFileInChunks,
  type FileTransferProgress,
  type VideoCodecPreference,
} from '../services/p2pTransfer';

interface RemoteControlViewProps {
  ticketId?: string;
}

interface VideoContentRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface PendingComputerUseProposal {
  stepId?: string;
  action:
    | 'run_playbook'
    | 'batch'
    | 'focus_window'
    | 'window_action'
    | 'launch_url'
    | 'launch_app'
    | 'ui_invoke'
    | 'ui_toggle'
    | 'ui_set_value'
    | 'ui_select'
    | 'ui_read_value'
    | 'ui_expand_tree'
    | 'ui_scroll_into_view'
    | 'ui_click_tray'
    | 'read_clipboard'
    | 'preflight_check'
    | 'paste_text'
    | 'wait_for_ui'
    | 'wait_for_screen_stable'
    | 'hover'
    | 'click'
    | 'double_click'
    | 'right_click'
    | 'drag'
    | 'type'
    | 'key'
    | 'hotkey'
    | 'scroll'
    | 'wait'
    | 'done'
    | 'escalate';
  requiresApproval: true;
  autoApproveEligible: boolean;
  riskLevel: 'low' | 'medium' | 'high';
  safetyReason: string;
  blockedBySafety?: boolean;
  confidence: number;
  reasoning: string;
  targetLabel?: string;
  expectedOutcome?: string;
  playbookId?: string;
  x?: number;
  y?: number;
  fromX?: number;
  fromY?: number;
  displayBounds?: { x: number; y: number; width: number; height: number };
  clauseIndex?: number;
  totalClauses?: number;
  text?: string;
  pressEnter?: boolean;
  replaceExisting?: boolean;
  key?: string;
  modifiers?: Array<'ctrl' | 'shift' | 'alt' | 'meta'>;
  chainedActions?: Array<{
    type: string;
    x?: number;
    y?: number;
    text?: string;
    pressEnter?: boolean;
    replaceExisting?: boolean;
    key?: string;
    modifiers?: string[];
    keys?: string[];
    durationMs?: number;
  }>;
  elementId?: number;
  snappedElement?: string;
  windowTitle?: string;
  windowOp?: 'maximize' | 'minimize' | 'restore' | 'close';
  url?: string;
  appName?: string;
  targetName?: string;
  optionValue?: string;
  readValue?: string;
  controlType?: string;
  nativeInvokeSpec?: {
    mode: 'ui_invoke' | 'ui_toggle' | 'ui_set_value';
    targetName: string;
    controlType?: string;
  };
  recoveryStrategy?: string;
  scrollDeltaY?: number;
  scrollDeltaX?: number;
  waitMs?: number;
  needsZoomRefine?: boolean;
  zoomBox?: { x: number; y: number; width: number; height: number };
  alternativeShortcut?: string;
  stuckWarning?: string;
  providerUsed: string;
}

interface CopilotStepLog {
  action: string;
  targetLabel?: string;
  x?: number;
  y?: number;
  text?: string;
  key?: string;
  modifiers?: string[];
  screenDiffPct?: number;
  localDiffPct?: number;
  verificationStatus?: 'achieved' | 'progressed' | 'no_effect' | 'unexpected_dialog' | 'uac_or_error';
  verificationSummary?: string;
  decision: 'approved' | 'auto_approved' | 'rejected' | 'aborted';
  reasoning: string;
  summary: string;
}

interface RemoteUiTreeElement {
  id?: number;
  name: string;
  controlType: string;
  x: number;
  y: number;
  width: number;
  height: number;
  isEnabled?: boolean;
  focused?: boolean;
  value?: string | null;
  toggleState?: 'on' | 'off' | 'indeterminate' | string | null;
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];

const QUICK_IT_GOALS = [
  'Flush DNS and verify network connectivity',
  'Open Task Manager and check high CPU processes',
  'Disable Work Offline mode in Outlook',
  'Reconnect corporate VPN client',
  'Check Windows sound output device settings',
];

const RISK_BADGE: Record<'low' | 'medium' | 'high', string> = {
  low: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900',
  medium:
    'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900',
  high: 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-900',
};

function computeVideoContentRect(
  container: HTMLDivElement | null,
  video: HTMLVideoElement | null
): VideoContentRect | null {
  if (!container) return null;
  const cw = container.clientWidth;
  const ch = container.clientHeight;
  if (!cw || !ch) return null;
  const vw = video?.videoWidth || cw;
  const vh = video?.videoHeight || ch;
  const containerAspect = cw / ch;
  const videoAspect = vw / vh;
  if (videoAspect > containerAspect) {
    const renderedH = cw / videoAspect;
    return { left: 0, top: (ch - renderedH) / 2, width: cw, height: renderedH };
  }
  const renderedW = ch * videoAspect;
  return { left: (cw - renderedW) / 2, top: 0, width: renderedW, height: ch };
}

function captureLuminanceFingerprint(video: HTMLVideoElement | null): Uint8Array | null {
  if (!video || !video.videoWidth || !video.videoHeight) return null;
  const w = 64;
  const h = 36;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, w, h);
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const luma = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < luma.length; i++, p += 4) {
    luma[i] = Math.round(rgba[p] * 0.299 + rgba[p + 1] * 0.587 + rgba[p + 2] * 0.114);
  }
  return luma;
}

function captureRoiLuminanceFingerprint(
  video: HTMLVideoElement | null,
  cx: number,
  cy: number,
  boxFrac = 0.16
): Uint8Array | null {
  if (!video || !video.videoWidth || !video.videoHeight) return null;
  const half = boxFrac / 2;
  const sx = Math.max(0, Math.min(1 - boxFrac, cx - half)) * video.videoWidth;
  const sy = Math.max(0, Math.min(1 - boxFrac, cy - half)) * video.videoHeight;
  const sw = Math.max(16, boxFrac * video.videoWidth);
  const sh = Math.max(16, boxFrac * video.videoHeight);
  const w = 32;
  const h = 32;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, w, h);
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const luma = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < luma.length; i++, p += 4) {
    luma[i] = Math.round(rgba[p] * 0.299 + rgba[p + 1] * 0.587 + rgba[p + 2] * 0.114);
  }
  return luma;
}

function computeFrameDiffPct(before: Uint8Array | null, after: Uint8Array | null): number | undefined {
  if (!before || !after || before.length !== after.length || before.length === 0) return undefined;
  let changed = 0;
  for (let i = 0; i < before.length; i++) {
    if (Math.abs(before[i] - after[i]) > 14) changed++;
  }
  return Number(((changed / before.length) * 100).toFixed(1));
}

function computeCropBox(x: number, y: number, zoomFactor = 2.5) {
  const width = Number((1 / zoomFactor).toFixed(4));
  const height = Number((1 / zoomFactor).toFixed(4));
  const left = Math.max(0, Math.min(1 - width, x - width / 2));
  const top = Math.max(0, Math.min(1 - height, y - height / 2));
  return {
    x: Number(left.toFixed(4)),
    y: Number(top.toFixed(4)),
    width,
    height,
  };
}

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
  const [codecPref, setCodecPref] = useState<VideoCodecPreference>('auto');
  const [remoteDisplays, setRemoteDisplays] = useState<Array<{ id: string; name: string }>>([]);
  const [activeDisplayId, setActiveDisplayId] = useState<string>('');
  const [privacyCurtainOn, setPrivacyCurtainOn] = useState(false);
  const [voiceCallActive, setVoiceCallActive] = useState(false);
  const [isFilesDrawerOpen, setIsFilesDrawerOpen] = useState(false);
  const [isChatDrawerOpen, setIsChatDrawerOpen] = useState(false);
  const [fileTransfers, setFileTransfers] = useState<FileTransferProgress[]>([]);
  const [sessionChat, setSessionChat] = useState<Array<{ from: 'me' | 'remote'; text: string; at: string }>>([]);
  const [sessionChatDraft, setSessionChatDraft] = useState('');
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const [isDragOverFiles, setIsDragOverFiles] = useState(false);
  const [losslessIdleActive, setLosslessIdleActive] = useState(false);
  const [videoRect, setVideoRect] = useState<VideoContentRect | null>(null);

  // Computer-Use 2.0 Co-Pilot state
  const [isCopilotOpen, setIsCopilotOpen] = useState(false);
  const [copilotSessionId] = useState(() => `CU-${Math.random().toString(36).slice(2, 9).toUpperCase()}`);
  const [copilotGoal, setCopilotGoal] = useState('');
  const [copilotPlatform, setCopilotPlatform] = useState<'win32' | 'darwin' | 'linux'>('win32');
  const [copilotMode, setCopilotMode] = useState<'step' | 'guided_auto'>('step');
  const [copilotLog, setCopilotLog] = useState<CopilotStepLog[]>([]);
  const [isPlanningStep, setIsPlanningStep] = useState(false);
  const [isRefiningTarget, setIsRefiningTarget] = useState(false);
  const [isVerifyingAction, setIsVerifyingAction] = useState(false);
  const [autoCountdownSec, setAutoCountdownSec] = useState<number | null>(null);
  const [autoStepsRun, setAutoStepsRun] = useState(0);
  const [lastFrameBase64, setLastFrameBase64] = useState<string | undefined>(undefined);
  const [lastScreenDiffPct, setLastScreenDiffPct] = useState<number | undefined>(undefined);
  const [lastLocalDiffPct, setLastLocalDiffPct] = useState<number | undefined>(undefined);
  const [liveUiTree, setLiveUiTree] = useState<RemoteUiTreeElement[]>([]);
  const [liveWindowTitle, setLiveWindowTitle] = useState<string>('');
  const [liveOpenWindows, setLiveOpenWindows] = useState<Array<{ title: string; processName: string; isForeground?: boolean }>>([]);
  const [liveOcrBlocks, setLiveOcrBlocks] = useState<Array<{ text: string; x: number; y: number; width: number; height: number }>>([]);
  const [preferNativeInvoke, setPreferNativeInvoke] = useState(false);
  const [failedTargets, setFailedTargets] = useState<Array<{ x?: number; y?: number; targetName?: string }>>([]);
  const [cuBenchmark, setCuBenchmark] = useState<{
    scorePercent: number;
    passedScenarios: number;
    totalScenarios: number;
    averageLatencyMs: number;
    results: Array<{ id: string; capability: string; passed: boolean; detail: string }>;
  } | null>(null);
  const [isRunningCuBenchmark, setIsRunningCuBenchmark] = useState(false);
  const [showUiXray, setShowUiXray] = useState(false);
  const [pendingProposal, setPendingProposal] = useState<PendingComputerUseProposal | null>(null);
  const [isDraggingReticle, setIsDraggingReticle] = useState(false);
  const [orgDevices, setOrgDevices] = useState<ManagedDevice[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [isRunningPlaybook, setIsRunningPlaybook] = useState(false);
  const [subTasks, setSubTasks] = useState<
    Array<{ id: string; title: string; actionHint: string; checkpoint: string; status: 'pending' | 'completed' }>
  >([]);
  const [isDecomposing, setIsDecomposing] = useState(false);
  const [savedRecipes, setSavedRecipes] = useState<Array<{ id: string; name: string; goalPattern: string; steps: any[] }>>([]);
  const uiTreeResolverRef = useRef<
    ((res: {
      windowTitle: string;
      openWindows: Array<{ title: string; processName: string; isForeground?: boolean }>;
      elements: RemoteUiTreeElement[];
    }) => void) | null
  >(null);
  const ocrResolverRef = useRef<
    ((blocks: Array<{ text: string; x: number; y: number; width: number; height: number }>) => void) | null
  >(null);

  const peerRef = useRef<Peer.Instance | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const videoRecorderRef = useRef<MediaRecorder | null>(null);
  const videoChunksRef = useRef<Blob[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const autoTimerRef = useRef<number | null>(null);
  const fileReceiverRef = useRef<ChunkedFileReceiver>(new ChunkedFileReceiver());
  const localAudioRef = useRef<MediaStream | null>(null);
  const lastMouseActivityRef = useRef<number>(Date.now());

  const upsertFileTransfer = useCallback((p: FileTransferProgress) => {
    setFileTransfers((prev) => {
      const exists = prev.some((t) => t.transferId === p.transferId);
      if (exists) return prev.map((t) => (t.transferId === p.transferId ? p : t));
      return [p, ...prev];
    });
  }, []);

  const apiClient = getActiveApiClient();
  const isCloudMode = Boolean(apiClient);

  const refreshVideoRect = useCallback(() => {
    setVideoRect(computeVideoContentRect(viewRef.current, videoRef.current));
  }, []);

  useEffect(() => {
    if (!isConnected) return;
    refreshVideoRect();
    const ro = new ResizeObserver(() => refreshVideoRect());
    if (viewRef.current) ro.observe(viewRef.current);
    const vid = videoRef.current;
    if (vid) vid.addEventListener('loadedmetadata', refreshVideoRect);
    window.addEventListener('resize', refreshVideoRect);
    return () => {
      ro.disconnect();
      if (vid) vid.removeEventListener('loadedmetadata', refreshVideoRect);
      window.removeEventListener('resize', refreshVideoRect);
    };
  }, [isConnected, isCopilotOpen, refreshVideoRect]);

  useEffect(() => {
    if (!apiClient || !isCopilotOpen) return;
    apiClient
      .listDevices()
      .then((list) => {
        setOrgDevices(list);
        if (!selectedDeviceId && list.length > 0) {
          const onlineFirst = list.find((d) => d.online) || list[0];
          setSelectedDeviceId(onlineFirst.id);
        }
      })
      .catch(() => {});
    apiClient
      .listComputerUseRecipes()
      .then(setSavedRecipes)
      .catch(() => {});
  }, [apiClient, isCopilotOpen, selectedDeviceId]);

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
        setTimeout(refreshVideoRect, 150);
      });

      peer.on('data', (raw) => {
        try {
          const msg = JSON.parse(String(raw));
          if (fileReceiverRef.current.handleMessage(msg, upsertFileTransfer)) {
            return;
          }
          if (msg.channel === 'ui-tree-response' && Array.isArray(msg.payload?.elements)) {
            const elements: RemoteUiTreeElement[] = msg.payload.elements.map((el: any, idx: number) => ({
              ...el,
              id: typeof el.id === 'number' ? el.id : idx + 1,
            }));
            const windowTitle = typeof msg.payload.windowTitle === 'string' ? msg.payload.windowTitle : '';
            const openWindows = Array.isArray(msg.payload.openWindows) ? msg.payload.openWindows : [];
            setLiveUiTree(elements);
            setLiveWindowTitle(windowTitle);
            if (openWindows.length > 0) setLiveOpenWindows(openWindows);
            if (uiTreeResolverRef.current) {
              const fn = uiTreeResolverRef.current;
              uiTreeResolverRef.current = null;
              fn({ windowTitle, openWindows, elements });
            }
            return;
          }
          if (msg.channel === 'screen-ocr-response' && Array.isArray(msg.payload?.blocks)) {
            setLiveOcrBlocks(msg.payload.blocks);
            if (ocrResolverRef.current) {
              const fn = ocrResolverRef.current;
              ocrResolverRef.current = null;
              fn(msg.payload.blocks);
            }
            return;
          }
          if (msg.channel === 'displays-list' && Array.isArray(msg.payload?.displays)) {
            setRemoteDisplays(msg.payload.displays);
            if (msg.payload.activeId) setActiveDisplayId(msg.payload.activeId);
            return;
          }
          if (msg.channel === 'session-chat' && typeof msg.payload?.text === 'string') {
            setSessionChat((prev) => [
              ...prev,
              { from: 'remote', text: msg.payload.text, at: new Date().toLocaleTimeString() },
            ]);
            setUnreadChatCount((c) => c + 1);
            return;
          }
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

  const sendCommand = useCallback(
    (channel: string, payload: any) => {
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
    },
    [isConnected, isRecording]
  );

  const clientToVideoNorm = useCallback((clientX: number, clientY: number) => {
    const view = viewRef.current;
    if (!view) return { x: 0.5, y: 0.5 };
    const box = view.getBoundingClientRect();
    const content = computeVideoContentRect(view, videoRef.current) || {
      left: 0,
      top: 0,
      width: box.width,
      height: box.height,
    };
    const relX = clientX - box.left - content.left;
    const relY = clientY - box.top - content.top;
    return {
      x: Math.max(0, Math.min(1, relX / Math.max(1, content.width))),
      y: Math.max(0, Math.min(1, relY / Math.max(1, content.height))),
    };
  }, []);

  // Mouse & keyboard forwarding (with exact video content box + focus guard so typing in inputs is never hijacked)
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !isConnected) return;

    let lastMoveSent = 0;
    const buttonName = (btn: number): 'left' | 'right' | 'middle' =>
      btn === 2 ? 'right' : btn === 1 ? 'middle' : 'left';

    const handleMouseMove = (e: MouseEvent) => {
      if (isDraggingReticle) return;
      lastMouseActivityRef.current = Date.now();
      const now = performance.now();
      if (now - lastMoveSent < 16) return;
      lastMoveSent = now;
      const coords = clientToVideoNorm(e.clientX, e.clientY);
      sendCommand('robot-input-action', { type: 'move', ...coords });
    };

    const handleMouseDown = (e: MouseEvent) => {
      if (isDraggingReticle) return;
      e.preventDefault();
      view.focus();
      const coords = clientToVideoNorm(e.clientX, e.clientY);
      sendCommand('robot-input-action', {
        type: 'mouse_down',
        button: buttonName(e.button),
        ...coords,
      });
    };

    const handleMouseUp = (e: MouseEvent) => {
      if (isDraggingReticle) return;
      e.preventDefault();
      const coords = clientToVideoNorm(e.clientX, e.clientY);
      sendCommand('robot-input-action', {
        type: 'mouse_up',
        button: buttonName(e.button),
        ...coords,
      });
    };

    const handleContextMenu = (e: MouseEvent) => e.preventDefault();

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      const coords = clientToVideoNorm(e.clientX, e.clientY);
      const deltaY = Math.sign(e.deltaY) * Math.max(1, Math.round(Math.abs(e.deltaY) / 40));
      const deltaX = Math.sign(e.deltaX) * Math.max(0, Math.round(Math.abs(e.deltaX) / 40));
      sendCommand('robot-input-action', { type: 'scroll', ...coords, deltaX, deltaY });
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      // Emergency Abort for Guided Auto-Run
      if (e.key === 'Escape' && autoCountdownSec !== null) {
        e.preventDefault();
        if (autoTimerRef.current) {
          window.clearInterval(autoTimerRef.current);
          autoTimerRef.current = null;
        }
        setAutoCountdownSec(null);
        setCopilotMode('step');
        addToast('Guided Auto-Run aborted (ESC). Switched to Step-by-Step.', 'info');
        return;
      }

      // Never hijack typing inside local UI inputs/textareas/selects
      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          active.isContentEditable)
      ) {
        return;
      }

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
  }, [isConnected, isDraggingReticle, autoCountdownSec, clientToVideoNorm, sendCommand, addToast]);

  // Interactive drag-to-nudge AI target reticle
  useEffect(() => {
    if (!isDraggingReticle) return;
    const onMove = (e: MouseEvent) => {
      const coords = clientToVideoNorm(e.clientX, e.clientY);
      setPendingProposal((prev) =>
        prev
          ? {
              ...prev,
              x: Number(coords.x.toFixed(4)),
              y: Number(coords.y.toFixed(4)),
            }
          : prev
      );
    };
    const onUp = () => setIsDraggingReticle(false);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [isDraggingReticle, clientToVideoNorm]);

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
        let measuredRtt: number | null = null;
        stats.forEach((report: any) => {
          if (
            report.type === 'candidate-pair' &&
            report.state === 'succeeded' &&
            typeof report.currentRoundTripTime === 'number'
          ) {
            measuredRtt = Math.round(report.currentRoundTripTime * 1000);
            setRttMs(measuredRtt);
          }
        });
        // Adaptive Bitrate + Lossless Idle Text Mode controller
        const idleMs = Date.now() - lastMouseActivityRef.current;
        const isIdle = idleMs > 2200;
        setLosslessIdleActive(isIdle);
        if (measuredRtt !== null) {
          const highLatency = measuredRtt > 180;
          sendCommand('bitrate-adapt', {
            maxBitrateKbps: isIdle ? 4500 : highLatency ? 700 : qualityPreset === 'hd' ? 4000 : qualityPreset === 'low' ? 800 : 2000,
            maxFramerate: isIdle ? 8 : highLatency ? 12 : qualityPreset === 'hd' ? 60 : qualityPreset === 'low' ? 15 : 30,
            losslessTextMode: isIdle,
          });
        }
      } catch {
        // Ignore stats read error
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [isConnected, qualityPreset, sendCommand]);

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

  const dispatchChunkedFile = async (file: File) => {
    if (!peerRef.current || !isConnected) return;
    setIsFilesDrawerOpen(true);
    try {
      await sendFileInChunks(
        file,
        (msg) => peerRef.current?.send(JSON.stringify(msg)),
        upsertFileTransfer
      );
      addToast(`Transferred ${file.name} (${formatBytes(file.size)})`, 'success');
    } catch (err) {
      addToast((err as Error).message, 'error');
    }
  };

  const handleSendFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    void dispatchChunkedFile(file);
    e.target.value = '';
  };

  const handleSwitchDisplay = (sourceId: string) => {
    setActiveDisplayId(sourceId);
    sendCommand('switch-display', { sourceId });
    addToast('Switching remote monitor...', 'info');
  };

  const handleCodecChange = (nextCodec: VideoCodecPreference) => {
    setCodecPref(nextCodec);
    const pc = (peerRef.current as any)?._pc as RTCPeerConnection | undefined;
    const ok = applyCodecPreference(pc, nextCodec);
    addToast(
      ok ? `Preferred video codec: ${nextCodec.toUpperCase()}` : `Codec preference set to ${nextCodec.toUpperCase()}`,
      'info'
    );
  };

  const handleTogglePrivacyCurtain = () => {
    const next = !privacyCurtainOn;
    setPrivacyCurtainOn(next);
    sendCommand('privacy-curtain', { enabled: next });
    addToast(
      next
        ? 'Privacy Curtain enabled: remote physical monitor blanked.'
        : 'Privacy Curtain disabled: remote monitor restored.',
      'info'
    );
  };

  const handleToggleVoiceCall = async () => {
    if (!peerRef.current) return;
    if (voiceCallActive) {
      localAudioRef.current?.getTracks().forEach((t) => {
        t.enabled = false;
        t.stop();
      });
      localAudioRef.current = null;
      setVoiceCallActive(false);
      addToast('Voice call ended', 'info');
      return;
    }
    try {
      const audioStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      localAudioRef.current = audioStream;
      const track = audioStream.getAudioTracks()[0];
      if (track) {
        peerRef.current.addTrack(track, audioStream);
      }
      setVoiceCallActive(true);
      addToast('Live WebRTC voice call started', 'success');
    } catch {
      addToast('Microphone permission denied', 'error');
    }
  };

  const handleSendSessionChat = (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionChatDraft.trim()) return;
    const text = sessionChatDraft.trim();
    sendCommand('session-chat', { text });
    setSessionChat((prev) => [...prev, { from: 'me', text, at: new Date().toLocaleTimeString() }]);
    setSessionChatDraft('');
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

  const probeRemoteUiTree = useCallback(async (): Promise<{
    windowTitle: string;
    openWindows: Array<{ title: string; processName: string; isForeground?: boolean }>;
    elements: RemoteUiTreeElement[];
  }> => {
    if (!peerRef.current || !isConnected) {
      return { windowTitle: liveWindowTitle, openWindows: liveOpenWindows, elements: liveUiTree };
    }
    return new Promise((resolve) => {
      const t = window.setTimeout(() => {
        uiTreeResolverRef.current = null;
        resolve({ windowTitle: '', openWindows: [], elements: [] });
      }, 1500);
      uiTreeResolverRef.current = (res) => {
        window.clearTimeout(t);
        resolve(res);
      };
      sendCommand('request-ui-tree', { requestId: `UIA-${Date.now()}` });
    });
  }, [isConnected, liveOpenWindows, liveUiTree, liveWindowTitle, sendCommand]);

  const probeRemoteScreenOcr = useCallback(async (): Promise<
    Array<{ text: string; x: number; y: number; width: number; height: number }>
  > => {
    if (!peerRef.current || !isConnected) return liveOcrBlocks;
    return new Promise((resolve) => {
      const t = window.setTimeout(() => {
        ocrResolverRef.current = null;
        resolve([]);
      }, 2800);
      ocrResolverRef.current = (blocks) => {
        window.clearTimeout(t);
        resolve(blocks);
      };
      sendCommand('request-screen-ocr', { requestId: `OCR-${Date.now()}` });
    });
  }, [isConnected, liveOcrBlocks, sendCommand]);

  const captureGridAnnotatedFrame = useCallback((uiTreeForSom?: RemoteUiTreeElement[]): string | undefined => {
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

    // Draw subtle 10x10 normalized coordinate grid (0.1 .. 0.9) for precision VLM click grounding
    ctx.strokeStyle = 'rgba(37, 99, 235, 0.30)';
    ctx.lineWidth = 1;
    ctx.font = 'bold 11px monospace';
    ctx.fillStyle = 'rgba(37, 99, 235, 0.92)';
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

    // Computer-Use 4.0: Draw Set-of-Mark (SoM) numbered bounding boxes [1]..[N] for interactive UIA elements
    if (Array.isArray(uiTreeForSom) && uiTreeForSom.length > 0) {
      ctx.font = 'bold 10px monospace';
      for (const el of uiTreeForSom.slice(0, 50)) {
        if (el.isEnabled === false || !el.width || !el.height) continue;
        const bx = Math.round(el.x * canvas.width);
        const by = Math.round(el.y * canvas.height);
        const bw = Math.max(8, Math.round(el.width * canvas.width));
        const bh = Math.max(8, Math.round(el.height * canvas.height));
        ctx.strokeStyle = 'rgba(16, 185, 129, 0.85)';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(bx, by, bw, bh);
        const tag = String(el.id ?? '');
        if (tag) {
          const tw = Math.max(16, tag.length * 7 + 6);
          ctx.fillStyle = '#059669';
          ctx.fillRect(bx, Math.max(0, by - 13), tw, 13);
          ctx.fillStyle = '#FFFFFF';
          ctx.fillText(tag, bx + 3, Math.max(10, by - 3));
        }
      }
    }
    return canvas.toDataURL('image/png');
  }, []);

  const captureZoomedCropFrame = useCallback(
    (box: { x: number; y: number; width: number; height: number }): string | undefined => {
      const video = videoRef.current;
      if (!video || !video.videoWidth || !video.videoHeight) return undefined;
      const sx = Math.round(box.x * video.videoWidth);
      const sy = Math.round(box.y * video.videoHeight);
      const sw = Math.max(32, Math.round(box.width * video.videoWidth));
      const sh = Math.max(32, Math.round(box.height * video.videoHeight));

      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = Math.round((sh / sw) * 640);
      const ctx = canvas.getContext('2d');
      if (!ctx) return undefined;
      ctx.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);

      // Fine 10x10 local sub-grid inside the 2.5x zoom crop
      ctx.strokeStyle = 'rgba(234, 88, 12, 0.45)';
      ctx.lineWidth = 1;
      ctx.font = 'bold 11px monospace';
      ctx.fillStyle = 'rgba(234, 88, 12, 0.95)';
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
    },
    []
  );

  const cancelAutoCountdown = useCallback(() => {
    if (autoTimerRef.current) {
      window.clearInterval(autoTimerRef.current);
      autoTimerRef.current = null;
    }
    setAutoCountdownSec(null);
  }, []);

  const handlePlanCopilotStep = useCallback(
    async (
      overrideLog?: CopilotStepLog[],
      overrideDiff?: number,
      allowAutoChain = false,
      overrideLocalDiff?: number
    ) => {
      if (!apiClient || !copilotGoal.trim()) return;
      cancelAutoCountdown();
      setIsPlanningStep(true);
      setPendingProposal(null);
      try {
        // Computer-Use 5.0: Probe live OS Accessibility + openWindows; fall back to native OS OCR when UIA is empty (Citrix/RDP/Canvas)
        const probe = await probeRemoteUiTree();
        const uiTree = probe.elements.length > 0 ? probe.elements : undefined;
        const openWindows = probe.openWindows.length > 0 ? probe.openWindows : undefined;
        const windowTitle = probe.windowTitle || undefined;
        let ocrBlocks = liveOcrBlocks.length > 0 ? liveOcrBlocks : undefined;
        if (!uiTree && peerRef.current && isConnected) {
          const freshOcr = await probeRemoteScreenOcr();
          if (freshOcr.length > 0) ocrBlocks = freshOcr;
        }
        const screenshotBase64 = captureGridAnnotatedFrame(uiTree);
        const history = overrideLog || copilotLog;
        const vid = videoRef.current;
        let proposal = await apiClient.proposeComputerUseStep({
          goal: copilotGoal.trim(),
          platform: copilotPlatform,
          screenshotBase64,
          previousScreenshotBase64: lastFrameBase64,
          previousSteps: history.map((h) => h.summary),
          stepHistory: history.map((h) => ({
            action: h.action,
            targetLabel: h.targetLabel,
            x: h.x,
            y: h.y,
            text: h.text,
            key: h.key,
            modifiers: h.modifiers,
            screenDiffPct: h.screenDiffPct,
            localDiffPct: h.localDiffPct,
            decision: h.decision,
            reasoning: h.reasoning,
          })),
          lastScreenDiffPct: overrideDiff ?? lastScreenDiffPct,
          lastLocalDiffPct: overrideLocalDiff ?? lastLocalDiffPct,
          screenResolution:
            vid?.videoWidth && vid?.videoHeight
              ? { width: vid.videoWidth, height: vid.videoHeight }
              : undefined,
          uiTree,
          ocrBlocks,
          openWindows,
          failedTargets: failedTargets.length > 0 ? failedTargets : undefined,
          preferNativeInvoke,
          windowTitle,
          sessionId: copilotSessionId,
          ticketId,
        });

        // Computer-Use 4.0: Automatic Stage-2 2.5x Zoom Refinement for small/low-confidence vision targets
        if (
          proposal.needsZoomRefine &&
          proposal.zoomBox &&
          typeof proposal.x === 'number' &&
          typeof proposal.y === 'number' &&
          !proposal.providerUsed.startsWith('builtin') &&
          !proposal.providerUsed.startsWith('os-uia') &&
          !proposal.providerUsed.startsWith('org-recipe')
        ) {
          const croppedScreenshotBase64 = captureZoomedCropFrame(proposal.zoomBox);
          if (croppedScreenshotBase64) {
            try {
              const refined = await apiClient.refineComputerUseTarget({
                goal: copilotGoal.trim(),
                targetLabel: proposal.targetLabel || proposal.reasoning,
                cropBox: proposal.zoomBox,
                croppedScreenshotBase64,
                initialX: proposal.x,
                initialY: proposal.y,
              });
              if (refined.refinedByVision) {
                proposal = {
                  ...proposal,
                  x: refined.x,
                  y: refined.y,
                  confidence: refined.confidence,
                  needsZoomRefine: false,
                  reasoning: `${proposal.reasoning} [Auto 2.5x Zoom Refined: ${refined.reasoning}]`,
                };
              }
            } catch {
              // Keep Stage-1 proposal if Stage-2 times out
            }
          }
        }

        setLastFrameBase64(screenshotBase64);
        setPendingProposal(proposal);

        // If Guided Auto-Run is active and server marks this step strictly low-risk auto-eligible
        if (
          allowAutoChain &&
          copilotMode === 'guided_auto' &&
          proposal.autoApproveEligible &&
          proposal.riskLevel === 'low' &&
          !proposal.blockedBySafety &&
          !proposal.stuckWarning &&
          autoStepsRun < 8
        ) {
          setAutoCountdownSec(2);
        } else if (
          allowAutoChain &&
          copilotMode === 'guided_auto' &&
          (proposal.riskLevel !== 'low' || proposal.blockedBySafety || proposal.stuckWarning)
        ) {
          addToast(
            `Guided Auto-Run paused: ${proposal.riskLevel.toUpperCase()} risk step requires manual approval.`,
            'info'
          );
        }
      } catch (err) {
        addToast(`AI Co-Pilot failed: ${(err as Error).message}`, 'error');
      } finally {
        setIsPlanningStep(false);
      }
    },
    [
      apiClient,
      copilotGoal,
      copilotPlatform,
      copilotLog,
      lastFrameBase64,
      lastScreenDiffPct,
      lastLocalDiffPct,
      copilotSessionId,
      ticketId,
      copilotMode,
      autoStepsRun,
      cancelAutoCountdown,
      probeRemoteUiTree,
      captureGridAnnotatedFrame,
      captureZoomedCropFrame,
      addToast,
    ]
  );

  const handleZoomRefine = async () => {
    if (!apiClient || !pendingProposal) return;
    if (typeof pendingProposal.x !== 'number' || typeof pendingProposal.y !== 'number') return;
    setIsRefiningTarget(true);
    try {
      const box = pendingProposal.zoomBox || computeCropBox(pendingProposal.x, pendingProposal.y, 2.5);
      const croppedScreenshotBase64 = captureZoomedCropFrame(box);
      const refined = await apiClient.refineComputerUseTarget({
        goal: copilotGoal.trim(),
        targetLabel: pendingProposal.targetLabel || pendingProposal.reasoning,
        cropBox: box,
        croppedScreenshotBase64,
        initialX: pendingProposal.x,
        initialY: pendingProposal.y,
      });
      setPendingProposal((prev) =>
        prev
          ? {
              ...prev,
              x: refined.x,
              y: refined.y,
              confidence: refined.confidence,
              needsZoomRefine: false,
              reasoning: `${prev.reasoning} [2.5x Zoom Refined: ${refined.reasoning}]`,
            }
          : prev
      );
      addToast(
        refined.refinedByVision
          ? `Refined target to (${refined.x.toFixed(3)}, ${refined.y.toFixed(3)})`
          : refined.reasoning,
        'info'
      );
    } catch (err) {
      addToast(`Zoom refinement failed: ${(err as Error).message}`, 'error');
    } finally {
      setIsRefiningTarget(false);
    }
  };

  const handleApproveProposal = useCallback(
    async (decision: 'approved' | 'auto_approved' = 'approved') => {
      if (!pendingProposal) return;
      cancelAutoCountdown();
      const p = pendingProposal;
      const beforeLuma = captureLuminanceFingerprint(videoRef.current);
      const beforeRoi =
        typeof p.x === 'number' && typeof p.y === 'number'
          ? captureRoiLuminanceFingerprint(videoRef.current, p.x, p.y)
          : null;
      const beforeUiSnapshot = [...liveUiTree];
      const beforeWinTitle = liveWindowTitle;

      let summary = '';
      // Item #14: Show 550ms blue pre-click ring on remote employee screen before spatial clicks
      if (
        ['click', 'double_click', 'right_click'].includes(p.action) &&
        typeof p.x === 'number' &&
        typeof p.y === 'number'
      ) {
        sendCommand('click-preview', { x: p.x, y: p.y, label: p.targetLabel });
        await new Promise((r) => setTimeout(r, 550));
      }
      if (p.action === 'focus_window' && (p.windowTitle || p.targetName)) {
        sendCommand('robot-input-action', {
          type: 'focus_window',
          windowTitle: p.windowTitle || p.targetName,
        });
        summary = `FOCUS_WINDOW "${p.windowTitle || p.targetName}"`;
      } else if (p.action === 'window_action' && (p.windowTitle || p.targetName) && p.windowOp) {
        sendCommand('robot-input-action', {
          type: 'window_action',
          windowTitle: p.windowTitle || p.targetName,
          windowOp: p.windowOp,
        });
        summary = `WINDOW_ACTION ${p.windowOp.toUpperCase()} "${p.windowTitle || p.targetName}"`;
      } else if (p.action === 'launch_url' && (p.url || p.text)) {
        sendCommand('robot-input-action', {
          type: 'launch_url',
          url: p.url || p.text,
        });
        summary = `LAUNCH_URL "${p.url || p.text}"`;
      } else if (p.action === 'launch_app' && (p.appName || p.targetName)) {
        sendCommand('robot-input-action', {
          type: 'launch_app',
          appName: p.appName || p.targetName,
        });
        summary = `LAUNCH_APP "${p.appName || p.targetName}"`;
      } else if (p.action === 'wait_for_screen_stable') {
        sendCommand('robot-input-action', {
          type: 'wait_for_screen_stable',
          timeoutMs: p.waitMs || 4000,
        });
        summary = `WAIT_FOR_SCREEN_STABLE (max ${p.waitMs || 4000}ms)`;
      } else if (p.action === 'ui_select' && (p.targetName || p.snappedElement) && p.optionValue) {
        sendCommand('robot-input-action', {
          type: 'ui_select',
          targetName: p.targetName || p.snappedElement,
          optionValue: p.optionValue,
          controlType: p.controlType,
        });
        summary = `UI_SELECT "${p.targetName || p.snappedElement}" -> "${p.optionValue}"`;
      } else if (p.action === 'ui_read_value' && (p.targetName || p.snappedElement)) {
        sendCommand('robot-input-action', {
          type: 'ui_read_value',
          targetName: p.targetName || p.snappedElement,
          controlType: p.controlType,
        });
        summary = `UI_READ_VALUE "${p.targetName || p.snappedElement}"${p.readValue ? ` = "${p.readValue}"` : ''}`;
      } else if (p.action === 'ui_expand_tree' && (p.targetName || p.snappedElement)) {
        sendCommand('robot-input-action', {
          type: 'ui_expand_tree',
          targetName: p.targetName || p.snappedElement,
        });
        summary = `UI_EXPAND_TREE "${p.targetName || p.snappedElement}"`;
      } else if (p.action === 'ui_scroll_into_view' && (p.targetName || p.snappedElement)) {
        sendCommand('robot-input-action', {
          type: 'ui_scroll_into_view',
          targetName: p.targetName || p.snappedElement,
        });
        summary = `UI_SCROLL_INTO_VIEW "${p.targetName || p.snappedElement}"`;
      } else if (p.action === 'ui_click_tray' && (p.targetName || p.snappedElement)) {
        sendCommand('robot-input-action', {
          type: 'ui_click_tray',
          targetName: p.targetName || p.snappedElement,
        });
        summary = `UI_CLICK_TRAY "${p.targetName || p.snappedElement}"`;
      } else if (p.action === 'read_clipboard') {
        sendCommand('robot-input-action', {
          type: 'read_clipboard',
        });
        summary = 'READ_CLIPBOARD (secret-redacted)';
      } else if (p.action === 'hover' && typeof p.x === 'number' && typeof p.y === 'number') {
        sendCommand('robot-input-action', {
          type: 'hover',
          x: p.x,
          y: p.y,
          durationMs: p.waitMs || 450,
        });
        summary = `HOVER (${p.x.toFixed(3)}, ${p.y.toFixed(3)})`;
      } else if (p.action === 'ui_invoke' && (p.targetName || p.snappedElement)) {
        sendCommand('robot-input-action', {
          type: 'ui_invoke',
          targetName: p.targetName || p.snappedElement,
          controlType: p.controlType,
        });
        summary = `UI_INVOKE "${p.targetName || p.snappedElement}"`;
      } else if (p.action === 'ui_toggle' && (p.targetName || p.snappedElement)) {
        sendCommand('robot-input-action', {
          type: 'ui_toggle',
          targetName: p.targetName || p.snappedElement,
          controlType: p.controlType,
        });
        summary = `UI_TOGGLE "${p.targetName || p.snappedElement}"`;
      } else if (p.action === 'ui_set_value' && (p.targetName || p.snappedElement) && p.text) {
        sendCommand('robot-input-action', {
          type: 'ui_set_value',
          targetName: p.targetName || p.snappedElement,
          controlType: p.controlType,
          text: p.text,
        });
        summary = `UI_SET_VALUE "${p.targetName || p.snappedElement}" = "${p.text.slice(0, 28)}"`;
      } else if (p.action === 'batch' && Array.isArray(p.chainedActions) && p.chainedActions.length > 0) {
        sendCommand('robot-input-action', {
          type: 'batch',
          actions: p.chainedActions,
        });
        summary = `BATCH (${p.chainedActions.length} atomic steps: ${p.targetLabel || 'sequence'})`;
      } else if (p.action === 'click' && typeof p.x === 'number' && typeof p.y === 'number') {
        sendCommand('robot-input-action', { type: 'click', button: 'left', x: p.x, y: p.y });
        summary = `CLICK (${p.x.toFixed(3)}, ${p.y.toFixed(3)})`;
      } else if (p.action === 'double_click' && typeof p.x === 'number' && typeof p.y === 'number') {
        sendCommand('robot-input-action', { type: 'double_click', x: p.x, y: p.y });
        summary = `DOUBLE_CLICK (${p.x.toFixed(3)}, ${p.y.toFixed(3)})`;
      } else if (p.action === 'right_click' && typeof p.x === 'number' && typeof p.y === 'number') {
        sendCommand('robot-input-action', { type: 'right_click', x: p.x, y: p.y });
        summary = `RIGHT_CLICK (${p.x.toFixed(3)}, ${p.y.toFixed(3)})`;
      } else if (
        p.action === 'drag' &&
        typeof p.fromX === 'number' &&
        typeof p.fromY === 'number' &&
        typeof p.x === 'number' &&
        typeof p.y === 'number'
      ) {
        sendCommand('robot-input-action', {
          type: 'drag',
          fromX: p.fromX,
          fromY: p.fromY,
          x: p.x,
          y: p.y,
          steps: 14,
        });
        summary = `DRAG (${p.fromX.toFixed(2)},${p.fromY.toFixed(2)}) -> (${p.x.toFixed(2)},${p.y.toFixed(2)})`;
      } else if (p.action === 'paste_text' && p.text) {
        sendCommand('robot-input-action', {
          type: 'paste_text',
          text: p.text,
          x: p.x,
          y: p.y,
          replaceExisting: Boolean(p.replaceExisting),
          pressEnter: Boolean(p.pressEnter),
        });
        summary = `PASTE_TEXT ${p.replaceExisting ? '[CLEAR] ' : ''}"${p.text.slice(0, 32)}"${p.pressEnter ? ' + Enter' : ''}`;
      } else if (p.action === 'type' && p.text) {
        sendCommand('robot-input-action', {
          type: 'type',
          text: p.text,
          x: p.x,
          y: p.y,
          replaceExisting: Boolean(p.replaceExisting),
          pressEnter: Boolean(p.pressEnter),
        });
        summary = `TYPE ${p.replaceExisting ? '[CLEAR] ' : ''}"${p.text.slice(0, 32)}"${p.pressEnter ? ' + Enter' : ''}`;
      } else if (p.action === 'hotkey' && (p.key || (p.modifiers && p.modifiers.length > 0))) {
        sendCommand('robot-input-action', {
          type: 'hotkey',
          modifiers: p.modifiers,
          key: p.key,
        });
        summary = `HOTKEY ${[...(p.modifiers || []), p.key || ''].filter(Boolean).join('+')}`;
      } else if (p.action === 'key' && p.key) {
        sendCommand('robot-input-action', {
          type: 'key',
          key: p.key,
          modifiers: p.modifiers,
        });
        summary = `KEY ${[...(p.modifiers || []), p.key].join('+')}`;
      } else if (p.action === 'scroll') {
        sendCommand('robot-input-action', {
          type: 'scroll',
          x: p.x,
          y: p.y,
          deltaX: p.scrollDeltaX || 0,
          deltaY: p.scrollDeltaY || 3,
        });
        summary = `SCROLL (dy=${p.scrollDeltaY || 3})`;
      } else if (p.action === 'wait_for_ui') {
        sendCommand('robot-input-action', {
          type: 'wait_for_ui',
          targetName: p.targetName || p.windowTitle,
          windowTitle: p.windowTitle || p.targetName,
          timeoutMs: p.waitMs || 5000,
        });
        summary = `WAIT_FOR_UI "${p.targetName || p.windowTitle}" (max ${p.waitMs || 5000}ms)`;
      } else if (p.action === 'wait') {
        sendCommand('robot-input-action', {
          type: 'wait',
          durationMs: p.waitMs || 1000,
        });
        summary = `WAIT ${p.waitMs || 1000}ms`;
      } else if (p.action === 'run_playbook' && p.playbookId) {
        if (apiClient && selectedDeviceId) {
          setIsRunningPlaybook(true);
          try {
            const res = await apiClient.runPlaybook(selectedDeviceId, p.playbookId);
            summary = `PLAYBOOK ${p.playbookId} queued on device (${res.queued.length} cmds)`;
            addToast(`Queued ${res.playbook} on selected endpoint`, 'success');
          } catch (err) {
            summary = `PLAYBOOK ${p.playbookId} failed: ${(err as Error).message}`;
            addToast(`Failed to queue playbook: ${(err as Error).message}`, 'error');
          } finally {
            setIsRunningPlaybook(false);
          }
        } else {
          summary = `PLAYBOOK ${p.playbookId} recommended (no enrolled device selected)`;
          addToast(`Select an enrolled device to run ${p.playbookId}`, 'info');
        }
      } else if (p.action === 'done') {
        summary = `DONE - ${p.reasoning}`;
        addToast('AI Co-Pilot reports goal complete', 'success');
      } else {
        summary = `ESCALATE - ${p.reasoning}`;
        addToast('AI Co-Pilot recommends manual technician control', 'info');
      }

      setPendingProposal(null);
      if (decision === 'auto_approved') {
        setAutoStepsRun((n) => n + 1);
      }

      // Wait briefly for remote UI to update, then compute global + localized ROI diff and run UIA post-action verifier
      const isTerminal = p.action === 'done' || p.action === 'escalate' || p.action === 'run_playbook';
      let screenDiffPct: number | undefined = undefined;
      let localDiffPct: number | undefined = undefined;
      let verificationStatus: CopilotStepLog['verificationStatus'] = undefined;
      let verificationSummary: string | undefined = undefined;
      if (!isTerminal) {
        setIsVerifyingAction(true);
        await new Promise((r) =>
          setTimeout(r, p.action === 'wait' ? Math.min(2500, p.waitMs || 1000) : p.action === 'batch' ? 1400 : 1050)
        );
        const afterLuma = captureLuminanceFingerprint(videoRef.current);
        screenDiffPct = computeFrameDiffPct(beforeLuma, afterLuma);
        if (beforeRoi && typeof p.x === 'number' && typeof p.y === 'number') {
          const afterRoi = captureRoiLuminanceFingerprint(videoRef.current, p.x, p.y);
          localDiffPct = computeFrameDiffPct(beforeRoi, afterRoi);
        }
        const afterProbe = await probeRemoteUiTree();
        if (apiClient) {
          try {
            const ver = await apiClient.verifyComputerUseOutcome({
              goal: copilotGoal.trim(),
              executedAction: p.action,
              targetLabel: p.targetLabel,
              expectedOutcome: p.expectedOutcome,
              typedText: p.text,
              beforeWindowTitle: beforeWinTitle,
              afterWindowTitle: afterProbe.windowTitle,
              beforeUiTree: beforeUiSnapshot,
              afterUiTree: afterProbe.elements,
              screenDiffPct,
              localDiffPct,
            });
            verificationStatus = ver.status;
            verificationSummary = ver.summary;
            if (ver.status === 'no_effect' && !['click', 'double_click'].includes(p.action)) {
              setFailedTargets((prev) => [
                ...prev.slice(-12),
                { x: p.x, y: p.y, targetName: p.snappedElement || p.targetName },
              ]);
            }
          } catch {
            // Non-blocking verification fallback
          }
        }
        setIsVerifyingAction(false);
      }

      setLastScreenDiffPct(screenDiffPct);
      setLastLocalDiffPct(localDiffPct);
      const entry: CopilotStepLog = {
        action: p.action,
        targetLabel: p.targetLabel,
        x: p.x,
        y: p.y,
        text: p.text,
        key: p.key,
        modifiers: p.modifiers,
        screenDiffPct,
        localDiffPct,
        verificationStatus,
        verificationSummary,
        decision,
        reasoning: p.reasoning,
        summary: `${summary}${
          typeof screenDiffPct === 'number'
            ? ` [Delta ${screenDiffPct}%${typeof localDiffPct === 'number' ? ` / ROI ${localDiffPct}%` : ''}]`
            : ''
        }`,
      };
      const nextLog = [...copilotLog, entry];
      setCopilotLog(nextLog);

      if (apiClient && p.stepId) {
        apiClient
          .recordComputerUseDecision({
            stepId: p.stepId,
            decision,
            screenDiffPct,
            x: p.x,
            y: p.y,
          })
          .catch(() => {});
      }

      if (!isTerminal) {
        const toastMsg = verificationSummary
          ? `${verificationStatus?.toUpperCase()}: ${verificationSummary}`
          : typeof screenDiffPct === 'number'
          ? `Executed ${p.action} (Delta ${screenDiffPct}%)`
          : `Executed ${p.action} on remote machine`;
        addToast(
          toastMsg,
          verificationStatus === 'uac_or_error'
            ? 'error'
            : verificationStatus === 'no_effect'
            ? 'info'
            : 'success'
        );
      }

      // If in Guided Auto-Run mode and not terminal (and not blocked by UAC/Error dialog), plan the next step
      if (
        copilotMode === 'guided_auto' &&
        !isTerminal &&
        verificationStatus !== 'uac_or_error' &&
        autoStepsRun < 7
      ) {
        void handlePlanCopilotStep(nextLog, screenDiffPct, true, localDiffPct);
      }
    },
    [
      pendingProposal,
      cancelAutoCountdown,
      sendCommand,
      apiClient,
      selectedDeviceId,
      copilotGoal,
      copilotLog,
      copilotMode,
      autoStepsRun,
      liveUiTree,
      liveWindowTitle,
      probeRemoteUiTree,
      handlePlanCopilotStep,
      addToast,
    ]
  );

  // Countdown tick for Guided Auto-Run low-risk steps
  useEffect(() => {
    if (autoCountdownSec === null) return;
    if (autoCountdownSec <= 0) {
      setAutoCountdownSec(null);
      void handleApproveProposal('auto_approved');
      return;
    }
    autoTimerRef.current = window.setInterval(() => {
      setAutoCountdownSec((s) => (s === null ? null : s - 1));
    }, 900);
    return () => {
      if (autoTimerRef.current) {
        window.clearInterval(autoTimerRef.current);
        autoTimerRef.current = null;
      }
    };
  }, [autoCountdownSec, handleApproveProposal]);

  const handleRejectProposal = () => {
    cancelAutoCountdown();
    if (!pendingProposal) return;
    const p = pendingProposal;
    if (apiClient && p.stepId) {
      apiClient
        .recordComputerUseDecision({ stepId: p.stepId, decision: 'rejected' })
        .catch(() => {});
    }
    setCopilotLog((prev) => [
      ...prev,
      {
        action: p.action,
        targetLabel: p.targetLabel,
        x: p.x,
        y: p.y,
        decision: 'rejected',
        reasoning: p.reasoning,
        summary: `REJECTED ${p.action.toUpperCase()} (${p.targetLabel || 'step'})`,
      },
    ]);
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
    const showSpatialReticle =
      pendingProposal &&
      ['click', 'double_click', 'right_click', 'type', 'scroll'].includes(pendingProposal.action) &&
      typeof pendingProposal.x === 'number' &&
      typeof pendingProposal.y === 'number';

    const showDragVector =
      pendingProposal &&
      pendingProposal.action === 'drag' &&
      typeof pendingProposal.fromX === 'number' &&
      typeof pendingProposal.fromY === 'number' &&
      typeof pendingProposal.x === 'number' &&
      typeof pendingProposal.y === 'number';

    const overlayStyle: React.CSSProperties = videoRect
      ? {
          left: `${videoRect.left}px`,
          top: `${videoRect.top}px`,
          width: `${videoRect.width}px`,
          height: `${videoRect.height}px`,
        }
      : { inset: 0 };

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
                {rttMs} ms{losslessIdleActive ? ' · Crisp Text' : ''}
              </span>
            )}
            {isVerifyingAction && (
              <span className="px-2 py-0.5 rounded bg-blue-600/15 text-blue-600 dark:text-blue-400 font-mono text-[10px]">
                VERIFYING UI CHANGE...
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {remoteDisplays.length > 1 && (
              <select
                value={activeDisplayId}
                onChange={(e) => handleSwitchDisplay(e.target.value)}
                className="px-2 py-1.5 bg-white dark:bg-[#131316] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-xs text-[#3F3F46] dark:text-[#D4D4D8] outline-none"
                title="Switch Remote Monitor"
              >
                {remoteDisplays.map((d, i) => (
                  <option key={d.id} value={d.id}>
                    Monitor {i + 1}: {d.name}
                  </option>
                ))}
              </select>
            )}
            <select
              value={qualityPreset}
              onChange={(e) => handleQualityChange(e.target.value as 'low' | 'balanced' | 'hd')}
              className="px-2 py-1.5 bg-white dark:bg-[#131316] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-xs text-[#3F3F46] dark:text-[#D4D4D8] outline-none"
              title="Stream quality"
            >
              <option value="low">480p / 15fps</option>
              <option value="balanced">720p / 30fps</option>
              <option value="hd">1080p / 60fps</option>
            </select>
            <select
              value={codecPref}
              onChange={(e) => handleCodecChange(e.target.value as VideoCodecPreference)}
              className="px-2 py-1.5 bg-white dark:bg-[#131316] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-xs font-mono text-[#3F3F46] dark:text-[#D4D4D8] outline-none"
              title="Video codec preference"
            >
              <option value="auto">Codec: Auto</option>
              <option value="h264">H.264 HW</option>
              <option value="vp9">VP9</option>
              <option value="av1">AV1</option>
            </select>
            <button
              type="button"
              onClick={handleTogglePrivacyCurtain}
              className={`px-2.5 py-1.5 rounded-md text-xs font-medium border ${
                privacyCurtainOn
                  ? 'bg-[#111113] text-amber-400 border-amber-500'
                  : 'bg-white dark:bg-[#131316] text-[#111113] dark:text-[#F4F4F5] border-[#E6E5E0] dark:border-[#26262B]'
              }`}
              title="Blank remote physical monitor during maintenance"
            >
              {privacyCurtainOn ? 'Curtain ON' : 'Privacy Curtain'}
            </button>
            <button
              type="button"
              onClick={() => void handleToggleVoiceCall()}
              className={`px-2.5 py-1.5 rounded-md text-xs font-medium border ${
                voiceCallActive
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-white dark:bg-[#131316] text-[#111113] dark:text-[#F4F4F5] border-[#E6E5E0] dark:border-[#26262B]'
              }`}
            >
              {voiceCallActive ? 'Mute Voice' : 'Voice'}
            </button>
            <button
              type="button"
              onClick={() => {
                setIsChatDrawerOpen((v) => !v);
                setUnreadChatCount(0);
              }}
              className={`px-2.5 py-1.5 rounded-md text-xs font-medium border ${
                isChatDrawerOpen
                  ? 'bg-[#111113] text-white border-[#111113] dark:bg-white dark:text-[#09090B]'
                  : 'bg-white dark:bg-[#131316] text-[#111113] dark:text-[#F4F4F5] border-[#E6E5E0] dark:border-[#26262B]'
              }`}
            >
              Chat{unreadChatCount > 0 ? ` (${unreadChatCount})` : ''}
            </button>
            <button
              type="button"
              onClick={() => setIsFilesDrawerOpen((v) => !v)}
              className={`px-2.5 py-1.5 rounded-md text-xs font-medium border ${
                isFilesDrawerOpen
                  ? 'bg-[#111113] text-white border-[#111113] dark:bg-white dark:text-[#09090B]'
                  : 'bg-white dark:bg-[#131316] text-[#111113] dark:text-[#F4F4F5] border-[#E6E5E0] dark:border-[#26262B]'
              }`}
            >
              Files ({fileTransfers.length})
            </button>
            <button
              type="button"
              onClick={() => void handleSendClipboard()}
              className="px-2.5 py-1.5 bg-white dark:bg-[#131316] text-[#111113] dark:text-[#F4F4F5] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-xs font-medium hover:bg-[#FAF9F7] dark:hover:bg-[#1D1D21]"
            >
              Clipboard
            </button>
            <input ref={fileInputRef} type="file" onChange={handleSendFile} className="hidden" />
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
                {isCopilotOpen ? 'Hide AI Co-Pilot' : 'AI Computer Use'}
              </button>
            )}
            <button
              onClick={() => {
                cancelAutoCountdown();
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
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragOverFiles(true);
            }}
            onDragLeave={() => setIsDragOverFiles(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragOverFiles(false);
              const f = e.dataTransfer.files?.[0];
              if (f) void dispatchChunkedFile(f);
            }}
            className="flex-1 bg-[#09090B] rounded-lg border border-[#26262B] overflow-hidden relative focus:outline-none"
          >
            {isDragOverFiles && (
              <div className="absolute inset-0 z-40 bg-blue-600/20 border-2 border-dashed border-blue-400 flex items-center justify-center pointer-events-none">
                <div className="px-4 py-2 rounded-md bg-[#111113] text-white text-xs font-mono">
                  Drop file to transfer to remote machine (up to 2 GB chunked P2P)
                </div>
              </div>
            )}
            <video ref={videoRef} autoPlay className="w-full h-full object-contain" />

            {/* Pixel-aligned Video Content Overlay Layer */}
            <div className="pointer-events-none absolute z-20" style={overlayStyle}>
              {/* Optional 2.5x zoom focus box */}
              {pendingProposal?.zoomBox && (
                <div
                  className="absolute border border-dashed border-amber-400/80 bg-amber-400/5"
                  style={{
                    left: `${pendingProposal.zoomBox.x * 100}%`,
                    top: `${pendingProposal.zoomBox.y * 100}%`,
                    width: `${pendingProposal.zoomBox.width * 100}%`,
                    height: `${pendingProposal.zoomBox.height * 100}%`,
                  }}
                />
              )}

              {/* Draggable AI Target Reticle */}
              {showSpatialReticle && pendingProposal && (
                <div
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    setIsDraggingReticle(true);
                  }}
                  title="Drag reticle to fine-tune click target before executing"
                  className="pointer-events-auto cursor-move absolute -translate-x-1/2 -translate-y-1/2"
                  style={{
                    left: `${(pendingProposal.x || 0) * 100}%`,
                    top: `${(pendingProposal.y || 0) * 100}%`,
                  }}
                >
                  <div
                    className={`w-10 h-10 rounded-full border-2 flex items-center justify-center ${
                      pendingProposal.riskLevel === 'high'
                        ? 'border-red-500 bg-red-500/20'
                        : pendingProposal.action === 'right_click'
                        ? 'border-amber-400 bg-amber-400/20'
                        : 'border-[#2563EB] bg-[#2563EB]/20'
                    }`}
                  >
                    {pendingProposal.action === 'double_click' && (
                      <div className="w-6 h-6 rounded-full border border-[#2563EB] flex items-center justify-center">
                        <div className="w-2 h-2 rounded-full bg-[#2563EB]" />
                      </div>
                    )}
                    {pendingProposal.action !== 'double_click' && (
                      <div
                        className={`w-2 h-2 rounded-full ${
                          pendingProposal.riskLevel === 'high' ? 'bg-red-500' : 'bg-[#2563EB]'
                        }`}
                      />
                    )}
                  </div>
                  <div className="mt-1 px-1.5 py-0.5 rounded bg-[#111113]/95 border border-white/15 text-white font-mono text-[10px] whitespace-nowrap">
                    {pendingProposal.action.toUpperCase()} ({(pendingProposal.x || 0).toFixed(3)},{' '}
                    {(pendingProposal.y || 0).toFixed(3)}) · {Math.round(pendingProposal.confidence * 100)}%
                  </div>
                </div>
              )}

              {/* Drag Vector Arrow Overlay */}
              {showDragVector && pendingProposal && (
                <svg className="w-full h-full overflow-visible">
                  <defs>
                    <marker
                      id="cu-arrow"
                      viewBox="0 0 10 10"
                      refX="8"
                      refY="5"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 0 L 10 5 L 0 10 z" fill="#2563EB" />
                    </marker>
                  </defs>
                  <line
                    x1={`${(pendingProposal.fromX || 0) * 100}%`}
                    y1={`${(pendingProposal.fromY || 0) * 100}%`}
                    x2={`${(pendingProposal.x || 0) * 100}%`}
                    y2={`${(pendingProposal.y || 0) * 100}%`}
                    stroke="#2563EB"
                    strokeWidth="2.5"
                    strokeDasharray="6 4"
                    markerEnd="url(#cu-arrow)"
                  />
                </svg>
              )}

              {/* Interactive UIA & OCR X-Ray Bounding Box Overlay (Computer-Use 5.0) */}
              {showUiXray && (liveUiTree.length > 0 || liveOcrBlocks.length > 0) && (
                <div className="absolute inset-0 pointer-events-none">
                  {liveUiTree.slice(0, 45).map((el, idx) => {
                    const disabled = el.isEnabled === false;
                    return (
                      <button
                        key={`uia-${el.id || idx}-${el.name}`}
                        type="button"
                        disabled={disabled}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          if (preferNativeInvoke && copilotPlatform === 'win32') {
                            sendCommand('robot-input-action', {
                              type: 'ui_invoke',
                              targetName: el.name,
                              controlType: el.controlType,
                            });
                            addToast(`Direct UIA Invoked [#${el.id || idx + 1}] ${el.name}`, 'success');
                            return;
                          }
                          const cx = Number(Math.max(0, Math.min(1, el.x + el.width / 2)).toFixed(4));
                          const cy = Number(Math.max(0, Math.min(1, el.y + el.height / 2)).toFixed(4));
                          sendCommand('click-preview', { x: cx, y: cy, label: el.name });
                          setTimeout(() => {
                            sendCommand('robot-input-action', { type: 'click', button: 'left', x: cx, y: cy });
                          }, 300);
                          addToast(`UIA X-Ray clicked [#${el.id || idx + 1}] ${el.name}`, 'success');
                        }}
                        style={{
                          left: `${el.x * 100}%`,
                          top: `${el.y * 100}%`,
                          width: `${el.width * 100}%`,
                          height: `${el.height * 100}%`,
                        }}
                        title={`[#${el.id || idx + 1}] ${el.controlType}: ${el.name}${disabled ? ' (Disabled)' : ' — Click to target'}`}
                        className={`pointer-events-auto absolute border text-left transition-colors ${
                          disabled
                            ? 'border-zinc-400/50 bg-zinc-500/10 cursor-not-allowed'
                            : 'border-emerald-500/80 bg-emerald-500/10 hover:bg-emerald-500/25 cursor-pointer'
                        }`}
                      >
                        <span
                          className={`absolute -top-3.5 left-0 px-1 text-[9px] font-mono leading-tight rounded-sm ${
                            disabled ? 'bg-zinc-600 text-zinc-200' : 'bg-emerald-600 text-white'
                          }`}
                        >
                          {el.id || idx + 1}
                        </span>
                      </button>
                    );
                  })}
                  {liveUiTree.length === 0 &&
                    liveOcrBlocks.slice(0, 45).map((blk, idx) => (
                      <button
                        key={`ocr-${idx}-${blk.text}`}
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          const cx = Number(Math.max(0, Math.min(1, blk.x + blk.width / 2)).toFixed(4));
                          const cy = Number(Math.max(0, Math.min(1, blk.y + blk.height / 2)).toFixed(4));
                          sendCommand('click-preview', { x: cx, y: cy, label: blk.text });
                          setTimeout(() => {
                            sendCommand('robot-input-action', { type: 'click', button: 'left', x: cx, y: cy });
                          }, 300);
                          addToast(`OCR X-Ray clicked "${blk.text}"`, 'success');
                        }}
                        style={{
                          left: `${blk.x * 100}%`,
                          top: `${blk.y * 100}%`,
                          width: `${blk.width * 100}%`,
                          height: `${blk.height * 100}%`,
                        }}
                        title={`OCR: ${blk.text} — Click to target`}
                        className="pointer-events-auto absolute border border-amber-500/80 bg-amber-500/10 hover:bg-amber-500/25 cursor-pointer text-left"
                      >
                        <span className="absolute -top-3.5 left-0 px-1 text-[9px] font-mono leading-tight rounded-sm bg-amber-600 text-white">
                          O{idx + 1}
                        </span>
                      </button>
                    ))}
                </div>
              )}

              {/* Hotkey / Key HUD Preview */}
              {pendingProposal && (pendingProposal.action === 'hotkey' || pendingProposal.action === 'key') && (
                <div className="absolute bottom-4 left-1/2 -translate-x-1/2 px-3 py-1.5 rounded-md bg-[#111113]/95 border border-[#2563EB] text-white font-mono text-xs">
                  {pendingProposal.action.toUpperCase()}:{' '}
                  {[...(pendingProposal.modifiers || []), pendingProposal.key || '']
                    .filter(Boolean)
                    .map((k) => k.toUpperCase())
                    .join(' + ')}
                </div>
              )}
            </div>

            {isRecording && (
              <div className="absolute top-3 right-3 flex items-center gap-2 px-2.5 py-1 bg-[#111113]/90 rounded border border-[#26262B] z-30">
                <span className="w-1.5 h-1.5 bg-red-500 rounded-full" />
                <span className="text-[10px] font-mono text-white uppercase">
                  REC ({recordedActions.length})
                </span>
              </div>
            )}
          </div>

          {isCopilotOpen && (
            <Card className="w-96 shrink-0 p-4 flex flex-col gap-3 overflow-y-auto">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                    Computer-Use 13.0 Co-Pilot
                  </div>
                  <p className="text-[11px] text-[#52525B] dark:text-[#A1A1AA] mt-0.5">
                    Preflight UIPI/lock guard, EN/FR/ES/DE/PT UIA, table row matcher, stuck-playbook bridge, 31 Rust actions & 48-scenario verifier.
                  </p>
                </div>
                <select
                  value={copilotPlatform}
                  onChange={(e) => setCopilotPlatform(e.target.value as any)}
                  className="px-1.5 py-1 text-[10px] font-mono rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[#111113] dark:text-[#F4F4F5] outline-none"
                  title="Remote OS"
                >
                  <option value="win32">Windows</option>
                  <option value="darwin">macOS</option>
                  <option value="linux">Linux</option>
                </select>
              </div>

              {/* Live UIA + OCR X-Ray Controls, Native UIA Mode & Active Window Switcher */}
              <div className="space-y-1.5 px-2.5 py-2 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[10px] font-mono">
                <div className="flex items-center justify-between gap-2">
                  <div className="truncate text-[#52525B] dark:text-[#A1A1AA]" title={liveWindowTitle || 'Active remote window'}>
                    {liveWindowTitle ? `Win: ${liveWindowTitle}` : 'OS Grounding'} ({liveUiTree.length} UIA / {liveOcrBlocks.length} OCR)
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    onClick={async () => {
                      const res = await probeRemoteUiTree();
                      addToast(
                        res.elements.length > 0
                          ? `Detected ${res.elements.length} UIA controls & ${res.openWindows.length} windows`
                          : 'No OS UIA elements returned (desktop agent required)',
                        'info'
                      );
                    }}
                    className="px-1.5 py-0.5 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-[#111113] dark:text-[#F4F4F5]"
                  >
                    Scan UIA
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const blocks = await probeRemoteScreenOcr();
                      addToast(
                        blocks.length > 0
                          ? `Detected ${blocks.length} native OCR text regions`
                          : 'No OCR regions detected (desktop agent required)',
                        'info'
                      );
                    }}
                    className="px-1.5 py-0.5 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-[#111113] dark:text-[#F4F4F5]"
                  >
                    Scan OCR
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const next = !showUiXray;
                      setShowUiXray(next);
                      if (next && liveUiTree.length === 0) await probeRemoteUiTree();
                    }}
                    className={`px-1.5 py-0.5 rounded border ${
                      showUiXray
                        ? 'border-emerald-500 bg-emerald-600 text-white'
                        : 'border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-[#111113] dark:text-[#F4F4F5]'
                    }`}
                  >
                    X-Ray {showUiXray ? 'ON' : 'OFF'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreferNativeInvoke((v) => !v)}
                    title="Invoke Windows UIA InvokePattern/ValuePattern directly (immune to DPI scaling and overlapping toasts)"
                    className={`px-1.5 py-0.5 rounded border ${
                      preferNativeInvoke
                        ? 'border-blue-500 bg-blue-600 text-white'
                        : 'border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-[#111113] dark:text-[#F4F4F5]'
                    }`}
                  >
                    Native UIA {preferNativeInvoke ? 'ON' : 'OFF'}
                  </button>
                  <button
                    type="button"
                    disabled={isRunningCuBenchmark || !apiClient}
                    onClick={async () => {
                      if (!apiClient) return;
                      setIsRunningCuBenchmark(true);
                      try {
                        const report = await apiClient.runComputerUseBenchmark();
                        setCuBenchmark(report);
                        addToast(
                          `Computer-Use 13.0 Benchmark: ${report.passedScenarios}/${report.totalScenarios} (${report.scorePercent}%)`,
                          report.scorePercent === 100 ? 'success' : 'info'
                        );
                      } catch (err) {
                        addToast((err as Error).message, 'error');
                      } finally {
                        setIsRunningCuBenchmark(false);
                      }
                    }}
                    className="px-1.5 py-0.5 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-[#111113] dark:text-[#F4F4F5] disabled:opacity-40"
                  >
                    {isRunningCuBenchmark ? 'Testing...' : 'Verify CU 13.0'}
                  </button>
                </div>

                {liveOpenWindows.length > 0 && (
                  <div className="pt-1 border-t border-[#E6E5E0] dark:border-[#26262B] flex flex-wrap gap-1">
                    {liveOpenWindows.slice(0, 6).map((w, idx) => (
                      <button
                        key={`${w.processName}-${idx}`}
                        type="button"
                        onClick={() => {
                          sendCommand('robot-input-action', { type: 'focus_window', windowTitle: w.title });
                          addToast(`Focused remote window: ${w.title}`, 'info');
                        }}
                        className={`px-1.5 py-0.5 rounded text-[9px] truncate max-w-[140px] border ${
                          w.isForeground
                            ? 'border-[#111113] dark:border-white bg-[#111113] dark:bg-white text-white dark:text-[#09090B]'
                            : 'border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-[#52525B] dark:text-[#A1A1AA]'
                        }`}
                        title={`Bring "${w.title}" (${w.processName}) to foreground`}
                      >
                        {w.title}
                      </button>
                    ))}
                  </div>
                )}

                {cuBenchmark && (
                  <div className="pt-1 border-t border-[#E6E5E0] dark:border-[#26262B] space-y-1">
                    <div className="flex items-center justify-between text-[10px]">
                      <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                        CU 13.0 Score: {cuBenchmark.passedScenarios}/{cuBenchmark.totalScenarios} ({cuBenchmark.scorePercent}%)
                      </span>
                      <button
                        type="button"
                        onClick={() => setCuBenchmark(null)}
                        className="text-[#71717A] underline"
                      >
                        Hide
                      </button>
                    </div>
                    <div className="max-h-24 overflow-y-auto space-y-0.5 text-[9px]">
                      {cuBenchmark.results.map((r) => (
                        <div key={r.id} className="truncate text-[#52525B] dark:text-[#A1A1AA]">
                          [{r.passed ? 'PASS' : 'FAIL'}] {r.id}: {r.capability}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Execution Safety Mode Toggle */}
              <div className="grid grid-cols-2 gap-1 p-1 rounded-md bg-[#F4F3EF] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B]">
                <button
                  type="button"
                  onClick={() => {
                    cancelAutoCountdown();
                    setCopilotMode('step');
                  }}
                  className={`py-1 px-2 rounded text-[11px] font-medium transition-colors ${
                    copilotMode === 'step'
                      ? 'bg-white dark:bg-[#111113] text-[#111113] dark:text-white shadow-sm'
                      : 'text-[#71717A]'
                  }`}
                >
                  Step-by-Step
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAutoStepsRun(0);
                    setCopilotMode('guided_auto');
                  }}
                  className={`py-1 px-2 rounded text-[11px] font-medium transition-colors ${
                    copilotMode === 'guided_auto'
                      ? 'bg-white dark:bg-[#111113] text-[#111113] dark:text-white shadow-sm'
                      : 'text-[#71717A]'
                  }`}
                >
                  Guided Auto-Run
                </button>
              </div>
              {copilotMode === 'guided_auto' && (
                <div className="text-[10px] text-[#52525B] dark:text-[#A1A1AA] bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded px-2.5 py-1.5">
                  Auto-executes LOW-risk navigation only (2s countdown, press ESC to abort). Always pauses on MEDIUM/HIGH risk.
                </div>
              )}

              {/* Goal Input + Quick IT Presets */}
              <div className="space-y-2">
                <textarea
                  rows={2}
                  value={copilotGoal}
                  onChange={(e) => setCopilotGoal(e.target.value)}
                  placeholder="Describe the fix goal (e.g. Disable Outlook Work Offline or Reconnect WireGuard VPN)..."
                  className="w-full px-2.5 py-2 text-xs rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[#111113] dark:text-[#F4F4F5] outline-none resize-none"
                />
                <div className="flex flex-wrap gap-1">
                  {QUICK_IT_GOALS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setCopilotGoal(preset)}
                      className="px-2 py-0.5 text-[10px] rounded border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-[#52525B] dark:text-[#A1A1AA] hover:border-[#111113] dark:hover:border-white truncate max-w-full"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    disabled={!copilotGoal.trim() || isPlanningStep || isVerifyingAction}
                    onClick={() => {
                      setAutoStepsRun(0);
                      void handlePlanCopilotStep(undefined, undefined, copilotMode === 'guided_auto');
                    }}
                    className="flex-1 py-1.5 px-2.5 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium hover:opacity-90 disabled:opacity-40"
                  >
                    {isPlanningStep
                      ? 'Analyzing frame...'
                      : isVerifyingAction
                      ? 'Verifying UI diff...'
                      : copilotMode === 'guided_auto'
                      ? 'Start Guided Auto-Run'
                      : 'Capture & Plan Next Step'}
                  </button>
                  <button
                    type="button"
                    disabled={!copilotGoal.trim() || isDecomposing}
                    onClick={async () => {
                      if (!apiClient || !copilotGoal.trim()) return;
                      setIsDecomposing(true);
                      try {
                        const res = await apiClient.decomposeComputerUseGoal(copilotGoal.trim(), copilotPlatform);
                        setSubTasks(res.subTasks);
                      } catch (err) {
                        addToast((err as Error).message, 'error');
                      } finally {
                        setIsDecomposing(false);
                      }
                    }}
                    className="px-2.5 py-1.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] text-xs text-[#111113] dark:text-[#F4F4F5] hover:bg-[#FAF9F7] dark:hover:bg-[#1D1D21] disabled:opacity-40"
                    title="Break complex goal into checkpointed sub-tasks"
                  >
                    {isDecomposing ? '...' : 'Plan'}
                  </button>
                  {copilotLog.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        cancelAutoCountdown();
                        setCopilotLog([]);
                        setPendingProposal(null);
                        setLastScreenDiffPct(undefined);
                        setAutoStepsRun(0);
                        setSubTasks([]);
                      }}
                      className="px-2 py-1.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] text-xs text-[#71717A] hover:text-[#111113] dark:hover:text-white"
                      title="Reset trajectory"
                    >
                      Clear
                    </button>
                  )}
                </div>

                {/* Item #13: Sub-Task Goal Checklist */}
                {subTasks.length > 0 && (
                  <div className="p-2.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] space-y-1.5">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                      Sub-Task Plan ({subTasks.filter((s) => s.status === 'completed').length}/{subTasks.length})
                    </div>
                    {subTasks.map((st) => (
                      <label key={st.id} className="flex items-start gap-2 text-[11px] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={st.status === 'completed'}
                          onChange={() =>
                            setSubTasks((prev) =>
                              prev.map((item) =>
                                item.id === st.id
                                  ? { ...item, status: item.status === 'completed' ? 'pending' : 'completed' }
                                  : item
                              )
                            )
                          }
                          className="mt-0.5 accent-[#111113]"
                        />
                        <div className="min-w-0">
                          <div className={st.status === 'completed' ? 'line-through text-[#71717A]' : 'text-[#111113] dark:text-[#F4F4F5] font-medium'}>
                            {st.title}
                          </div>
                          <div className="text-[10px] text-[#71717A]">{st.checkpoint}</div>
                        </div>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              {/* Active Proposal Inspector */}
              {pendingProposal && (
                <div className="p-3 rounded-md border border-[#2563EB]/40 bg-[#FAF9F7] dark:bg-[#18181B] space-y-2.5">
                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                    <span className="uppercase text-[#2563EB] font-semibold">
                      {pendingProposal.action}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[10px] uppercase ${
                          RISK_BADGE[pendingProposal.riskLevel]
                        }`}
                      >
                        {pendingProposal.riskLevel} risk
                      </span>
                      <span className="text-[#71717A]">
                        {Math.round(pendingProposal.confidence * 100)}%
                      </span>
                    </div>
                  </div>

                  {pendingProposal.targetLabel && (
                    <div className="text-xs font-semibold text-[#111113] dark:text-[#F4F4F5]">
                      Target: {pendingProposal.targetLabel}
                    </div>
                  )}

                  {pendingProposal.stuckWarning && (
                    <div className="p-2 rounded border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 text-[11px] text-amber-900 dark:text-amber-300">
                      Loop Guard: {pendingProposal.stuckWarning}
                    </div>
                  )}

                  <p className="text-xs text-[#3F3F46] dark:text-[#D4D4D8] leading-relaxed">
                    {pendingProposal.reasoning}
                  </p>

                  {pendingProposal.expectedOutcome && (
                    <div className="text-[11px] text-[#71717A]">
                      Expected: {pendingProposal.expectedOutcome}
                    </div>
                  )}

                  <div className="text-[10px] font-mono text-[#71717A]">
                    Safety: {pendingProposal.safetyReason}
                  </div>

                  {pendingProposal.text && (
                    <code className="block px-2 py-1 rounded bg-[#0E0E11] text-[#E4E4E7] font-mono text-[11px] break-all">
                      {pendingProposal.replaceExisting ? '[CLEAR] ' : ''}
                      {pendingProposal.text}
                      {pendingProposal.pressEnter ? ' [ENTER]' : ''}
                    </code>
                  )}

                  {pendingProposal.action === 'batch' && Array.isArray(pendingProposal.chainedActions) && (
                    <div className="p-2 rounded bg-[#0E0E11] text-[#E4E4E7] font-mono text-[10px] space-y-0.5">
                      <div className="text-[#A1A1AA] uppercase">
                        Atomic Batch ({pendingProposal.chainedActions.length} steps)
                      </div>
                      {pendingProposal.chainedActions.map((sub, idx) => (
                        <div key={idx}>
                          {idx + 1}. {sub.type.toUpperCase()}
                          {sub.keys ? ` [${sub.keys.join('+')}]` : ''}
                          {sub.text ? ` "${sub.text}"${sub.pressEnter ? ' + Enter' : ''}` : ''}
                          {sub.durationMs ? ` ${sub.durationMs}ms` : ''}
                        </div>
                      ))}
                    </div>
                  )}

                  {(pendingProposal.action === 'hotkey' || pendingProposal.action === 'key') && (
                    <code className="block px-2 py-1 rounded bg-[#0E0E11] text-[#E4E4E7] font-mono text-[11px]">
                      {[...(pendingProposal.modifiers || []), pendingProposal.key || '']
                        .filter(Boolean)
                        .join(' + ')}
                    </code>
                  )}

                  {pendingProposal.action === 'run_playbook' && orgDevices.length > 0 && (
                    <div className="space-y-1">
                      <label className="text-[10px] font-mono uppercase text-[#71717A]">
                        Target Endpoint for {pendingProposal.playbookId}
                      </label>
                      <select
                        value={selectedDeviceId}
                        onChange={(e) => setSelectedDeviceId(e.target.value)}
                        className="w-full px-2 py-1.5 text-xs rounded border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-[#111113] dark:text-[#F4F4F5] outline-none"
                      >
                        {orgDevices.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.hostname} ({d.osPlatform}) {d.online ? '- Online' : '- Offline'}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {autoCountdownSec !== null && (
                    <div className="flex items-center justify-between px-2.5 py-1.5 rounded bg-blue-600 text-white text-xs font-mono">
                      <span>Auto-running in {autoCountdownSec}s...</span>
                      <button
                        type="button"
                        onClick={() => {
                          cancelAutoCountdown();
                          setCopilotMode('step');
                        }}
                        className="underline font-semibold"
                      >
                        STOP (ESC)
                      </button>
                    </div>
                  )}

                  {/* Stage-2 2.5x Zoom Precision Refine button */}
                  {showSpatialReticle && (
                    <button
                      type="button"
                      disabled={isRefiningTarget}
                      onClick={() => void handleZoomRefine()}
                      className="w-full py-1.5 rounded border border-amber-400/60 bg-amber-50/50 dark:bg-amber-950/20 text-amber-900 dark:text-amber-300 text-[11px] font-medium hover:bg-amber-100/60 dark:hover:bg-amber-950/40 disabled:opacity-40"
                    >
                      {isRefiningTarget
                        ? 'Refining with 2.5x zoom crop...'
                        : '2.5x Zoom & Refine Precision Target (or drag reticle)'}
                    </button>
                  )}

                  <div className="flex gap-2 pt-1">
                    <button
                      type="button"
                      disabled={isRunningPlaybook || pendingProposal.blockedBySafety}
                      onClick={() => void handleApproveProposal('approved')}
                      className="flex-1 py-1.5 rounded bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium hover:opacity-90 disabled:opacity-40"
                    >
                      {isRunningPlaybook
                        ? 'Queueing...'
                        : pendingProposal.action === 'run_playbook'
                        ? 'Run OS Playbook'
                        : 'Approve & Execute'}
                    </button>
                    <button
                      type="button"
                      onClick={handleRejectProposal}
                      className="px-2.5 py-1.5 rounded border border-[#E6E5E0] dark:border-[#26262B] text-xs text-[#52525B] dark:text-[#A1A1AA]"
                    >
                      Reject
                    </button>
                  </div>
                </div>
              )}

              {/* Verified Execution Trajectory Log + Save Reusable AI Recipe (Item #12) */}
              {copilotLog.length > 0 && (
                <div className="pt-2 border-t border-[#E6E5E0] dark:border-[#26262B] space-y-1.5">
                  <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                    <span>Trajectory ({copilotLog.length})</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const last = copilotLog[copilotLog.length - 1];
                          if (!last) return;
                          const isMac = copilotPlatform === 'darwin';
                          if (['type', 'paste_text', 'ui_set_value'].includes(last.action)) {
                            sendCommand('robot-input-action', {
                              type: 'hotkey',
                              modifiers: [isMac ? 'meta' : 'ctrl'],
                              key: 'z',
                            });
                            addToast(`Sent Undo (${isMac ? 'Cmd+Z' : 'Ctrl+Z'})`, 'info');
                          } else if (last.action === 'ui_toggle' && last.targetLabel) {
                            const clean = last.targetLabel.replace(/^\[#\d+\]\s*/i, '').replace(/\s*\([^)]*\)\s*$/g, '').trim();
                            sendCommand('robot-input-action', { type: 'ui_toggle', targetName: clean });
                            addToast(`Re-toggled "${clean}"`, 'info');
                          } else {
                            sendCommand('robot-input-action', { type: 'key', key: 'Escape' });
                            addToast('Sent Escape rollback to dismiss/cancel last UI step', 'info');
                          }
                        }}
                        className="text-amber-700 dark:text-amber-400 underline normal-case font-sans font-medium"
                      >
                        Undo Last
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!apiClient || copilotLog.length === 0) return;
                          try {
                            const created = await apiClient.createComputerUseRecipe({
                              name: copilotGoal.trim().slice(0, 60) || 'Saved AI Workflow',
                              goalPattern: copilotGoal.trim() || 'desktop workflow',
                              platform: copilotPlatform,
                              steps: copilotLog.map((l) => ({
                                type: l.action,
                                label: l.targetLabel || l.summary,
                                x: l.x,
                                y: l.y,
                                key: l.key,
                                text: l.text,
                              })),
                            });
                            setSavedRecipes((prev) => [created, ...prev]);
                            addToast(`Saved reusable AI recipe "${created.name}"`, 'success');
                          } catch (err) {
                            addToast((err as Error).message, 'error');
                          }
                        }}
                        className="text-[#111113] dark:text-white underline normal-case font-sans font-medium"
                      >
                        Save as AI Recipe
                      </button>
                    </div>
                  </div>
                  {typeof lastScreenDiffPct === 'number' && (
                    <div className="text-[10px] font-mono text-[#71717A]">
                      Last UI Delta: {lastScreenDiffPct}%
                      {typeof lastLocalDiffPct === 'number' ? ` (Target ROI ${lastLocalDiffPct}%)` : ''}
                    </div>
                  )}
                  <div className="space-y-1 max-h-44 overflow-y-auto">
                    {copilotLog.map((s, i) => (
                      <div
                        key={i}
                        className="text-[11px] font-mono text-[#52525B] dark:text-[#A1A1AA] bg-[#FAF9F7] dark:bg-[#18181B] px-2 py-1.5 rounded border border-[#E6E5E0] dark:border-[#26262B] space-y-0.5"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="truncate">
                            {i + 1}. {s.summary}
                          </span>
                          <span className="text-[9px] uppercase text-[#71717A] shrink-0">
                            {s.decision}
                          </span>
                        </div>
                        {s.verificationStatus && (
                          <div
                            className={`text-[10px] font-sans ${
                              s.verificationStatus === 'uac_or_error'
                                ? 'text-red-600 dark:text-red-400'
                                : s.verificationStatus === 'no_effect'
                                ? 'text-amber-700 dark:text-amber-300'
                                : 'text-emerald-700 dark:text-emerald-400'
                            }`}
                          >
                            [{s.verificationStatus.toUpperCase()}] {s.verificationSummary}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {savedRecipes.length > 0 && (
                <div className="pt-2 border-t border-[#E6E5E0] dark:border-[#26262B] space-y-1.5">
                  <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                    Saved AI Recipes ({savedRecipes.length})
                  </div>
                  <div className="space-y-1 max-h-28 overflow-y-auto">
                    {savedRecipes.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => setCopilotGoal(r.goalPattern)}
                        className="w-full text-left px-2 py-1 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] hover:border-[#111113] dark:hover:border-white text-[11px] text-[#3F3F46] dark:text-[#D4D4D8] flex items-center justify-between gap-2"
                      >
                        <span className="truncate">{r.name}</span>
                        <span className="font-mono text-[10px] text-[#71717A] shrink-0">
                          {r.steps.length} steps
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </Card>
          )}

          {isFilesDrawerOpen && (
            <Card className="w-80 shrink-0 p-4 flex flex-col gap-3 overflow-y-auto">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                  P2P File Manager (Up to 2 GB)
                </span>
                <button
                  type="button"
                  onClick={() => setIsFilesDrawerOpen(false)}
                  className="text-xs text-[#71717A] hover:text-[#111113] dark:hover:text-white"
                >
                  Close
                </button>
              </div>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-full py-2 px-3 rounded-md border border-dashed border-[#D4D4CE] dark:border-[#323238] bg-[#FAF9F7] dark:bg-[#18181B] text-xs font-medium text-[#111113] dark:text-[#F4F4F5] hover:border-[#111113] dark:hover:border-white"
              >
                Select or Drop File to Send
              </button>
              <div className="space-y-2 flex-1 overflow-y-auto">
                {fileTransfers.length === 0 ? (
                  <p className="text-xs text-[#71717A]">
                    Drag any installer, ISO, or log file onto the remote screen to transfer in encrypted 64 KB chunks.
                  </p>
                ) : (
                  fileTransfers.map((t) => (
                    <div
                      key={t.transferId}
                      className="p-2.5 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-mono truncate">
                          {t.direction === 'upload' ? 'UP' : 'DOWN'} · {t.name}
                        </span>
                        <span className="font-mono text-[10px] text-[#71717A] shrink-0">
                          {t.percent}%
                        </span>
                      </div>
                      <div className="w-full h-1.5 bg-[#E6E5E0] dark:bg-[#26262B] rounded overflow-hidden">
                        <div
                          className="h-full bg-[#111113] dark:bg-white transition-all"
                          style={{ width: `${t.percent}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[10px] font-mono text-[#71717A]">
                        <span>
                          {formatBytes(t.transferredBytes)} / {formatBytes(t.size)}
                        </span>
                        {t.downloadUrl && (
                          <a
                            href={t.downloadUrl}
                            download={t.name}
                            className="underline text-[#111113] dark:text-white font-semibold"
                          >
                            Download
                          </a>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </Card>
          )}

          {isChatDrawerOpen && (
            <Card className="w-80 shrink-0 p-4 flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                  Session Chat
                </span>
                <button
                  type="button"
                  onClick={() => setIsChatDrawerOpen(false)}
                  className="text-xs text-[#71717A] hover:text-[#111113] dark:hover:text-white"
                >
                  Close
                </button>
              </div>
              <div className="flex-1 overflow-y-auto space-y-2 p-2.5 rounded border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] min-h-[200px]">
                {sessionChat.length === 0 ? (
                  <p className="text-xs text-[#71717A]">
                    Chat directly with the remote user over the encrypted WebRTC data channel.
                  </p>
                ) : (
                  sessionChat.map((m, idx) => (
                    <div
                      key={idx}
                      className={`text-xs p-2 rounded ${
                        m.from === 'me'
                          ? 'bg-[#111113] text-white dark:bg-white dark:text-[#09090B] ml-6'
                          : 'bg-white dark:bg-[#131316] border border-[#E6E5E0] dark:border-[#26262B] mr-6'
                      }`}
                    >
                      <div>{m.text}</div>
                      <div className="text-[9px] font-mono opacity-60 mt-0.5">{m.at}</div>
                    </div>
                  ))
                )}
              </div>
              <form onSubmit={handleSendSessionChat} className="flex gap-1.5">
                <input
                  type="text"
                  value={sessionChatDraft}
                  onChange={(e) => setSessionChatDraft(e.target.value)}
                  placeholder="Type a message..."
                  className="flex-1 px-2.5 py-1.5 text-xs rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-[#111113] dark:text-[#F4F4F5] outline-none"
                />
                <button
                  type="submit"
                  disabled={!sessionChatDraft.trim()}
                  className="px-3 py-1.5 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium disabled:opacity-40"
                >
                  Send
                </button>
              </form>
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

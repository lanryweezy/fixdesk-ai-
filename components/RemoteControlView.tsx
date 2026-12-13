import React, { useState, useRef, useEffect } from 'react';
import Peer from 'simple-peer';
import { RecordedAction, Solution } from '../types';
import { SaveSolutionModal } from './SaveSolutionModal';
import { Card } from './common/Card';
import { useToast } from '../services/ToastContext';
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

const PEER_ICE_CONFIG = {
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
};

export const RemoteControlView: React.FC<RemoteControlViewProps> = ({ ticketId }) => {
  const { addToast } = useToast();
  const [offer, setOffer] = useState('');
  const [answer, setAnswer] = useState('');
  const [isPolling, setIsPolling] = useState(false);
  const [isConnected, setIsConnected] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [recordedActions, setRecordedActions] = useState<RecordedAction[]>([]);
  const [isSaveModalOpen, setIsSaveModalOpen] = useState(false);

  const peerRef = useRef<Peer.Instance | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!ticketId || isConnected || offer) return;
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
  }, [ticketId, isConnected, offer, addToast]);

  const handleAcceptOffer = () => {
    try {
      const peer = new Peer({
        initiator: false,
        trickle: false,
        config: PEER_ICE_CONFIG,
      });

      peer.on('signal', async (data) => {
        const answerStr = JSON.stringify(data);
        setAnswer(answerStr);
        if (ticketId) {
          await window.electronAPI.upsertRemoteSession({
            ticketId,
            answer: answerStr,
            updatedAt: new Date().toISOString(),
          });
          addToast('Answer saved for user session', 'success');
        }
      });

      peer.on('stream', (stream) => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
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

    const handleMouseMove = (e: MouseEvent) => {
      const { left, top, width, height } = view.getBoundingClientRect();
      const x = (e.clientX - left) / width;
      const y = (e.clientY - top) / height;
      sendCommand('robot-mouse-move', { x, y });
    };

    const handleClick = () => {
      sendCommand('robot-mouse-click', null);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      sendCommand('robot-key-tap', e.key);
    };

    view.addEventListener('mousemove', handleMouseMove);
    view.addEventListener('click', handleClick);
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      view.removeEventListener('mousemove', handleMouseMove);
      view.removeEventListener('click', handleClick);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isConnected, isRecording]);

  const handleSaveSolution = async (solutionData: Omit<Solution, 'id'>) => {
    try {
      const finalSolutionData = {
        ...solutionData,
        problemDescription: ticketId
          ? `[Ticket: ${ticketId}] ${solutionData.problemDescription}`
          : solutionData.problemDescription,
      };
      await window.electronAPI.createSolution(finalSolutionData);
      addToast('Solution saved successfully', 'success');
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
                Viewing Remote Screen
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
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
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all ${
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
              {isRecording ? 'Stop Recording' : 'Record Solution'}
            </button>

            <button
              onClick={() => {
                if (peerRef.current) peerRef.current.destroy();
                setIsConnected(false);
              }}
              className="px-4 py-2 bg-slate-800 dark:bg-slate-700 text-white text-xs font-bold rounded-xl hover:bg-slate-900 transition-all"
            >
              End Session
            </button>
          </div>
        </header>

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
          Accept Remote Session
        </h1>
        {ticketId && (
          <p className="text-sm text-brand-primary font-semibold mt-1">
            Linked Ticket: {ticketId}
          </p>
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
              <div className="space-y-1">
                <p className="text-sm font-bold text-slate-700 dark:text-slate-200 uppercase tracking-widest">
                  Waiting for User
                </p>
                <p className="text-xs text-slate-500">
                  Listening for a screen share offer from the ticket session.
                </p>
              </div>
            </div>
          ) : !offer || !ticketId ? (
            <div className="space-y-4 flex-1">
              <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                Paste the user&apos;s WebRTC offer string below to generate a response.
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
                Process Offer &amp; Generate Answer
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
                  The connection offer is ready to establish.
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
              2. Handshake Answer
            </h2>
          </div>

          {answer ? (
            <div className="space-y-4 flex-1">
              <p className="text-xs font-bold text-slate-400 uppercase tracking-widest">
                Response String
              </p>
              <textarea
                readOnly
                value={answer}
                className="w-full h-32 p-3 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl font-mono text-[10px] text-slate-500 resize-none focus:outline-none"
                onClick={(e) => (e.target as HTMLTextAreaElement).select()}
              />
              <button
                onClick={() => {
                  navigator.clipboard.writeText(answer);
                  addToast('Copied response to clipboard', 'success');
                }}
                className="w-full py-3 bg-slate-800 text-white font-bold rounded-xl hover:bg-slate-900 transition-all text-xs"
              >
                Copy Response String
              </button>
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-10 opacity-40">
              <ShieldCheckIcon className="w-12 h-12 text-slate-300 mb-4" />
              <p className="text-sm font-medium text-slate-400">
                Response string will appear after processing the offer.
              </p>
            </div>
          )}
        </Card>
      </div>

      <Card className="bg-slate-50 dark:bg-slate-900/50 border-dashed border-2">
        <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200 mb-2">
          P2P Session Note
        </h3>
        <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
          Manual offer/answer exchange works over peer-to-peer WebRTC (STUN). Connecting across
          strict corporate NATs or firewalls requires deploying a central signaling and TURN relay
          server.
        </p>
      </Card>
    </div>
  );
};

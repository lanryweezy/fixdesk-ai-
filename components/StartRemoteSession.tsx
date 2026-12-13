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
  const peerRef = useRef<Peer.Instance | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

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
    apiClient?.sendRealtime('remote:end', {});
    peerRef.current?.destroy();
    peerRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setIsConnected(false);
    setOffer('');
    setAnswer('');
  };

  const handleGenerateOffer = async () => {
    try {
      let stream: MediaStream;
      if (window.electronAPI?.getScreenSources) {
        const sources = await window.electronAPI.getScreenSources({ types: ['screen'] });
        const primarySource = sources[0];
        if (primarySource) {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: {
              mandatory: {
                chromeMediaSource: 'desktop',
                chromeMediaSourceId: primarySource.id,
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
          <div>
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
        <div className="p-6 bg-emerald-50 border-2 border-emerald-500 text-emerald-800 rounded-2xl flex items-center justify-between">
          <div>
            <h2 className="font-bold text-lg">Screen Share Active</h2>
            <p className="text-sm">
              An IT technician is viewing your screen. Click Stop anytime to end immediately.
            </p>
          </div>
          <button
            type="button"
            onClick={handleStopSession}
            className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white font-bold rounded-xl text-sm"
          >
            Stop Sharing (Kill Switch)
          </button>
        </div>
      )}
    </div>
  );
};

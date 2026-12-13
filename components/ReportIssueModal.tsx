import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Ticket, TicketStatus, AnalysisResult, ConversationResult, TicketAttachment } from '../types';
import {
  ComputerDesktopIcon,
  BrainCircuit,
  CheckCircleIcon,
  XCircleIcon,
  PaperClipIcon,
  SpinnerIcon,
} from './icons/Icons';
import { useToast } from '../services/ToastContext';
import { backend } from '../services/backend';

type ModalStep = 'initial' | 'recording' | 'processing' | 'result' | 'clarification';

interface ReportIssueModalProps {
  role?: 'staff' | 'admin';
  onClose: () => void;
  onTicketCreated: (ticket: Omit<Ticket, 'id' | 'createdAt' | 'reportedBy'>) => void;
}

export const ReportIssueModal: React.FC<ReportIssueModalProps> = ({
  role = 'staff',
  onClose,
  onTicketCreated,
}) => {
  const { addToast } = useToast();
  const [step, setStep] = useState<ModalStep>('initial');
  const [prompt, setPrompt] = useState('');
  const [attachments, setAttachments] = useState<TicketAttachment[]>([]);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [recordedVideoUrl, setRecordedVideoUrl] = useState<string | undefined>(undefined);
  const [recordedVideoBase64, setRecordedVideoBase64] = useState<string>('');
  const [conversationHistory, setConversationHistory] = useState<
    Array<{ role: 'user' | 'assistant'; text: string }>
  >([]);
  const [analysisResult, setAnalysisResult] = useState<AnalysisResult | null>(null);
  const [clarificationQuestion, setClarificationQuestion] = useState('');
  const [userAnswer, setUserAnswer] = useState('');
  const [isExecutingCommand, setIsExecutingCommand] = useState(false);
  const [executionLogs, setExecutionLogs] = useState<
    { type: 'stdout' | 'stderr'; content: string }[]
  >([]);
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);

  const handleConversationResult = (result: ConversationResult) => {
    if (result.type === 'analysis') {
      setAnalysisResult(result.data);
      setStep('result');
    } else if (result.type === 'question') {
      setClarificationQuestion(result.question);
      setConversationHistory((prev) => [...prev, { role: 'assistant', text: result.question }]);
      setUserAnswer('');
      setStep('clarification');
    } else {
      setAnalysisResult({
        title: prompt.slice(0, 80) || 'Reported Issue',
        description: `${prompt}\n\n(AI Note: ${result.message || 'Analysis unavailable.'})`,
        resolution: null,
        status: TicketStatus.NEW,
        priority: 'Medium',
      });
      setStep('result');
    }
  };

  const handleStopButtonClick = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      mediaRecorderRef.current.stop();
    }
  }, []);

  const handleAnalyzeWithoutVideo = async () => {
    if (!prompt.trim()) return;
    setStep('processing');
    setConversationHistory([{ role: 'user', text: prompt.trim() }]);
    try {
      const result = await backend.startConversation('', prompt.trim(), []);
      handleConversationResult(result);
    } catch (error) {
      handleConversationResult({
        type: 'error',
        message: (error as Error).message || 'AI analysis failed.',
      });
    }
  };

  const startRecording = useCallback(async () => {
    try {
      if (!window.electronAPI) {
        throw new Error('Electron API is not available. Screen recording requires the desktop app.');
      }

      const sources = await window.electronAPI.getScreenSources({ types: ['screen', 'window'] });
      const primarySource = sources.find((source) => source.id.startsWith('screen:')) || sources[0];

      if (!primarySource) {
        throw new Error('No screen source available for recording.');
      }

      const mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          mandatory: {
            chromeMediaSource: 'desktop',
            chromeMediaSourceId: primarySource.id,
          },
        } as any,
      });

      setStep('recording');
      setStream(mediaStream);

      mediaStream.getVideoTracks()[0].addEventListener('ended', handleStopButtonClick);

      mediaRecorderRef.current = new MediaRecorder(mediaStream, { mimeType: 'video/webm' });
      recordedChunksRef.current = [];

      mediaRecorderRef.current.ondataavailable = (event) => {
        if (event.data.size > 0) {
          recordedChunksRef.current.push(event.data);
        }
      };

      mediaRecorderRef.current.onstop = async () => {
        mediaStream.getTracks().forEach((track) => track.stop());
        setStream(null);
        setStep('processing');

        const videoBlob = new Blob(recordedChunksRef.current, { type: 'video/webm' });
        if (videoBlob.size === 0) {
          addToast('Recording was empty. Please try again.', 'error');
          setStep('initial');
          return;
        }

        const localUrl = URL.createObjectURL(videoBlob);
        setRecordedVideoUrl(localUrl);

        const base64 = await new Promise<string>((resolve) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(((reader.result as string) || '').split(',')[1] || '');
          reader.readAsDataURL(videoBlob);
        });
        setRecordedVideoBase64(base64);
        setConversationHistory([{ role: 'user', text: prompt.trim() }]);

        const result = await backend.startConversation(base64, prompt.trim(), []);
        handleConversationResult(result);
      };

      mediaRecorderRef.current.start();
    } catch (err) {
      console.error('Error starting screen recording:', err);
      const errorMessage = err instanceof Error ? err.message : 'An unknown error occurred.';
      addToast(`Could not start screen recording: ${errorMessage}`, 'error');
      setStep('initial');
    }
  }, [prompt, handleStopButtonClick, addToast]);

  useEffect(() => {
    if (videoRef.current && stream) {
      videoRef.current.srcObject = stream;
    }
  }, [stream]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    files.forEach((file) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        setAttachments((prev) => [
          ...prev,
          {
            name: file.name,
            url: typeof reader.result === 'string' ? reader.result : '',
            mimeType: file.type,
            size: file.size,
          },
        ]);
      };
      reader.readAsDataURL(file);
    });
    e.target.value = '';
  };

  const handleProblemSolved = () => {
    if (!analysisResult) return;
    onTicketCreated({
      title: analysisResult.title,
      description: analysisResult.description,
      status: TicketStatus.AI_RESOLVED,
      priority: analysisResult.priority,
      sentiment: analysisResult.sentiment,
      resolution: analysisResult.resolution || 'User confirmed the AI-suggested fix worked.',
      videoUrl: recordedVideoUrl,
      attachments,
    });
  };

  const handleCreateTicket = () => {
    if (!analysisResult) return;
    onTicketCreated({
      title: analysisResult.title,
      description: analysisResult.description,
      status: TicketStatus.NEW,
      priority: analysisResult.priority,
      sentiment: analysisResult.sentiment,
      videoUrl: recordedVideoUrl,
      attachments,
    });
  };

  const handleAnswerSubmit = async () => {
    if (!userAnswer.trim()) return;
    const nextHistory = [...conversationHistory, { role: 'user' as const, text: userAnswer.trim() }];
    setConversationHistory(nextHistory);
    setStep('processing');
    const result = await backend.startConversation(
      recordedVideoBase64,
      prompt.trim(),
      nextHistory
    );
    handleConversationResult(result);
  };

  const handleExecuteCommand = async () => {
    if (!analysisResult?.suggestedScript || role !== 'admin') return;

    setIsExecutingCommand(true);
    setExecutionLogs([]);
    try {
      const { stdout, stderr } = await window.electronAPI.executeCommand(
        analysisResult.suggestedScript
      );
      if (stdout) setExecutionLogs((prev) => [...prev, { type: 'stdout', content: stdout }]);
      if (stderr) setExecutionLogs((prev) => [...prev, { type: 'stderr', content: stderr }]);

      if (stderr) addToast('Diagnostic command reported an error', 'error');
      else addToast('Diagnostic command completed', 'success');
    } catch (error) {
      setExecutionLogs((prev) => [...prev, { type: 'stderr', content: (error as Error).message }]);
      addToast('Failed to execute diagnostic command', 'error');
    } finally {
      setIsExecutingCommand(false);
    }
  };

  const renderContent = () => {
    switch (step) {
      case 'initial':
        return (
          <>
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-brand-primary/10">
              <ComputerDesktopIcon className="h-6 w-6 text-brand-primary" aria-hidden="true" />
            </div>
            <div className="mt-3 text-center sm:mt-5">
              <h3 className="text-lg font-semibold leading-6 text-gray-900">Report an Issue</h3>
              <div className="mt-2">
                <p className="text-sm text-gray-500">
                  Describe your issue, then analyze directly or record your screen so FixDesk AI can diagnose it.
                </p>
              </div>
            </div>
            <div className="mt-4">
              <textarea
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                rows={3}
                className="w-full rounded-md border border-gray-300 p-2 shadow-sm focus:border-brand-primary focus:ring-brand-primary sm:text-sm text-slate-800"
                placeholder="e.g., My VPN keeps disconnecting..."
              />
            </div>

            <div className="mt-4">
              <label className="flex items-center gap-2 text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                <PaperClipIcon className="w-4 h-4" />
                Attachments (Optional)
              </label>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                onChange={handleFileChange}
                className="hidden"
              />
              <div className="flex flex-wrap gap-2">
                {attachments.map((file, i) => (
                  <div
                    key={`${file.name}-${i}`}
                    className="flex items-center gap-2 px-2 py-1 bg-slate-100 rounded text-xs font-medium text-slate-600 border border-slate-200"
                  >
                    {file.name}
                    <button
                      type="button"
                      onClick={() => setAttachments((prev) => prev.filter((_, idx) => idx !== i))}
                      className="text-slate-400 hover:text-red-500"
                    >
                      <XCircleIcon className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-3 py-1 border border-dashed border-slate-300 rounded text-xs font-medium text-slate-500 hover:border-brand-primary hover:text-brand-primary transition-all"
                >
                  + Add File
                </button>
              </div>
            </div>

            <div className="mt-5 sm:mt-6 space-y-2">
              <button
                type="button"
                disabled={!prompt.trim()}
                onClick={startRecording}
                className="inline-flex w-full justify-center rounded-md bg-brand-primary px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-brand-primary/90 disabled:bg-slate-300 disabled:cursor-not-allowed"
              >
                Start Screen Recording
              </button>
              <button
                type="button"
                disabled={!prompt.trim()}
                onClick={handleAnalyzeWithoutVideo}
                className="inline-flex w-full justify-center rounded-md bg-slate-100 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-200 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Continue Without Recording
              </button>
            </div>
          </>
        );
      case 'recording':
        return (
          <>
            <h3 className="text-lg font-semibold leading-6 text-gray-900 text-center">
              Recording...
            </h3>
            <div className="mt-4 w-full aspect-video bg-black rounded-lg overflow-hidden flex items-center justify-center">
              <video
                ref={videoRef}
                autoPlay
                muted
                className="w-full h-full object-contain bg-black"
              ></video>
            </div>
            <div className="mt-5 sm:mt-6">
              <button
                type="button"
                onClick={handleStopButtonClick}
                className="inline-flex w-full justify-center rounded-md bg-red-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-red-500"
              >
                Stop Recording &amp; Analyze
              </button>
            </div>
          </>
        );
      case 'processing':
        return (
          <div className="text-center py-10">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-brand-primary/10 animate-pulse">
              <BrainCircuit className="h-7 w-7 text-brand-primary" />
            </div>
            <h3 className="mt-4 text-lg font-semibold leading-6 text-gray-900">
              AI Analysis in Progress...
            </h3>
            <p className="mt-2 text-sm text-gray-500">
              FixDesk AI is analyzing your report. This may take a moment.
            </p>
          </div>
        );
      case 'clarification':
        return (
          <>
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-brand-primary/10">
              <BrainCircuit className="h-6 w-6 text-brand-primary" aria-hidden="true" />
            </div>
            <div className="mt-3 text-center sm:mt-5">
              <h3 className="text-lg font-semibold leading-6 text-gray-900">
                Clarification Needed
              </h3>
              <div className="mt-4 text-sm text-gray-600 bg-slate-50 p-4 rounded-lg text-left">
                <p className="font-semibold text-slate-700">FixDesk AI asks:</p>
                <p>{clarificationQuestion}</p>
              </div>
            </div>
            <div className="mt-4">
              <textarea
                value={userAnswer}
                onChange={(e) => setUserAnswer(e.target.value)}
                rows={3}
                className="w-full rounded-md border border-gray-300 p-2 shadow-sm focus:border-brand-primary focus:ring-brand-primary sm:text-sm text-slate-800"
                placeholder="Your answer..."
              />
            </div>
            <div className="mt-5 sm:mt-6">
              <button
                type="button"
                disabled={!userAnswer.trim()}
                onClick={handleAnswerSubmit}
                className="inline-flex w-full justify-center rounded-md bg-brand-primary px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-brand-primary/90 disabled:bg-slate-300 disabled:cursor-not-allowed"
              >
                Submit Answer
              </button>
            </div>
          </>
        );
      case 'result': {
        if (!analysisResult) return null;
        const canAutoFix = Boolean(analysisResult.resolution);
        return (
          <div className="text-center">
            <div
              className={`mx-auto flex h-12 w-12 items-center justify-center rounded-full ${
                canAutoFix ? 'bg-green-100' : 'bg-yellow-100'
              }`}
            >
              {canAutoFix ? (
                <CheckCircleIcon className="h-7 w-7 text-green-600" />
              ) : (
                <XCircleIcon className="h-7 w-7 text-yellow-600" />
              )}
            </div>
            <h3 className="mt-4 text-lg font-semibold leading-6 text-gray-900">
              {analysisResult.title}
            </h3>
            <div className="mt-2 text-sm text-gray-600 bg-slate-50 p-4 rounded-lg text-left">
              <p className="font-semibold text-slate-700">AI Diagnosis:</p>
              <p>{analysisResult.description}</p>
            </div>
            {canAutoFix && (
              <div className="mt-4 text-sm text-green-700 bg-green-50 p-4 rounded-lg text-left">
                <p className="font-semibold">Suggested Fix:</p>
                <p>{analysisResult.resolution}</p>
              </div>
            )}
            {role === 'admin' &&
              analysisResult.suggestedScript &&
              analysisResult.suggestedScript.length > 0 && (
                <div className="mt-4 text-sm text-orange-700 bg-orange-50 p-4 rounded-lg text-left">
                  <p className="font-semibold">Suggested Diagnostic Commands (Admin Only):</p>
                  <div className="mt-2 text-xs bg-black/10 p-2 rounded font-mono space-y-1">
                    {analysisResult.suggestedScript.map((command, index) => (
                      <p key={index} className="whitespace-pre-wrap">{`> ${command}`}</p>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={handleExecuteCommand}
                    disabled={isExecutingCommand}
                    className="mt-3 w-full flex items-center justify-center gap-2 bg-orange-500 hover:bg-orange-600 text-white font-semibold py-2 px-3 rounded-lg shadow-sm transition-all disabled:bg-gray-400"
                  >
                    {isExecutingCommand ? (
                      <>
                        <SpinnerIcon className="w-4 h-4 animate-spin" />
                        Running Diagnostics...
                      </>
                    ) : (
                      'Run Safe Diagnostics'
                    )}
                  </button>
                </div>
              )}

            {executionLogs.length > 0 && (
              <div className="mt-4 p-3 bg-slate-900 rounded-lg font-mono text-[10px] leading-tight max-h-[150px] overflow-y-auto text-left">
                {executionLogs.map((log, i) => (
                  <div
                    key={i}
                    className={log.type === 'stderr' ? 'text-red-400' : 'text-green-400'}
                  >
                    <span className="opacity-50">[{log.type.toUpperCase()}]</span> {log.content}
                  </div>
                ))}
              </div>
            )}
            <div className="mt-6 flex flex-col sm:flex-row-reverse gap-3">
              {canAutoFix ? (
                <>
                  <button
                    type="button"
                    onClick={handleProblemSolved}
                    className="inline-flex w-full justify-center rounded-md bg-green-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-green-500 sm:w-auto"
                  >
                    This Fixed It!
                  </button>
                  <button
                    type="button"
                    onClick={handleCreateTicket}
                    className="inline-flex w-full justify-center rounded-md bg-white px-3 py-2 text-sm font-semibold text-gray-900 shadow-sm ring-1 ring-inset ring-gray-300 hover:bg-gray-50 sm:w-auto"
                  >
                    I Still Need Help
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={handleCreateTicket}
                  className="inline-flex w-full justify-center rounded-md bg-brand-primary px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-brand-primary/90"
                >
                  Create Ticket &amp; Notify IT
                </button>
              )}
            </div>
          </div>
        );
      }
      default:
        return null;
    }
  };

  return (
    <div className="relative z-10" aria-labelledby="modal-title" role="dialog" aria-modal="true">
      <div className="fixed inset-0 bg-gray-500 bg-opacity-75 transition-opacity"></div>
      <div className="fixed inset-0 z-10 w-screen overflow-y-auto">
        <div className="flex min-h-full items-end justify-center p-4 text-center sm:items-center sm:p-0">
          <div className="relative transform overflow-hidden rounded-lg bg-white px-4 pb-4 pt-5 text-left shadow-xl transition-all sm:my-8 sm:w-full sm:max-w-lg sm:p-6">
            <div className="absolute right-0 top-0 hidden pr-4 pt-4 sm:block">
              <button
                type="button"
                onClick={onClose}
                className="rounded-md bg-white text-gray-400 hover:text-gray-500 focus:outline-none focus:ring-2 focus:ring-brand-primary focus:ring-offset-2"
              >
                <span className="sr-only">Close</span>
                <XCircleIcon className="h-6 w-6" aria-hidden="true" />
              </button>
            </div>
            {renderContent()}
          </div>
        </div>
      </div>
    </div>
  );
};

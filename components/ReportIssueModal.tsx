import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Ticket, TicketStatus, AnalysisResult, ConversationResult, TicketAttachment } from '../types';
import { PaperClipIcon, SpinnerIcon, XMarkIcon } from './icons/Icons';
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
    const nextHistory = [
      ...conversationHistory,
      { role: 'user' as const, text: userAnswer.trim() },
    ];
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
          <div className="space-y-4">
            <div>
              <h3 className="text-base font-semibold text-[#111113] dark:text-[#F4F4F5]">
                Report an Issue
              </h3>
              <p className="text-xs text-[#71717A] mt-1">
                Describe what went wrong. FixDesk AI will diagnose it and attempt a fix before escalating to IT.
              </p>
            </div>

            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={4}
              className="w-full rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] p-3 text-xs text-[#111113] dark:text-[#F4F4F5] placeholder-[#71717A] outline-none focus:border-[#111113] dark:focus:border-white"
              placeholder="e.g., My VPN keeps disconnecting..."
            />

            <div>
              <div className="flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-[#71717A] mb-2">
                <PaperClipIcon className="w-3.5 h-3.5" />
                Attachments
              </div>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                onChange={handleFileChange}
                className="hidden"
              />
              <div className="flex flex-wrap gap-1.5">
                {attachments.map((file, i) => (
                  <div
                    key={`${file.name}-${i}`}
                    className="inline-flex items-center gap-1.5 px-2 py-1 bg-[#FAF9F7] dark:bg-[#18181B] rounded text-xs text-[#3F3F46] dark:text-[#D4D4D8] border border-[#E6E5E0] dark:border-[#26262B]"
                  >
                    <span className="truncate max-w-[160px]">{file.name}</span>
                    <button
                      type="button"
                      onClick={() => setAttachments((prev) => prev.filter((_, idx) => idx !== i))}
                      className="text-[#71717A] hover:text-red-600"
                    >
                      <XMarkIcon className="w-3 h-3" />
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-2.5 py-1 border border-dashed border-[#D4D4CE] dark:border-[#323238] rounded text-xs text-[#71717A] hover:border-[#111113] dark:hover:border-white hover:text-[#111113] dark:hover:text-white transition-colors"
                >
                  + Add file
                </button>
              </div>
            </div>

            <div className="pt-2 space-y-2">
              <button
                type="button"
                disabled={!prompt.trim()}
                onClick={startRecording}
                className="w-full py-2 px-3 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition-opacity"
              >
                Start Screen Recording
              </button>
              <button
                type="button"
                disabled={!prompt.trim()}
                onClick={() => void handleAnalyzeWithoutVideo()}
                className="w-full py-2 px-3 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#18181B] text-xs font-medium text-[#111113] dark:text-[#F4F4F5] hover:bg-[#FAF9F7] dark:hover:bg-[#1F1F24] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                Continue Without Recording
              </button>
            </div>
          </div>
        );

      case 'recording':
        return (
          <div className="space-y-4">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-red-600" />
              <h3 className="text-sm font-semibold text-[#111113] dark:text-[#F4F4F5]">
                Recording Screen
              </h3>
            </div>
            <div className="w-full aspect-video bg-black rounded-md overflow-hidden border border-[#26262B]">
              <video ref={videoRef} autoPlay muted className="w-full h-full object-contain" />
            </div>
            <button
              type="button"
              onClick={handleStopButtonClick}
              className="w-full py-2 px-3 rounded-md bg-red-600 text-white text-xs font-medium hover:bg-red-700 transition-colors"
            >
              Stop Recording &amp; Analyze
            </button>
          </div>
        );

      case 'processing':
        return (
          <div className="py-10 text-center space-y-3">
            <SpinnerIcon className="h-6 w-6 text-[#111113] dark:text-white mx-auto" />
            <div>
              <h3 className="text-sm font-semibold text-[#111113] dark:text-[#F4F4F5]">
                Analyzing issue...
              </h3>
              <p className="text-xs text-[#71717A] mt-1">
                Checking Knowledge Base playbooks and diagnostic signals.
              </p>
            </div>
          </div>
        );

      case 'clarification':
        return (
          <div className="space-y-4">
            <h3 className="text-sm font-semibold text-[#111113] dark:text-[#F4F4F5]">
              Clarification Needed
            </h3>
            <div className="p-3.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-xs text-[#3F3F46] dark:text-[#D4D4D8]">
              {clarificationQuestion}
            </div>
            <textarea
              value={userAnswer}
              onChange={(e) => setUserAnswer(e.target.value)}
              rows={3}
              className="w-full rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#18181B] p-3 text-xs text-[#111113] dark:text-[#F4F4F5] outline-none focus:border-[#111113] dark:focus:border-white"
              placeholder="Your answer..."
            />
            <button
              type="button"
              disabled={!userAnswer.trim()}
              onClick={() => void handleAnswerSubmit()}
              className="w-full py-2 px-3 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium hover:opacity-90 disabled:opacity-40"
            >
              Submit Answer
            </button>
          </div>
        );

      case 'result': {
        if (!analysisResult) return null;
        const canAutoFix = Boolean(analysisResult.resolution);
        return (
          <div className="space-y-4">
            <div>
              <span className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                {canAutoFix ? 'Suggested Fix Found' : 'Escalation Ready'}
              </span>
              <h3 className="text-base font-semibold text-[#111113] dark:text-[#F4F4F5] mt-0.5">
                {analysisResult.title}
              </h3>
            </div>

            <div className="p-3.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-xs text-[#3F3F46] dark:text-[#D4D4D8] space-y-1">
              <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                Diagnosis
              </div>
              <p className="leading-relaxed">{analysisResult.description}</p>
            </div>

            {canAutoFix && (
              <div className="p-3.5 rounded-md border border-emerald-200 dark:border-emerald-900 bg-emerald-50/60 dark:bg-emerald-950/20 text-xs text-emerald-950 dark:text-emerald-200 space-y-1">
                <div className="text-[10px] font-mono uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                  Recommended Fix
                </div>
                <p className="leading-relaxed">{analysisResult.resolution}</p>
              </div>
            )}

            {role === 'admin' &&
              analysisResult.suggestedScript &&
              analysisResult.suggestedScript.length > 0 && (
                <div className="p-3.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] space-y-2.5">
                  <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                    Diagnostic Commands (Admin)
                  </div>
                  <div className="bg-[#0E0E11] text-[#D4D4D8] p-2.5 rounded font-mono text-[11px] space-y-1">
                    {analysisResult.suggestedScript.map((command, index) => (
                      <div key={index} className="whitespace-pre-wrap">{`$ ${command}`}</div>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleExecuteCommand()}
                    disabled={isExecutingCommand}
                    className="w-full py-1.5 px-3 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium inline-flex items-center justify-center gap-2 disabled:opacity-40"
                  >
                    {isExecutingCommand && <SpinnerIcon className="w-3.5 h-3.5" />}
                    {isExecutingCommand ? 'Running Diagnostics...' : 'Run Safe Diagnostics'}
                  </button>
                </div>
              )}

            {executionLogs.length > 0 && (
              <div className="p-3 bg-[#0E0E11] rounded-md font-mono text-[11px] max-h-[140px] overflow-y-auto space-y-1">
                {executionLogs.map((log, i) => (
                  <div
                    key={i}
                    className={log.type === 'stderr' ? 'text-red-400' : 'text-[#D4D4D8]'}
                  >
                    [{log.type.toUpperCase()}] {log.content}
                  </div>
                ))}
              </div>
            )}

            <div className="pt-2 flex flex-col sm:flex-row-reverse gap-2">
              {canAutoFix ? (
                <>
                  <button
                    type="button"
                    onClick={handleProblemSolved}
                    className="px-4 py-2 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium hover:opacity-90"
                  >
                    This Fixed It
                  </button>
                  <button
                    type="button"
                    onClick={handleCreateTicket}
                    className="px-4 py-2 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#18181B] text-xs font-medium text-[#111113] dark:text-[#F4F4F5] hover:bg-[#FAF9F7] dark:hover:bg-[#1F1F24]"
                  >
                    Escalate to IT
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={handleCreateTicket}
                  className="w-full py-2 px-4 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium hover:opacity-90"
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
    <div className="relative z-50" aria-labelledby="modal-title" role="dialog" aria-modal="true">
      <div className="fixed inset-0 bg-black/50 transition-opacity" onClick={onClose} />
      <div className="fixed inset-0 z-10 w-screen overflow-y-auto pointer-events-none">
        <div className="flex min-h-full items-center justify-center p-4">
          <div className="pointer-events-auto relative w-full max-w-lg rounded-lg border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] p-6 shadow-xl">
            <button
              type="button"
              onClick={onClose}
              className="absolute right-4 top-4 p-1 rounded text-[#71717A] hover:text-[#111113] dark:hover:text-white"
            >
              <span className="sr-only">Close</span>
              <XMarkIcon className="h-4 w-4" aria-hidden="true" />
            </button>
            {renderContent()}
          </div>
        </div>
      </div>
    </div>
  );
};

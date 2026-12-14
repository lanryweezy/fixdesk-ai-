import React, { useState, useRef, useEffect } from 'react';
import ReactMarkdown from 'react-markdown';
import { backend } from '../services/backend';
import { XMarkIcon, PaperAirplaneIcon } from './icons/Icons';

interface Message {
  role: 'user' | 'model';
  parts: { text: string }[];
}

export const GlobalAssistant: React.FC = () => {
  const [isOpen, setIsOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [chatHistory, setChatHistory] = useState<Message[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [screenshot, setScreenshot] = useState<string | null>(null);
  const [isCapturing, setIsCapturing] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chatHistory]);

  const handleCaptureScreen = async () => {
    setIsCapturing(true);
    try {
      const sources = await window.electronAPI.getScreenSources({ types: ['screen'] });
      if (sources && sources.length > 0) {
        const stream = await (navigator.mediaDevices as any).getUserMedia({
          audio: false,
          video: {
            mandatory: {
              chromeMediaSource: 'desktop',
              chromeMediaSourceId: sources[0].id,
            },
          },
        });

        const video = document.createElement('video');
        video.srcObject = stream;
        await video.play();

        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        canvas.getContext('2d')?.drawImage(video, 0, 0);

        setScreenshot(canvas.toDataURL('image/png'));
        stream.getTracks().forEach((t: any) => t.stop());
      }
    } catch (error) {
      console.error('Failed to capture screen:', error);
    } finally {
      setIsCapturing(false);
    }
  };

  const handleSend = async () => {
    if (!message.trim() || isLoading) return;

    const userParts: any[] = [{ text: message }];
    if (screenshot) {
      userParts.push({ text: '[Screenshot attached]' });
    }

    const userMsg: Message = { role: 'user', parts: userParts };
    setChatHistory((prev) => [...prev, userMsg]);
    const currentMsg = message;
    const currentScreenshot = screenshot;

    setMessage('');
    setScreenshot(null);
    setIsLoading(true);

    try {
      const response = await backend.aiChat(
        currentMsg,
        chatHistory,
        currentScreenshot || undefined
      );
      setChatHistory((prev) => [...prev, { role: 'model', parts: [{ text: response }] }]);
    } catch (error) {
      console.error('Chat failed:', error);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="fixed bottom-5 right-5 z-50 flex flex-col items-end">
      {isOpen && (
        <div className="w-[360px] h-[480px] mb-3 flex flex-col rounded-lg border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] shadow-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#16161A] flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="w-5 h-5 rounded bg-[#111113] dark:bg-white text-white dark:text-[#09090B] font-mono text-[11px] font-semibold flex items-center justify-center">
                F
              </span>
              <span className="text-xs font-semibold text-[#111113] dark:text-[#F4F4F5]">
                FixDesk Assistant
              </span>
            </div>
            <button
              onClick={() => setIsOpen(false)}
              className="p-1 text-[#71717A] hover:text-[#111113] dark:hover:text-white rounded"
              aria-label="Close assistant"
            >
              <XMarkIcon className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-[#FAF9F7] dark:bg-[#0F0F12]">
            {chatHistory.length === 0 && (
              <div className="py-6 space-y-3">
                <p className="text-xs text-[#71717A] text-center">
                  Ask a quick IT question or attach a screenshot.
                </p>
                <div className="space-y-1.5">
                  {[
                    'How do I reset my VPN connection?',
                    'My Wi-Fi is connected with no internet',
                    'Fix Outlook sync errors',
                  ].map((q) => (
                    <button
                      key={q}
                      onClick={() => setMessage(q)}
                      className="w-full text-left text-xs px-3 py-2 bg-white dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#3F3F46] dark:text-[#D4D4D8] hover:border-[#111113] dark:hover:border-white transition-colors"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {chatHistory.map((msg, i) => (
              <div
                key={i}
                className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[85%] px-3 py-2 rounded-md text-xs leading-relaxed ${
                    msg.role === 'user'
                      ? 'bg-[#111113] dark:bg-white text-white dark:text-[#09090B]'
                      : 'bg-white dark:bg-[#18181B] text-[#111113] dark:text-[#E4E4E7] border border-[#E6E5E0] dark:border-[#26262B]'
                  }`}
                >
                  <div className="prose prose-xs dark:prose-invert max-w-none">
                    <ReactMarkdown>{msg.parts[0].text}</ReactMarkdown>
                  </div>
                  {msg.parts.length > 1 && msg.parts[1].text === '[Screenshot attached]' && (
                    <div className="mt-1.5 text-[10px] font-mono opacity-70">
                      Screenshot attached
                    </div>
                  )}
                </div>
              </div>
            ))}

            {isLoading && <div className="text-xs font-mono text-[#71717A]">Thinking...</div>}
            <div ref={messagesEndRef} />
          </div>

          <div className="p-3 border-t border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316]">
            {screenshot && (
              <div className="mb-2 relative w-16 h-16">
                <img
                  src={screenshot}
                  alt="Captured screen"
                  className="w-full h-full object-cover rounded border border-[#E6E5E0] dark:border-[#26262B]"
                />
                <button
                  onClick={() => setScreenshot(null)}
                  className="absolute -top-1.5 -right-1.5 bg-[#111113] text-white rounded-full p-0.5"
                  aria-label="Remove screenshot"
                >
                  <XMarkIcon className="w-3 h-3" />
                </button>
              </div>
            )}
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => void handleCaptureScreen()}
                disabled={isCapturing || isLoading}
                className="p-1.5 text-[#71717A] hover:text-[#111113] dark:hover:text-white rounded border border-transparent hover:border-[#E6E5E0] dark:hover:border-[#26262B] transition-colors"
                title="Capture screen"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 24 24"
                  strokeWidth={1.75}
                  stroke="currentColor"
                  className="w-4 h-4"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M6.827 6.175A2.31 2.31 0 015.186 7.23c-.38.054-.757.112-1.134.175C2.999 7.58 2.25 8.507 2.25 9.574V18a2.25 2.25 0 002.25 2.25h15a2.25 2.25 0 002.25-2.25V9.574c0-1.067-.75-1.994-1.802-2.169a47.865 47.865 0 00-1.134-.175 2.31 2.31 0 01-1.64-1.055l-.822-1.316a2.192 2.192 0 00-1.736-1.039 48.774 48.774 0 00-5.232 0 2.192 2.192 0 00-1.736 1.039l-.821 1.316z"
                  />
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M16.5 12.75a4.5 4.5 0 11-9 0 4.5 4.5 0 019 0z"
                  />
                </svg>
              </button>
              <input
                type="text"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder="Ask FixDesk AI..."
                className="flex-1 bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md px-2.5 py-1.5 text-xs text-[#111113] dark:text-[#F4F4F5] placeholder-[#71717A] outline-none focus:border-[#111113] dark:focus:border-white"
              />
              <button
                onClick={() => void handleSend()}
                disabled={!message.trim() || isLoading}
                className="p-1.5 bg-[#111113] dark:bg-white text-white dark:text-[#09090B] rounded-md hover:opacity-90 disabled:opacity-40"
                aria-label="Send"
              >
                <PaperAirplaneIcon className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      <button
        onClick={() => setIsOpen(!isOpen)}
        className="h-9 px-3.5 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] border border-[#26262B] dark:border-[#E6E5E0] shadow-md flex items-center gap-2 text-xs font-medium hover:opacity-90 transition-opacity"
      >
        <span className="font-mono text-[11px] font-semibold">F</span>
        <span>{isOpen ? 'Close' : 'Ask AI'}</span>
      </button>
    </div>
  );
};

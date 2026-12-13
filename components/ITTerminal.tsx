import React, { useState, useRef, useEffect, useMemo } from 'react';
import { Card } from './common/Card';

interface ITTerminalProps {
  platform?: string;
}

export const ITTerminal: React.FC<ITTerminalProps> = ({ platform = 'win32' }) => {
  const [history, setHistory] = useState<{ cmd: string; output: string; error?: string }[]>([]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isScriptLibraryOpen, setIsScriptLibraryOpen] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const isWindows = platform === 'win32';

  const scriptLibrary = useMemo(
    () =>
      isWindows
        ? [
            {
              name: 'Network Health Check',
              cmd: 'ping -n 4 1.1.1.1',
              description: 'Checks internet reachability (4 ICMP packets)',
            },
            {
              name: 'IP Configuration',
              cmd: 'ipconfig /all',
              description: 'Displays network adapters and DNS servers',
            },
            {
              name: 'Active Connections',
              cmd: 'netstat -an',
              description: 'Lists active network ports and sockets',
            },
            {
              name: 'Running Processes',
              cmd: 'tasklist',
              description: 'Lists currently running Windows processes',
            },
            {
              name: 'DNS Lookup',
              cmd: 'nslookup google.com',
              description: 'Verifies DNS resolution',
            },
            {
              name: 'Current User',
              cmd: 'whoami',
              description: 'Shows current Windows account',
            },
          ]
        : [
            {
              name: 'Network Health Check',
              cmd: 'ping -c 4 1.1.1.1',
              description: 'Checks internet reachability',
            },
            {
              name: 'System Uptime',
              cmd: 'uptime',
              description: 'Shows system uptime and load averages',
            },
            {
              name: 'Disk Space',
              cmd: 'df -h',
              description: 'Shows mounted filesystem disk usage',
            },
            {
              name: 'Network Routes',
              cmd: 'netstat -nr',
              description: 'Displays routing tables',
            },
            {
              name: 'DNS Lookup',
              cmd: 'nslookup google.com',
              description: 'Verifies DNS resolution',
            },
            {
              name: 'Current User',
              cmd: 'whoami',
              description: 'Shows the current logged-in user',
            },
          ],
    [isWindows]
  );

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [history]);

  const handleExecute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || isLoading) return;

    const cmd = input.trim();
    setInput('');
    setIsLoading(true);

    try {
      const result = await window.electronAPI.executeCommand([cmd]);
      setHistory((prev) => [...prev, { cmd, output: result.stdout, error: result.stderr }]);
    } catch {
      setHistory((prev) => [...prev, { cmd, output: '', error: 'Execution failed.' }]);
    } finally {
      setIsLoading(false);
    }
  };

  const handleRunScript = (cmd: string) => {
    setInput(cmd);
    setIsScriptLibraryOpen(false);
  };

  return (
    <Card className="flex flex-col h-[500px] bg-slate-950 border-slate-800 text-green-500 font-mono text-sm overflow-hidden relative">
      <div className="flex items-center justify-between px-4 py-2 bg-slate-900 border-b border-slate-800">
        <div className="flex items-center gap-2">
          <div className="flex gap-1.5">
            <div className="w-3 h-3 rounded-full bg-red-500/20 border border-red-500/50"></div>
            <div className="w-3 h-3 rounded-full bg-yellow-500/20 border border-yellow-500/50"></div>
            <div className="w-3 h-3 rounded-full bg-green-500/20 border border-green-500/50"></div>
          </div>
          <span className="text-slate-400 text-xs font-bold uppercase tracking-widest ml-2">
            Diagnostic IT Terminal ({platform})
          </span>
        </div>
        <button
          type="button"
          onClick={() => setIsScriptLibraryOpen(!isScriptLibraryOpen)}
          className="text-[10px] font-bold text-slate-400 hover:text-white bg-slate-800 px-2 py-1 rounded transition-colors flex items-center gap-1"
        >
          Script Library
        </button>
      </div>

      {isScriptLibraryOpen && (
        <div className="absolute top-10 right-4 w-72 bg-slate-900 border border-slate-700 rounded-lg shadow-2xl z-20">
          <div className="p-3 border-b border-slate-700 flex justify-between items-center">
            <span className="text-[10px] font-black text-slate-500 uppercase">
              Pre-Approved Diagnostics
            </span>
            <button
              type="button"
              onClick={() => setIsScriptLibraryOpen(false)}
              className="text-slate-500 hover:text-white text-xs"
            >
              Close
            </button>
          </div>
          <div className="max-h-60 overflow-y-auto p-1">
            {scriptLibrary.map((script, i) => (
              <button
                type="button"
                key={i}
                onClick={() => handleRunScript(script.cmd)}
                className="w-full text-left p-2 hover:bg-slate-800 rounded transition-colors group"
              >
                <div className="text-xs font-bold text-slate-300 group-hover:text-brand-primary">
                  {script.name}
                </div>
                <div className="text-[10px] text-slate-500 truncate">{script.description}</div>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-4 space-y-2">
        <div className="text-slate-500 mb-4">
          # FixDesk Diagnostic Shell (no shell interpolation; allowlisted binaries only)
          <br />
          # Platform: {platform}
        </div>
        {history.map((entry, i) => (
          <div key={i} className="space-y-1">
            <div className="flex gap-2">
              <span className="text-blue-400 font-bold">admin@fixdesk:~$</span>
              <span className="text-white">{entry.cmd}</span>
            </div>
            {entry.output && (
              <div className="text-slate-300 whitespace-pre-wrap pl-4">{entry.output}</div>
            )}
            {entry.error && (
              <div className="text-red-400 whitespace-pre-wrap pl-4 italic">{entry.error}</div>
            )}
          </div>
        ))}
        {isLoading && (
          <div className="flex gap-2 animate-pulse">
            <span className="text-blue-400 font-bold">admin@fixdesk:~$</span>
            <span className="w-2 h-4 bg-green-500"></span>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <form onSubmit={handleExecute} className="p-4 bg-slate-900/50 border-t border-slate-800 flex gap-2">
        <span className="text-blue-400 font-bold">admin@fixdesk:~$</span>
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          className="flex-1 bg-transparent border-none outline-none text-white font-mono"
          placeholder="Enter allowlisted diagnostic command..."
        />
      </form>
    </Card>
  );
};

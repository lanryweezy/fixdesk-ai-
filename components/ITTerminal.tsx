import React, { useState, useRef, useEffect, useMemo } from 'react';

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
              name: 'Network Reachability',
              cmd: 'ping -n 4 1.1.1.1',
              description: 'Verify outbound connectivity (4 ICMP probes)',
            },
            {
              name: 'IP Configuration',
              cmd: 'ipconfig /all',
              description: 'Inspect adapters, gateway, and DNS resolvers',
            },
            {
              name: 'Active Sockets',
              cmd: 'netstat -an',
              description: 'List open ports and active TCP/UDP connections',
            },
            {
              name: 'Running Processes',
              cmd: 'tasklist',
              description: 'Enumerate active Windows processes',
            },
            {
              name: 'DNS Resolution',
              cmd: 'nslookup google.com',
              description: 'Check name server resolution',
            },
            {
              name: 'Current Principal',
              cmd: 'whoami',
              description: 'Print active OS user account',
            },
          ]
        : [
            {
              name: 'Network Reachability',
              cmd: 'ping -c 4 1.1.1.1',
              description: 'Verify outbound connectivity',
            },
            {
              name: 'System Uptime',
              cmd: 'uptime',
              description: 'Inspect uptime and load averages',
            },
            {
              name: 'Disk Usage',
              cmd: 'df -h',
              description: 'Check mounted filesystem capacity',
            },
            {
              name: 'Routing Table',
              cmd: 'netstat -nr',
              description: 'Display active network routes',
            },
            {
              name: 'DNS Resolution',
              cmd: 'nslookup google.com',
              description: 'Check name server resolution',
            },
            {
              name: 'Current Principal',
              cmd: 'whoami',
              description: 'Print active OS user account',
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
    <div className="flex flex-col h-[380px] rounded-lg bg-[#0E0E11] border border-[#26262B] text-[#E4E4E7] font-mono text-xs overflow-hidden relative">
      <div className="flex items-center justify-between px-4 py-2.5 bg-[#131316] border-b border-[#26262B]">
        <div className="flex items-center gap-2.5">
          <span className="text-[11px] font-medium text-[#F4F4F5]">Diagnostic Shell</span>
          <span className="text-[10px] text-[#71717A] border border-[#26262B] px-1.5 py-0.5 rounded">
            {platform}
          </span>
          <span className="hidden sm:inline text-[10px] text-[#71717A]">
            allowlisted binaries only
          </span>
        </div>
        <div className="flex items-center gap-2">
          {history.length > 0 && (
            <button
              type="button"
              onClick={() => setHistory([])}
              className="text-[11px] text-[#71717A] hover:text-white px-2 py-1 rounded transition-colors"
            >
              Clear
            </button>
          )}
          <button
            type="button"
            onClick={() => setIsScriptLibraryOpen(!isScriptLibraryOpen)}
            className="text-[11px] text-[#D4D4D8] hover:text-white bg-[#1D1D21] border border-[#2E2E35] px-2.5 py-1 rounded transition-colors"
          >
            Runbooks
          </button>
        </div>
      </div>

      {isScriptLibraryOpen && (
        <div className="absolute top-11 right-3 w-72 bg-[#131316] border border-[#2E2E35] rounded-md shadow-lg z-20">
          <div className="px-3 py-2 border-b border-[#26262B] flex justify-between items-center">
            <span className="text-[10px] uppercase tracking-wider text-[#71717A]">
              Allowlisted Diagnostics
            </span>
            <button
              type="button"
              onClick={() => setIsScriptLibraryOpen(false)}
              className="text-[#71717A] hover:text-white text-[11px]"
            >
              Close
            </button>
          </div>
          <div className="max-h-60 overflow-y-auto p-1 divide-y divide-[#1E1E22]">
            {scriptLibrary.map((script, i) => (
              <button
                type="button"
                key={i}
                onClick={() => handleRunScript(script.cmd)}
                className="w-full text-left px-2.5 py-2 hover:bg-[#1D1D21] transition-colors"
              >
                <div className="text-xs text-[#F4F4F5] font-medium">{script.name}</div>
                <div className="text-[10px] text-[#71717A] truncate mt-0.5">{script.cmd}</div>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-4 space-y-3 leading-relaxed">
        <div className="text-[#71717A]">
          # FixDesk diagnostic shell ({platform}) - direct exec without shell interpolation
        </div>
        {history.map((entry, i) => (
          <div key={i} className="space-y-1">
            <div className="flex gap-2">
              <span className="text-[#71717A] select-none">$</span>
              <span className="text-white">{entry.cmd}</span>
            </div>
            {entry.output && (
              <pre className="text-[#D4D4D8] whitespace-pre-wrap pl-4 font-mono text-[11px]">
                {entry.output}
              </pre>
            )}
            {entry.error && (
              <pre className="text-red-400 whitespace-pre-wrap pl-4 font-mono text-[11px]">
                {entry.error}
              </pre>
            )}
          </div>
        ))}
        {isLoading && (
          <div className="flex items-center gap-2 text-[#71717A]">
            <span>$</span>
            <span>running...</span>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <form
        onSubmit={handleExecute}
        className="px-4 py-2.5 bg-[#131316] border-t border-[#26262B] flex items-center gap-2"
      >
        <span className="text-[#71717A] select-none">$</span>
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          className="flex-1 bg-transparent border-none outline-none text-white placeholder-[#52525B] font-mono text-xs"
          placeholder="Enter allowlisted diagnostic command (e.g. whoami, ipconfig /all)..."
        />
      </form>
    </div>
  );
};

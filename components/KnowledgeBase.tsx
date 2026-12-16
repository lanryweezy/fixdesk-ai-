import React, { useState, useEffect, useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import Fuse from 'fuse.js';
import { Solution } from '../types';
import { Card } from './common/Card';
import { SpinnerIcon, XMarkIcon } from './icons/Icons';
import { useToast } from '../services/ToastContext';
import { backend, getActiveApiClient } from '../services/backend';

interface KnowledgeBaseProps {
  role?: 'staff' | 'admin';
  onSelectSolution: (solution: Solution) => void;
}

export const KnowledgeBase: React.FC<KnowledgeBaseProps> = ({
  role = 'admin',
  onSelectSolution,
}) => {
  const { addToast } = useToast();
  const [solutions, setSolutions] = useState<Array<Solution & { relevanceScore?: number }>>([]);
  const [semanticResults, setSemanticResults] = useState<Array<Solution & { relevanceScore?: number }> | null>(null);
  const [isSearchingSemantic, setIsSearchingSemantic] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [newProblem, setNewProblem] = useState('');
  const [newSolution, setNewSolution] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  const fuse = useMemo(
    () =>
      new Fuse(solutions, {
        keys: ['problemDescription', 'solutionDescription', 'id'],
        threshold: 0.3,
      }),
    [solutions]
  );

  const filteredSolutions = useMemo(() => {
    if (semanticResults && searchTerm.trim()) return semanticResults;
    if (!searchTerm.trim()) return solutions;
    return fuse.search(searchTerm).map((r) => r.item);
  }, [solutions, semanticResults, searchTerm, fuse]);

  const handleSemanticSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const client = getActiveApiClient();
    if (!client || !searchTerm.trim()) {
      setSemanticResults(null);
      return;
    }
    setIsSearchingSemantic(true);
    try {
      const results = await client.semanticSearchSolutions(searchTerm.trim(), 10);
      setSemanticResults(results);
    } catch {
      setSemanticResults(null);
    } finally {
      setIsSearchingSemantic(false);
    }
  };

  useEffect(() => {
    const fetchSolutions = async () => {
      setIsLoading(true);
      try {
        const fetchedSolutions = await backend.getSolutions();
        setSolutions(fetchedSolutions);
      } catch (error) {
        console.error('Error fetching solutions:', error);
      } finally {
        setIsLoading(false);
      }
    };
    void fetchSolutions();
  }, []);

  const handleAddSolution = async () => {
    if (!newProblem.trim() || !newSolution.trim()) return;
    setIsSaving(true);
    try {
      const created = await backend.createSolution({
        problemDescription: newProblem,
        solutionDescription: newSolution,
        actions: [],
      });
      setSolutions((prev) => [created, ...prev]);
      setIsModalOpen(false);
      setNewProblem('');
      setNewSolution('');
      addToast('Article added to Knowledge Base', 'success');
    } catch {
      addToast('Failed to add solution', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-4 border-b border-[#E6E5E0] dark:border-[#26262B]">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl font-semibold tracking-tight text-[#111113] dark:text-[#F4F4F5]">
              Knowledge Base
            </h1>
            <span className="text-[11px] font-mono text-[#71717A] bg-[#F4F3EF] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] px-1.5 py-0.5 rounded tabular-nums">
              {filteredSolutions.length}
            </span>
          </div>
          <p className="text-xs text-[#71717A] dark:text-[#A1A1AA] mt-1">
            Verified fixes and runbooks indexed by FixDesk AI for autonomous Tier-1 resolution.
          </p>
        </div>

        {role === 'admin' && (
          <div className="flex items-center gap-2 self-start sm:self-auto">
            {backend.isCloudMode() && (
              <label className="px-3 py-1.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-[#111113] dark:text-[#F4F4F5] text-xs font-medium hover:bg-[#FAF9F7] dark:hover:bg-[#1D1D21] cursor-pointer">
                Upload SOP (.md/.txt)
                <input
                  type="file"
                  accept=".md,.txt,.csv,.json"
                  className="hidden"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    const client = getActiveApiClient();
                    if (!client) return;
                    try {
                      const content = await f.text();
                      const res = await client.ingestSopDocument({
                        title: f.name.replace(/\.[^.]+$/, ''),
                        content,
                        tags: ['SOP'],
                      });
                      addToast(`Indexed "${res.documentTitle}" into ${res.chunksCreated} RAG chunk(s)`, 'success');
                      const refreshed = await backend.getSolutions();
                      setSolutions(refreshed);
                    } catch (err) {
                      addToast(`SOP upload failed: ${(err as Error).message}`, 'error');
                    }
                    e.target.value = '';
                  }}
                />
              </label>
            )}
            <button
              onClick={() => setIsModalOpen(true)}
              className="px-3.5 py-1.5 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium hover:opacity-90 transition-opacity"
            >
              New article
            </button>
          </div>
        )}
      </div>

      <form onSubmit={handleSemanticSearch} className="flex flex-wrap items-center gap-2">
        <input
          type="text"
          placeholder="Search solutions and runbooks..."
          value={searchTerm}
          onChange={(e) => {
            setSearchTerm(e.target.value);
            if (!e.target.value.trim()) setSemanticResults(null);
          }}
          className="w-full max-w-md px-3 py-2 text-xs rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-[#111113] dark:text-[#F4F4F5] placeholder-[#71717A] focus:outline-none focus:border-[#111113] dark:focus:border-white"
        />
        {backend.isCloudMode() && (
          <button
            type="submit"
            disabled={!searchTerm.trim() || isSearchingSemantic}
            className="px-3 py-2 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] text-xs font-medium text-[#111113] dark:text-[#F4F4F5] hover:bg-[#FAF9F7] dark:hover:bg-[#1D1D21] disabled:opacity-40"
          >
            {isSearchingSemantic ? 'Searching...' : 'Semantic RAG search'}
          </button>
        )}
        {semanticResults && (
          <button
            type="button"
            onClick={() => {
              setSemanticResults(null);
              setSearchTerm('');
            }}
            className="text-xs text-[#71717A] hover:text-[#111113] dark:hover:text-white px-2"
          >
            Reset
          </button>
        )}
      </form>

      {isLoading ? (
        <div className="flex justify-center py-16">
          <SpinnerIcon className="w-6 h-6 text-[#71717A]" />
        </div>
      ) : filteredSolutions.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filteredSolutions.map((solution) => (
            <Card
              key={solution.id}
              onClick={() => onSelectSolution(solution)}
              className="p-5 cursor-pointer hover:border-[#111113]/40 dark:hover:border-[#52525B] transition-colors flex flex-col justify-between"
            >
              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="text-[11px] font-mono text-[#71717A]">{solution.id}</span>
                  <div className="flex items-center gap-2">
                    {typeof solution.relevanceScore === 'number' && (
                      <span className="text-[10px] font-mono text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 px-1.5 py-0.5 rounded tabular-nums">
                        {Math.round(solution.relevanceScore * 100)}% match
                      </span>
                    )}
                    <span className="text-[11px] font-mono text-[#71717A] tabular-nums">
                      {(solution.actions || []).length} actions
                    </span>
                  </div>
                </div>
                <h3 className="text-sm font-semibold text-[#111113] dark:text-[#F4F4F5] mb-2">
                  {solution.problemDescription}
                </h3>
                <div className="text-xs text-[#52525B] dark:text-[#A1A1AA] leading-relaxed prose prose-xs dark:prose-invert max-w-none line-clamp-4">
                  <ReactMarkdown>{solution.solutionDescription}</ReactMarkdown>
                </div>
              </div>
            </Card>
          ))}
        </div>
      ) : (
        <div className="text-center py-16 bg-white dark:bg-[#131316] rounded-lg border border-dashed border-[#D4D4CE] dark:border-[#26262B]">
          <p className="text-xs text-[#71717A]">No solutions found matching your search.</p>
        </div>
      )}

      {isModalOpen && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-[#131316] border border-[#E6E5E0] dark:border-[#26262B] rounded-lg w-full max-w-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E6E5E0] dark:border-[#26262B] flex justify-between items-center">
              <h3 className="text-sm font-semibold text-[#111113] dark:text-[#F4F4F5]">
                Add Knowledge Base Article
              </h3>
              <button
                onClick={() => setIsModalOpen(false)}
                className="text-[#71717A] hover:text-[#111113] dark:hover:text-white"
              >
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-medium text-[#3F3F46] dark:text-[#D4D4D8] mb-1">
                  Problem Summary
                </label>
                <input
                  type="text"
                  value={newProblem}
                  onChange={(e) => setNewProblem(e.target.value)}
                  placeholder="e.g. Cannot connect to corporate VPN"
                  className="w-full px-3 py-2 text-xs border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[#111113] dark:text-[#F4F4F5] rounded-md outline-none focus:border-[#111113] dark:focus:border-white"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#3F3F46] dark:text-[#D4D4D8] mb-1">
                  Resolution Steps (Markdown)
                </label>
                <textarea
                  value={newSolution}
                  onChange={(e) => setNewSolution(e.target.value)}
                  rows={5}
                  placeholder="Document verified remediation steps..."
                  className="w-full px-3 py-2 text-xs border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[#111113] dark:text-[#F4F4F5] rounded-md outline-none focus:border-[#111113] dark:focus:border-white resize-none"
                />
              </div>
            </div>
            <div className="px-5 py-3.5 bg-[#FAF9F7] dark:bg-[#16161A] border-t border-[#E6E5E0] dark:border-[#26262B] flex justify-end gap-2">
              <button
                onClick={() => setIsModalOpen(false)}
                className="px-3 py-1.5 text-xs font-medium text-[#52525B] dark:text-[#A1A1AA] hover:text-[#111113] dark:hover:text-white rounded-md"
              >
                Cancel
              </button>
              <button
                onClick={handleAddSolution}
                disabled={!newProblem.trim() || !newSolution.trim() || isSaving}
                className="px-4 py-1.5 text-xs font-medium text-white dark:text-[#09090B] bg-[#111113] dark:bg-white rounded-md hover:opacity-90 transition-opacity disabled:opacity-40"
              >
                {isSaving ? 'Saving...' : 'Save article'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

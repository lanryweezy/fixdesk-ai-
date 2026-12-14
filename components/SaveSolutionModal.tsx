import React, { useState } from 'react';
import { RecordedAction } from '../types';
import { useToast } from '../services/ToastContext';

interface SaveSolutionModalProps {
  actions: RecordedAction[];
  onClose: () => void;
  onSave: (solution: {
    problemDescription: string;
    solutionDescription: string;
    actions: RecordedAction[];
  }) => void;
}

export const SaveSolutionModal: React.FC<SaveSolutionModalProps> = ({
  actions,
  onClose,
  onSave,
}) => {
  const { addToast } = useToast();
  const [problemDescription, setProblemDescription] = useState('');
  const [solutionDescription, setSolutionDescription] = useState('');

  const handleSave = () => {
    if (problemDescription.trim() && solutionDescription.trim()) {
      onSave({
        problemDescription,
        solutionDescription,
        actions,
      });
      onClose();
    } else {
      addToast('Please fill out both description fields.', 'error');
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" role="dialog" aria-modal="true">
      <div className="bg-white dark:bg-[#131316] border border-[#E6E5E0] dark:border-[#26262B] rounded-lg p-6 w-full max-w-md space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-[#111113] dark:text-[#F4F4F5]">
            Save Recorded Playbook
          </h3>
          <p className="text-xs text-[#71717A] mt-0.5 font-mono">
            {actions.length} recorded action(s)
          </p>
        </div>

        <div className="space-y-3">
          <div>
            <label htmlFor="problem" className="block text-xs font-medium text-[#3F3F46] dark:text-[#D4D4D8] mb-1">
              Problem Summary
            </label>
            <input
              type="text"
              id="problem"
              value={problemDescription}
              onChange={(e) => setProblemDescription(e.target.value)}
              className="w-full px-3 py-2 text-xs rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[#111113] dark:text-[#F4F4F5] outline-none focus:border-[#111113] dark:focus:border-white"
              placeholder="e.g. VPN client fails after sleep"
            />
          </div>
          <div>
            <label htmlFor="solution" className="block text-xs font-medium text-[#3F3F46] dark:text-[#D4D4D8] mb-1">
              Resolution Steps
            </label>
            <textarea
              id="solution"
              value={solutionDescription}
              onChange={(e) => setSolutionDescription(e.target.value)}
              rows={3}
              className="w-full px-3 py-2 text-xs rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B] text-[#111113] dark:text-[#F4F4F5] outline-none focus:border-[#111113] dark:focus:border-white resize-none"
              placeholder="Describe the verified steps to resolve..."
            />
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 text-xs font-medium text-[#52525B] dark:text-[#A1A1AA] hover:text-[#111113] dark:hover:text-white rounded-md"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="px-4 py-1.5 text-xs font-medium text-white dark:text-[#09090B] bg-[#111113] dark:bg-white rounded-md hover:opacity-90"
          >
            Save to KB
          </button>
        </div>
      </div>
    </div>
  );
};

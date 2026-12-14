import React, { useState, useEffect } from 'react';
import { AutomationRule, AutomationTrigger, AutomationAction } from '../types';
import { useToast } from '../services/ToastContext';
import { backend } from '../services/backend';
import { PlusIcon, XMarkIcon, SpinnerIcon, TrashIcon } from './icons/Icons';

export const AutomationRules: React.FC = () => {
  const { addToast } = useToast();
  const [rules, setRules] = useState<AutomationRule[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [trigger, setTrigger] = useState<AutomationTrigger>('TICKET_CREATED');
  const [conditions, setConditions] = useState<{ field: string; operator: any; value: string }[]>(
    []
  );
  const [actions, setActions] = useState<{ type: AutomationAction; params: any }[]>([]);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    void fetchRules();
  }, []);

  const fetchRules = async () => {
    setIsLoading(true);
    try {
      const fetched = await backend.getAutomationRules();
      setRules(fetched);
    } catch {
      addToast('Failed to load automation rules', 'error');
    } finally {
      setIsLoading(false);
    }
  };

  const handleToggleRule = async (rule: AutomationRule) => {
    try {
      const updated = { ...rule, isEnabled: !rule.isEnabled };
      await backend.updateAutomationRule(updated);
      setRules((prev) => prev.map((r) => (r.id === rule.id ? updated : r)));
      addToast(`Rule ${updated.isEnabled ? 'enabled' : 'paused'}`, 'success');
    } catch {
      addToast('Failed to update rule', 'error');
    }
  };

  const handleDeleteRule = async (id: string) => {
    if (!confirm('Delete this automation rule?')) return;
    try {
      await backend.deleteAutomationRule(id);
      setRules((prev) => prev.filter((r) => r.id !== id));
      addToast('Rule deleted', 'success');
    } catch {
      addToast('Failed to delete rule', 'error');
    }
  };

  const handleCreateRule = async () => {
    if (!name.trim()) {
      addToast('Rule name is required', 'error');
      return;
    }

    for (const cond of conditions) {
      const isNumericField = ['cpuUsage', 'memUsage', 'diskUsage'].includes(cond.field);
      const isNumericOperator = ['greater_than', 'less_than'].includes(cond.operator);

      if ((isNumericField || isNumericOperator) && isNaN(Number(cond.value))) {
        addToast(`Value for ${cond.field} must be a number`, 'error');
        return;
      }
      if (!cond.value.trim() && cond.value !== '0') {
        addToast('Condition value cannot be empty', 'error');
        return;
      }
    }

    setIsSaving(true);
    try {
      const newRule: Omit<AutomationRule, 'id' | 'executionCount'> = {
        name,
        description,
        trigger,
        isEnabled: true,
        workspaceId: 'DEFAULT',
        conditions: conditions.map((c) => {
          const isNumeric =
            ['cpuUsage', 'memUsage', 'diskUsage'].includes(c.field) ||
            ['greater_than', 'less_than'].includes(c.operator);
          return {
            field: c.field,
            operator: c.operator,
            value: isNumeric ? Number(c.value) : c.value,
          };
        }),
        actions:
          actions.length > 0
            ? actions
            : [{ type: 'POST_NOTE', params: { message: `Automation rule "${name}" triggered.` } }],
      };
      const created = await backend.createAutomationRule(newRule);
      setRules((prev) => [created, ...prev]);
      setIsModalOpen(false);
      setName('');
      setDescription('');
      setConditions([]);
      setActions([]);
      addToast('Automation rule created', 'success');
    } catch {
      addToast('Failed to create rule', 'error');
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
              Automation Rules
            </h1>
            <span className="text-[11px] font-mono text-[#71717A] bg-[#F4F3EF] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] px-1.5 py-0.5 rounded tabular-nums">
              {rules.filter((r) => r.isEnabled).length} active
            </span>
          </div>
          <p className="text-xs text-[#71717A] dark:text-[#A1A1AA] mt-1">
            Event-driven rules that triage tickets, alert on thresholds, and trigger allowlisted remediations.
          </p>
        </div>

        <button
          onClick={() => setIsModalOpen(true)}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium hover:opacity-90 transition-opacity self-start sm:self-auto"
        >
          <PlusIcon className="w-3.5 h-3.5" />
          New rule
        </button>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-16">
          <SpinnerIcon className="w-6 h-6 text-[#71717A]" />
        </div>
      ) : rules.length > 0 ? (
        <div className="rounded-lg border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#131316] divide-y divide-[#E6E5E0] dark:divide-[#26262B]">
          {rules.map((rule) => (
            <div
              key={rule.id}
              className={`px-5 py-4 flex flex-col md:flex-row md:items-center justify-between gap-4 ${
                rule.isEnabled ? '' : 'opacity-60'
              }`}
            >
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2.5 flex-wrap">
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      rule.isEnabled ? 'bg-emerald-600' : 'bg-[#A1A1AA]'
                    }`}
                  />
                  <h3 className="text-sm font-medium text-[#111113] dark:text-[#F4F4F5]">
                    {rule.name}
                  </h3>
                  <span className="text-[10px] font-mono text-[#71717A] bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] px-1.5 py-0.5 rounded">
                    {rule.trigger.replace(/_/g, ' ')}
                  </span>
                </div>
                {rule.description && (
                  <p className="text-xs text-[#52525B] dark:text-[#A1A1AA] pl-4">
                    {rule.description}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-4 pl-4 pt-1 text-[11px] font-mono text-[#71717A] tabular-nums">
                  <span>{rule.executionCount} executions</span>
                  {rule.lastExecutedAt && (
                    <span>Last run {new Date(rule.lastExecutedAt).toLocaleString()}</span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0 pl-4 md:pl-0">
                <button
                  onClick={() => void handleToggleRule(rule)}
                  className="px-3 py-1.5 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-white dark:bg-[#18181B] text-xs font-medium text-[#3F3F46] dark:text-[#D4D4D8] hover:bg-[#FAF9F7] dark:hover:bg-[#1F1F24] transition-colors"
                >
                  {rule.isEnabled ? 'Pause' : 'Enable'}
                </button>
                <button
                  onClick={() => void handleDeleteRule(rule.id)}
                  className="p-1.5 text-[#71717A] hover:text-red-600 rounded-md transition-colors"
                  aria-label={`Delete ${rule.name}`}
                >
                  <TrashIcon className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="text-center py-16 bg-white dark:bg-[#131316] rounded-lg border border-dashed border-[#D4D4CE] dark:border-[#26262B]">
          <p className="text-xs text-[#71717A]">
            No automation rules configured yet. Create a rule to automate triage and remediation.
          </p>
        </div>
      )}

      {isModalOpen && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-[#131316] border border-[#E6E5E0] dark:border-[#26262B] rounded-lg w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E6E5E0] dark:border-[#26262B] flex justify-between items-center">
              <h3 className="text-sm font-semibold text-[#111113] dark:text-[#F4F4F5]">
                Create Automation Rule
              </h3>
              <button
                onClick={() => setIsModalOpen(false)}
                className="text-[#71717A] hover:text-[#111113] dark:hover:text-white"
              >
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto">
              <div>
                <label className="block text-xs font-medium text-[#3F3F46] dark:text-[#D4D4D8] mb-1">
                  Rule Name
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Escalate High-Priority VPN Tickets"
                  className="w-full px-3 py-2 text-xs bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none focus:border-[#111113] dark:focus:border-white"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#3F3F46] dark:text-[#D4D4D8] mb-1">
                  Description
                </label>
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={2}
                  placeholder="What does this rule automate?"
                  className="w-full px-3 py-2 text-xs bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none focus:border-[#111113] dark:focus:border-white resize-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#3F3F46] dark:text-[#D4D4D8] mb-1">
                  Trigger Event
                </label>
                <select
                  value={trigger}
                  onChange={(e) => {
                    setTrigger(e.target.value as AutomationTrigger);
                    setConditions([]);
                  }}
                  className="w-full px-3 py-2 text-xs bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded-md text-[#111113] dark:text-[#F4F4F5] outline-none"
                >
                  <option value="TICKET_CREATED">When a ticket is created</option>
                  <option value="SYSTEM_METRIC_THRESHOLD">When system metrics exceed threshold</option>
                  <option value="SCHEDULED">On a daily schedule</option>
                </select>
              </div>

              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-mono uppercase tracking-wider text-[#71717A]">
                    Conditions
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setConditions([
                        ...conditions,
                        {
                          field: trigger === 'TICKET_CREATED' ? 'title' : 'cpuUsage',
                          operator: 'equals',
                          value: '',
                        },
                      ])
                    }
                    className="text-xs font-medium text-[#2563EB] hover:underline"
                  >
                    + Add condition
                  </button>
                </div>

                {conditions.map((cond, idx) => (
                  <div key={idx} className="flex gap-2 items-center">
                    <select
                      value={cond.field}
                      onChange={(e) => {
                        const next = [...conditions];
                        next[idx].field = e.target.value;
                        setConditions(next);
                      }}
                      className="flex-1 px-2 py-1.5 bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded text-xs"
                    >
                      {trigger === 'TICKET_CREATED' ? (
                        <>
                          <option value="title">Title</option>
                          <option value="description">Description</option>
                          <option value="sentiment">Sentiment</option>
                          <option value="priority">Priority</option>
                        </>
                      ) : trigger === 'SYSTEM_METRIC_THRESHOLD' ? (
                        <>
                          <option value="cpuUsage">CPU Usage (%)</option>
                          <option value="memUsage">Memory Usage (%)</option>
                          <option value="diskUsage">Disk Usage (%)</option>
                        </>
                      ) : (
                        <>
                          <option value="dayOfWeek">Day of Week</option>
                          <option value="time">Preferred Time</option>
                        </>
                      )}
                    </select>
                    <select
                      value={cond.operator}
                      onChange={(e) => {
                        const next = [...conditions];
                        next[idx].operator = e.target.value;
                        setConditions(next);
                      }}
                      className="w-24 px-2 py-1.5 bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded text-xs"
                    >
                      <option value="equals">is</option>
                      <option value="contains">contains</option>
                      <option value="greater_than">&gt;</option>
                      <option value="less_than">&lt;</option>
                    </select>
                    <input
                      type="text"
                      value={cond.value}
                      onChange={(e) => {
                        const next = [...conditions];
                        next[idx].value = e.target.value;
                        setConditions(next);
                      }}
                      placeholder="Value"
                      className="w-24 px-2 py-1.5 bg-[#FAF9F7] dark:bg-[#18181B] border border-[#E6E5E0] dark:border-[#26262B] rounded text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => setConditions(conditions.filter((_, i) => i !== idx))}
                      className="text-[#71717A] hover:text-red-600 p-1"
                    >
                      <XMarkIcon className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-mono uppercase tracking-wider text-[#71717A]">
                    Actions
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setActions([...actions, { type: 'POST_NOTE', params: { message: '' } }])
                    }
                    className="text-xs font-medium text-[#2563EB] hover:underline"
                  >
                    + Add action
                  </button>
                </div>

                {actions.map((action, idx) => (
                  <div
                    key={idx}
                    className="space-y-2 p-3 rounded-md border border-[#E6E5E0] dark:border-[#26262B] bg-[#FAF9F7] dark:bg-[#18181B]"
                  >
                    <div className="flex gap-2 items-center">
                      <select
                        value={action.type}
                        onChange={(e) => {
                          const next = [...actions];
                          next[idx].type = e.target.value as AutomationAction;
                          if (next[idx].type === 'SET_PRIORITY')
                            next[idx].params = { priority: 'Medium' };
                          else if (next[idx].type === 'POST_NOTE')
                            next[idx].params = { message: '' };
                          else if (next[idx].type === 'EXECUTE_SHELL')
                            next[idx].params = { command: '' };
                          else if (next[idx].type === 'ASSIGN_TICKET')
                            next[idx].params = { assignee: '' };
                          setActions(next);
                        }}
                        className="flex-1 px-2 py-1.5 bg-white dark:bg-[#131316] border border-[#E6E5E0] dark:border-[#26262B] rounded text-xs"
                      >
                        <option value="POST_NOTE">Post Internal Note</option>
                        <option value="SET_PRIORITY">Set Priority</option>
                        <option value="EXECUTE_SHELL">Execute Allowlisted Command</option>
                        <option value="ASSIGN_TICKET">Assign Ticket</option>
                        <option value="RESOLVE_TICKET">Resolve Ticket</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => setActions(actions.filter((_, i) => i !== idx))}
                        className="text-[#71717A] hover:text-red-600 p-1"
                      >
                        <XMarkIcon className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {action.type === 'SET_PRIORITY' && (
                      <select
                        value={action.params.priority}
                        onChange={(e) => {
                          const next = [...actions];
                          next[idx].params = { priority: e.target.value };
                          setActions(next);
                        }}
                        className="w-full px-2 py-1.5 bg-white dark:bg-[#131316] border border-[#E6E5E0] dark:border-[#26262B] rounded text-xs"
                      >
                        <option value="Low">Low</option>
                        <option value="Medium">Medium</option>
                        <option value="High">High</option>
                      </select>
                    )}
                    {action.type === 'POST_NOTE' && (
                      <input
                        type="text"
                        value={action.params.message}
                        onChange={(e) => {
                          const next = [...actions];
                          next[idx].params = { message: e.target.value };
                          setActions(next);
                        }}
                        placeholder="Internal note message..."
                        className="w-full px-2 py-1.5 bg-white dark:bg-[#131316] border border-[#E6E5E0] dark:border-[#26262B] rounded text-xs"
                      />
                    )}
                    {action.type === 'EXECUTE_SHELL' && (
                      <input
                        type="text"
                        value={action.params.command}
                        onChange={(e) => {
                          const next = [...actions];
                          next[idx].params = { command: e.target.value };
                          setActions(next);
                        }}
                        placeholder="Allowlisted command (e.g. ipconfig or uptime)"
                        className="w-full px-2 py-1.5 bg-white dark:bg-[#131316] border border-[#E6E5E0] dark:border-[#26262B] rounded text-xs font-mono"
                      />
                    )}
                    {action.type === 'ASSIGN_TICKET' && (
                      <input
                        type="text"
                        value={action.params.assignee || ''}
                        onChange={(e) => {
                          const next = [...actions];
                          next[idx].params = { assignee: e.target.value };
                          setActions(next);
                        }}
                        placeholder="Assignee name"
                        className="w-full px-2 py-1.5 bg-white dark:bg-[#131316] border border-[#E6E5E0] dark:border-[#26262B] rounded text-xs"
                      />
                    )}
                  </div>
                ))}

                {actions.length === 0 && (
                  <p className="text-[11px] text-[#71717A]">
                    If no action is added, FixDesk will post an audit note when this rule triggers.
                  </p>
                )}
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
                onClick={handleCreateRule}
                disabled={!name.trim() || isSaving}
                className="px-4 py-1.5 bg-[#111113] dark:bg-white text-white dark:text-[#09090B] text-xs font-medium rounded-md hover:opacity-90 transition-opacity disabled:opacity-40"
              >
                {isSaving ? 'Creating...' : 'Create rule'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

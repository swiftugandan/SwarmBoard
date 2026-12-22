import React, { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, X } from 'lucide-react';
import type { ActorProfile, WorkspaceSettings } from '@swarm/types';
import { ActorAvatar } from '../common/ActorAvatar';
import { Select } from '../common/Select';

export interface CreateTaskFormValues {
  title: string;
  description: string;
  priority: 'P0' | 'P1' | 'P2';
  assignedAgentId?: string;
  ownerHumanId?: string;
  budgetCapUsd?: number;
  maxDepth?: number;
  startImmediately: boolean;
}

interface CreateTaskModalProps {
  open: boolean;
  busy: boolean;
  defaults: WorkspaceSettings | null;
  agents: ActorProfile[];
  activeHumanId: string;
  onClose: () => void;
  onSubmit: (values: CreateTaskFormValues) => Promise<boolean>;
}

export const CreateTaskModal: React.FC<CreateTaskModalProps> = ({
  open,
  busy,
  defaults,
  agents,
  activeHumanId,
  onClose,
  onSubmit,
}) => {
  const defaultBudget = defaults?.defaultBudgetCapUsd ?? 3.0;
  const defaultDepth = defaults?.defaultMaxDepth ?? 2;
  const defaultAutoStart = defaults?.autoStartNewTasks ?? true;
  const defaultAgentId = agents[0]?.id ?? 'agt-atlas';

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<'P0' | 'P1' | 'P2'>('P1');
  const [assignedAgentId, setAssignedAgentId] = useState<string>(defaultAgentId);
  const [budgetCapInput, setBudgetCapInput] = useState<string>(defaultBudget.toFixed(2));
  const [maxDepth, setMaxDepth] = useState<number>(defaultDepth);
  const [startImmediately, setStartImmediately] = useState<boolean>(defaultAutoStart);
  const [showAdvanced, setShowAdvanced] = useState(false);

  useEffect(() => {
    if (!open) return;
    setAssignedAgentId(defaultAgentId);
    setBudgetCapInput(defaultBudget.toFixed(2));
    setMaxDepth(defaultDepth);
    setStartImmediately(defaultAutoStart);
    setShowAdvanced(false);
  }, [open, defaultAgentId, defaultBudget, defaultDepth, defaultAutoStart]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    const parsedBudget = Number(budgetCapInput);
    const ok = await onSubmit({
      title: title.trim(),
      description: description.trim() || title.trim(),
      priority,
      assignedAgentId,
      ownerHumanId: activeHumanId || undefined,
      budgetCapUsd:
        showAdvanced && Number.isFinite(parsedBudget) && parsedBudget >= 0.25
          ? parsedBudget
          : undefined,
      maxDepth: showAdvanced ? maxDepth : undefined,
      startImmediately,
    });
    if (ok) {
      setTitle('');
      setDescription('');
      setPriority('P1');
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-task-title"
        className="w-full max-w-lg bg-white rounded-xl border border-slate-200 shadow-lg p-6 space-y-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div>
            <h2 id="create-task-title" className="text-base font-semibold text-slate-900">
              New Task
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Describe what you want built or fixed and pick an agent to work on it.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 cursor-pointer"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="task-title-input" className="block text-xs font-medium text-slate-700">
              Title
            </label>
            <input
              id="task-title-input"
              type="text"
              required
              autoFocus
              maxLength={200}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Add retry backoff to HTTP client"
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="task-desc-input" className="block text-xs font-medium text-slate-700">
              Instructions
            </label>
            <textarea
              id="task-desc-input"
              rows={3}
              maxLength={4000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Include files to touch, edge cases, or acceptance criteria..."
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20"
            />
          </div>

          {/* Agent Assignee Picker */}
          {agents.length > 0 && (
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-slate-700">Assign Agent</span>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {agents.map((agent) => {
                  const selected = assignedAgentId === agent.id;
                  return (
                    <button
                      key={agent.id}
                      type="button"
                      onClick={() => setAssignedAgentId(agent.id)}
                      className={`p-2 rounded-lg border text-left flex items-center gap-2 transition-colors cursor-pointer ${
                        selected
                          ? 'border-slate-900 bg-slate-50 ring-1 ring-slate-900/10'
                          : 'border-slate-200 bg-white hover:border-slate-300'
                      }`}
                    >
                      <ActorAvatar profile={agent} size="sm" />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 truncate">
                          {agent.name}
                        </div>
                        <div className="text-[10px] text-slate-500 truncate">{agent.role}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={startImmediately}
              onChange={(e) => setStartImmediately(e.target.checked)}
              className="rounded border-slate-300 text-slate-900 focus:ring-slate-900/20"
            />
            <span>Start agent right away</span>
          </label>

          {/* Progressive disclosure for optional overrides */}
          <div className="border-t border-slate-100 pt-3">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 cursor-pointer"
            >
              {showAdvanced ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" />
              )}
              <span>Customize priority &amp; limits</span>
              {!showAdvanced && (
                <span className="font-mono tabular-nums text-[11px] text-slate-400 ml-1">
                  ({priority} · ${defaultBudget.toFixed(2)} cap)
                </span>
              )}
            </button>

            {showAdvanced && (
              <div className="grid grid-cols-3 gap-3 mt-3">
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-slate-600">Priority</label>
                  <Select<'P0' | 'P1' | 'P2'>
                    ariaLabel="Priority"
                    value={priority}
                    onChange={setPriority}
                    className="w-full"
                    menuMinWidth={160}
                    options={[
                      { value: 'P0', label: 'P0 · Critical', description: 'Urgent production fix' },
                      { value: 'P1', label: 'P1 · Standard', description: 'Normal sprint priority' },
                      { value: 'P2', label: 'P2 · Low', description: 'Background improvement' },
                    ]}
                  />
                </div>

                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-slate-600">
                    Spend Cap (USD)
                  </label>
                  <input
                    type="number"
                    min={0.25}
                    max={50}
                    step={0.25}
                    value={budgetCapInput}
                    onChange={(e) => setBudgetCapInput(e.target.value)}
                    className="w-full px-2.5 py-2 text-xs font-mono tabular-nums border border-slate-200 rounded-lg text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20"
                  />
                </div>

                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-slate-600">
                    Sub-Agent Depth
                  </label>
                  <Select
                    ariaLabel="Sub-Agent Depth"
                    mono
                    align="right"
                    value={String(maxDepth)}
                    onChange={(v) => setMaxDepth(Number(v))}
                    className="w-full"
                    menuMinWidth={180}
                    options={[
                      { value: '0', label: '0 levels', description: 'No delegation' },
                      { value: '1', label: '1 level', description: 'Direct sub-agents' },
                      { value: '2', label: '2 levels', description: 'Standard delegation' },
                      { value: '3', label: '3 levels', description: 'Deep delegation' },
                    ]}
                  />
                </div>
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy || !title.trim()}
              className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 cursor-pointer"
            >
              {busy ? 'Creating...' : startImmediately ? 'Create & Start' : 'Create Task'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

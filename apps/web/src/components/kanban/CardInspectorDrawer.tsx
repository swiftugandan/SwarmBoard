import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileDiff,
  GitBranch,
  GitMerge,
  Loader2,
  Play,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type { ActorProfile, CardDetailResponse, KanbanCard } from '@swarm/types';
import { ActorAvatar } from '../common/ActorAvatar';
import { Select } from '../common/Select';
import { ActivityTimeline } from './ActivityTimeline';
import { DiffAndTestsPanel } from './DiffAndTestsPanel';
import { ElapsedTimer } from './ElapsedTimer';

interface CardInspectorDrawerProps {
  card: KanbanCard;
  details: CardDetailResponse | null;
  profiles: ActorProfile[];
  profilesById: Map<string, ActorProfile>;
  activeHuman: ActorProfile | null;
  isRunning: boolean;
  startedAt: number | null;
  drawerTab: 'overview' | 'activity' | 'diff';
  busyAction: string | null;
  promoteSkill: boolean;
  onClose: () => void;
  onChangeDrawerTab: (tab: 'overview' | 'activity' | 'diff') => void;
  onTogglePromoteSkill: (val: boolean) => void;
  onAssign: (cardId: string, patch: { assignedAgentId?: string; ownerHumanId?: string }) => void;
  onLaunch: (cardId: string, isRerun: boolean) => void;
  onCancel: (cardId: string) => void;
  onApproveMerge: (cardId: string) => void;
  onDelete: (cardId: string) => void;
  onSteer: (text: string) => Promise<boolean>;
  onOpenBranchInWorkspace: (branch: string) => void;
}

function humanizeAuthor(author: string, role: 'human' | 'agent' | 'system'): string {
  if (author === 'Coordinator (gen:0)') return 'Agent';
  if (author === 'Human Reviewer' || author === 'Human QA') return role === 'human' ? 'You' : author;
  return author.replace(/\s*\(gen:\d+\)/g, '');
}

export const CardInspectorDrawer: React.FC<CardInspectorDrawerProps> = ({
  card,
  details,
  profiles,
  profilesById,
  activeHuman,
  isRunning,
  startedAt,
  drawerTab,
  busyAction,
  promoteSkill,
  onClose,
  onChangeDrawerTab,
  onTogglePromoteSkill,
  onAssign,
  onLaunch,
  onCancel,
  onApproveMerge,
  onDelete,
  onSteer,
  onOpenBranchInWorkspace,
}) => {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [steerInput, setSteerInput] = useState('');

  useEffect(() => {
    setConfirmDelete(false);
  }, [card.id]);

  const agents = profiles.filter((p) => p.kind === 'agent');
  const humans = profiles.filter((p) => p.kind === 'human');
  const assignedAgent = card.assignedAgentId ? profilesById.get(card.assignedAgentId) : agents[0];
  const ownerHuman = card.ownerHumanId ? profilesById.get(card.ownerHumanId) : humans[0];

  const budgetRatio = Math.min(1, card.budgetCapUsd > 0 ? card.spentUsd / card.budgetCapUsd : 0);
  const events = details?.events ?? [];
  const latestEvent = events.length > 0 ? events[events.length - 1] : null;
  const needsHumanInput =
    card.column === 'needs_human' && card.activeGate?.type === 'NEEDS_HUMAN_INPUT';

  const handleSteerSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!steerInput.trim()) return;
    const ok = await onSteer(steerInput.trim());
    if (ok) setSteerInput('');
  };

  const steerPlaceholder = isRunning
    ? `Steer ${assignedAgent?.name ?? 'agent'} live while working...`
    : needsHumanInput
      ? `Reply to ${assignedAgent?.name ?? 'agent'}'s question...`
      : card.column === 'qa_done'
        ? 'Re-open task with follow-up instructions...'
        : card.column === 'needs_human'
          ? 'Request changes or give follow-up feedback...'
          : `Send instructions to ${assignedAgent?.name ?? 'agent'}...`;

  return (
    <aside className="w-full lg:w-[440px] xl:w-[480px] bg-white border-t lg:border-t-0 lg:border-l border-slate-200 flex flex-col shrink-0 overflow-hidden">
      {/* Header */}
      <div className="px-5 pt-4 pb-0 border-b border-slate-200 space-y-3 shrink-0">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums text-slate-500">
              <span className={card.priority === 'P0' ? 'font-semibold text-rose-700' : ''}>
                {card.priority}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                ${card.spentUsd.toFixed(2)} / ${card.budgetCapUsd.toFixed(2)}
              </span>
            </div>
            <h2 className="text-[15px] font-semibold text-slate-900 leading-snug">{card.title}</h2>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {confirmDelete ? (
              <div className="flex items-center gap-1.5 mr-1">
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => {
                    setConfirmDelete(false);
                    onDelete(card.id);
                  }}
                  className="px-2 py-1 text-[11px] font-semibold text-white bg-rose-600 rounded hover:bg-rose-700 cursor-pointer"
                >
                  Delete
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="px-2 py-1 text-[11px] font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => setConfirmDelete(true)}
                className="p-1.5 text-slate-400 hover:text-rose-600 disabled:opacity-40 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 cursor-pointer"
                title="Delete task"
                aria-label="Delete task"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-900 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 cursor-pointer"
              title="Close inspector"
              aria-label="Close inspector"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Assigned Agent & Human Owner Row */}
        <div className="grid grid-cols-2 gap-2.5 text-xs">
          <div className="min-w-0 space-y-1">
            <div className="text-[10px] font-medium text-slate-400 px-1">Agent</div>
            <Select
              ariaLabel="Assigned agent"
              variant="subtle"
              size="sm"
              menuMinWidth={260}
              disabled={isRunning || busyAction !== null || agents.length === 0}
              value={assignedAgent?.id ?? ''}
              onChange={(id) => onAssign(card.id, { assignedAgentId: id })}
              className="w-full"
              options={agents.map((a) => ({
                value: a.id,
                label: a.name,
                meta: a.id,
                description: a.role,
                leading: <ActorAvatar profile={a} size="xs" />,
              }))}
            />
          </div>

          <div className="min-w-0 space-y-1">
            <div className="text-[10px] font-medium text-slate-400 px-1">Owner</div>
            <Select
              ariaLabel="Human owner"
              variant="subtle"
              size="sm"
              align="right"
              menuMinWidth={240}
              disabled={busyAction !== null || humans.length === 0}
              value={ownerHuman?.id ?? ''}
              onChange={(id) => onAssign(card.id, { ownerHumanId: id })}
              className="w-full"
              options={humans.map((h) => ({
                value: h.id,
                label: h.name,
                meta: h.id,
                description: h.role,
                leading: <ActorAvatar profile={h} size="xs" />,
              }))}
            />
          </div>
        </div>

        {/* Next-Action Status Row */}
        <div className="space-y-2">
          {card.column === 'backlog' && !isRunning && (
            <div className="flex items-center justify-between gap-3 py-2 px-3 rounded-lg bg-slate-50 border border-slate-200/80">
              <span className="text-xs text-slate-600 truncate">
                Ready for <strong className="font-semibold text-slate-800">{assignedAgent?.name ?? 'Agent'}</strong> to start.
              </span>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => onLaunch(card.id, false)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Start Agent</span>
              </button>
            </div>
          )}

          {isRunning && (
            <div className="py-2.5 px-3 rounded-lg bg-sky-50/70 border border-sky-200/80 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex items-center gap-2 text-xs font-semibold text-sky-900">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-700" />
                  <span>{assignedAgent?.name ?? 'Agent'} is working</span>
                  <span className="inline-flex items-center gap-1 font-normal text-sky-800/80">
                    <Clock className="w-3 h-3" />
                    <ElapsedTimer startedAt={startedAt} />
                  </span>
                </div>
                <button
                  type="button"
                  disabled={busyAction === 'cancel'}
                  onClick={() => onCancel(card.id)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-rose-700 bg-white border border-rose-200 rounded-md hover:bg-rose-50 disabled:opacity-50 cursor-pointer"
                >
                  <Square className="w-2.5 h-2.5 fill-current" />
                  <span>{busyAction === 'cancel' ? 'Stopping...' : 'Stop'}</span>
                </button>
              </div>
              {latestEvent && (
                <p className="text-[11px] text-sky-900/80 truncate">{latestEvent.summary}</p>
              )}
            </div>
          )}

          {card.column === 'needs_human' && !isRunning && (
            <div className="flex flex-wrap items-center gap-2">
              {!needsHumanInput && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => onApproveMerge(card.id)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
                >
                  <GitMerge className="w-3.5 h-3.5" />
                  <span>{busyAction === 'merge' ? 'Merging...' : 'Approve & Merge'}</span>
                </button>
              )}
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => onLaunch(card.id, true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Re-run</span>
              </button>
              <button
                type="button"
                onClick={() => onChangeDrawerTab('diff')}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer ml-auto"
              >
                <FileDiff className="w-3.5 h-3.5" />
                <span>Review Diff</span>
              </button>
            </div>
          )}
        </div>

        {/* Sub-Tabs */}
        <div className="flex items-center gap-5 pt-1">
          {[
            { id: 'overview' as const, label: 'Overview' },
            { id: 'activity' as const, label: `Activity (${events.length})` },
            { id: 'diff' as const, label: 'Changes & Tests' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => onChangeDrawerTab(t.id)}
              className={`text-xs font-medium pb-2.5 border-b-2 transition-colors cursor-pointer ${
                drawerTab === t.id
                  ? 'border-slate-900 text-slate-900'
                  : 'border-transparent text-slate-500 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto p-5 space-y-5">
        {drawerTab === 'overview' && (
          <>
            {/* Review / Question Callout */}
            {card.column === 'needs_human' && details && (
              <div
                className={`p-3.5 rounded-xl border space-y-2.5 ${
                  needsHumanInput
                    ? 'bg-amber-50/70 border-amber-200'
                    : 'bg-slate-50 border-slate-200'
                }`}
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900">
                    <AlertCircle
                      className={`w-3.5 h-3.5 ${needsHumanInput ? 'text-amber-700' : 'text-slate-600'}`}
                    />
                    <span>{needsHumanInput ? 'Agent needs your reply' : 'Review summary'}</span>
                  </span>
                  {details.artifacts.lastTestPassed === true && (
                    <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Tests passed
                    </span>
                  )}
                  {details.artifacts.lastTestPassed === false && (
                    <span className="inline-flex items-center gap-1 font-medium text-rose-700">
                      <XCircle className="w-3.5 h-3.5" />
                      Tests failed
                    </span>
                  )}
                </div>

                {card.activeGate?.reason && (
                  <p className="text-xs text-slate-700 leading-relaxed">{card.activeGate.reason}</p>
                )}

                {details.artifacts.mutatedSkillDraft && (
                  <div className="p-3 rounded-lg bg-white border border-slate-200 space-y-1.5">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                      <Sparkles className="w-3.5 h-3.5 text-sky-600" />
                      <span>Suggested skill update: {details.artifacts.mutatedSkillDraft.name}</span>
                    </div>
                    <p className="text-xs text-slate-600">
                      {details.artifacts.mutatedSkillDraft.diffNote}
                    </p>
                    {details.artifacts.mutatedSkillDraft.injectionSafe && (
                      <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer pt-0.5">
                        <input
                          type="checkbox"
                          checked={promoteSkill}
                          onChange={(e) => onTogglePromoteSkill(e.target.checked)}
                        />
                        <span>Save this skill update when merging</span>
                      </label>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Merged Confirmation */}
            {details?.artifacts.mergedCommitSha && (
              <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 space-y-1 text-xs">
                <div className="font-semibold text-emerald-900 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Merged into main</span>
                </div>
                <div className="font-mono text-emerald-800">
                  Commit {details.artifacts.mergedCommitSha.slice(0, 7)}
                </div>
              </div>
            )}

            {/* Task Instructions */}
            <section className="space-y-1.5">
              <h3 className="text-xs font-semibold text-slate-900">Instructions</h3>
              <p className="text-xs leading-relaxed text-slate-600 whitespace-pre-wrap">
                {card.description}
              </p>
            </section>

            {/* Sub-Agents (only shown when delegated work exists) */}
            {card.subCards.length > 0 && (
              <section className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-slate-900">Sub-Agents</h3>
                  <span className="text-xs font-mono tabular-nums text-slate-500">
                    {card.subCards.length}
                  </span>
                </div>
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
                  {card.subCards.map((sub) => (
                    <div key={sub.id} className="px-3.5 py-2.5 bg-white text-xs space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-900 truncate">{sub.title}</span>
                        <span className="font-mono text-[11px] text-slate-500 shrink-0 capitalize">
                          {sub.status}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => onOpenBranchInWorkspace(sub.branch)}
                        className="inline-flex items-center gap-1 text-[11px] font-mono text-slate-500 hover:text-slate-900 truncate cursor-pointer"
                      >
                        <GitBranch className="w-3 h-3 shrink-0" />
                        <span className="truncate">{sub.branch}</span>
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Conversation Thread */}
            <section className="space-y-2.5 pt-3 border-t border-slate-100">
              <h3 className="text-xs font-semibold text-slate-900">Conversation</h3>
              {card.comments.length === 0 ? (
                <p className="text-xs text-slate-400">
                  No messages yet. Start {assignedAgent?.name ?? 'the agent'} or write a note below.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {card.comments.map((cmt) => {
                    const speaker = cmt.authorId ? profilesById.get(cmt.authorId) : undefined;
                    const displayName = speaker?.name ?? humanizeAuthor(cmt.author, cmt.role);
                    return (
                      <div
                        key={cmt.id}
                        className={`p-3 rounded-lg border text-xs space-y-1.5 ${
                          cmt.role === 'human'
                            ? 'bg-sky-50/60 border-sky-200/80'
                            : 'bg-slate-50 border-slate-200/70'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                          <span className="inline-flex items-center gap-1.5 min-w-0">
                            <ActorAvatar
                              profile={speaker}
                              fallbackName={displayName}
                              size="xs"
                            />
                            <span className="font-semibold text-slate-800 truncate">
                              {displayName}
                            </span>
                            {speaker && (
                              <span className="font-mono text-[10px] text-slate-400 shrink-0">
                                {speaker.id}
                              </span>
                            )}
                          </span>
                          <span className="font-mono tabular-nums text-slate-400 shrink-0">
                            {new Date(cmt.createdAt).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </div>
                        <p className="text-slate-700 leading-relaxed whitespace-pre-wrap pl-6">
                          {cmt.body}
                        </p>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Collapsible Technical Details */}
            <details className="group pt-3 border-t border-slate-100">
              <summary className="list-none flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-800 cursor-pointer select-none">
                <ChevronRight className="w-3.5 h-3.5 transition-transform group-open:rotate-90" />
                <span>Technical details</span>
              </summary>
              <div className="mt-3 space-y-3 p-3.5 rounded-lg bg-slate-50 border border-slate-200/80 text-xs">
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500">
                    <span>Spend Cap</span>
                    <span>
                      ${card.spentUsd.toFixed(2)} / ${card.budgetCapUsd.toFixed(2)}
                    </span>
                  </div>
                  <div className="h-1.5 w-full bg-slate-200/80 rounded-full overflow-hidden">
                    <div
                      className={`h-full transition-all ${
                        budgetRatio > 0.85 ? 'bg-amber-600' : 'bg-slate-800'
                      }`}
                      style={{
                        width: `${Math.max(budgetRatio * 100, card.spentUsd > 0 ? 3 : 0)}%`,
                      }}
                    />
                  </div>
                </div>

                <dl className="grid grid-cols-[88px_1fr] gap-y-1.5 text-[11px]">
                  <dt className="text-slate-500">Agent ID</dt>
                  <dd className="font-mono text-slate-800 truncate">
                    {assignedAgent?.id ?? 'agt-atlas'}
                  </dd>
                  <dt className="text-slate-500">Owner ID</dt>
                  <dd className="font-mono text-slate-800 truncate">
                    {ownerHuman?.id ?? 'hum-priya'}
                  </dd>
                  <dt className="text-slate-500">Branch</dt>
                  <dd className="font-mono text-slate-800 truncate">
                    <button
                      type="button"
                      onClick={() => onOpenBranchInWorkspace(card.branch)}
                      className="inline-flex items-center gap-1 hover:underline cursor-pointer truncate max-w-full"
                    >
                      <span className="truncate">{card.branch}</span>
                      <ArrowUpRight className="w-3 h-3 shrink-0" />
                    </button>
                  </dd>
                  <dt className="text-slate-500">Session</dt>
                  <dd className="font-mono text-slate-700 truncate">{card.rootSessionId}</dd>
                  <dt className="text-slate-500">Limits</dt>
                  <dd className="font-mono tabular-nums text-slate-700">
                    Depth {card.maxDepth} · Max {card.maxActiveReplicas} parallel
                  </dd>
                  {card.auditLogUri && (
                    <>
                      <dt className="text-slate-500">Audit Log</dt>
                      <dd className="font-mono text-slate-700 truncate">{card.auditLogUri}</dd>
                    </>
                  )}
                </dl>
              </div>
            </details>
          </>
        )}

        {drawerTab === 'activity' && (
          <ActivityTimeline
            events={events}
            profilesById={profilesById}
            isRunning={isRunning}
          />
        )}

        {drawerTab === 'diff' && (
          <DiffAndTestsPanel
            branch={card.branch}
            artifacts={details?.artifacts}
            onOpenBranchInWorkspace={onOpenBranchInWorkspace}
          />
        )}
      </div>

      {/* Persistent Steering & Reply Composer */}
      <div className="p-3.5 border-t border-slate-200 bg-slate-50/70 shrink-0">
        <form onSubmit={handleSteerSubmit} className="flex items-center gap-2">
          {activeHuman && <ActorAvatar profile={activeHuman} size="sm" />}
          <input
            type="text"
            value={steerInput}
            onChange={(e) => setSteerInput(e.target.value)}
            placeholder={steerPlaceholder}
            className="flex-1 px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20"
          />
          <button
            type="submit"
            disabled={busyAction !== null || !steerInput.trim()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{isRunning ? 'Steer' : card.column === 'qa_done' ? 'Re-open' : 'Send'}</span>
          </button>
        </form>
      </div>
    </aside>
  );
};

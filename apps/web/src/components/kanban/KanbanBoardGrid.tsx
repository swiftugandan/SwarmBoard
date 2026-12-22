import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  GitBranch,
  Loader2,
  MessageSquare,
  Play,
} from 'lucide-react';
import type { ActorProfile, KanbanCard, KanbanColumnId } from '@swarm/types';
import { ActorAvatar } from '../common/ActorAvatar';
import { ElapsedTimer } from './ElapsedTimer';

interface BoardLaneDef {
  id: 'backlog' | 'in_progress' | 'needs_human' | 'qa_done';
  label: string;
  matches: (column: KanbanColumnId) => boolean;
  emptyHint: string;
}

const BOARD_LANES: BoardLaneDef[] = [
  {
    id: 'backlog',
    label: 'Backlog',
    matches: (col) => col === 'backlog',
    emptyHint: 'No queued tasks',
  },
  {
    id: 'in_progress',
    label: 'In Progress',
    matches: (col) => col === 'contract_gate' || col === 'in_progress',
    emptyHint: 'No agents working',
  },
  {
    id: 'needs_human',
    label: 'Needs Review',
    matches: (col) => col === 'needs_human',
    emptyHint: 'Nothing waiting for review',
  },
  {
    id: 'qa_done',
    label: 'Done',
    matches: (col) => col === 'qa_done',
    emptyHint: 'No merged tasks yet',
  },
];

interface KanbanBoardGridProps {
  cards: KanbanCard[];
  totalCardCount: number;
  loading?: boolean;
  profilesById: Map<string, ActorProfile>;
  selectedCardId: string | null;
  inspectorOpen: boolean;
  runningIds: Set<string>;
  runningStartedAt: Record<string, number>;
  busyAction: string | null;
  onSelectCard: (cardId: string) => void;
  onQuickStart: (cardId: string) => void;
  onClearFilters: () => void;
}

export const KanbanBoardGrid: React.FC<KanbanBoardGridProps> = ({
  cards,
  totalCardCount,
  loading = false,
  profilesById,
  selectedCardId,
  inspectorOpen,
  runningIds,
  runningStartedAt,
  busyAction,
  onSelectCard,
  onQuickStart,
  onClearFilters,
}) => {
  const isFilteredEmpty = !loading && totalCardCount > 0 && cards.length === 0;

  return (
    <div className="flex-1 overflow-y-auto p-5 sm:p-6">
      {isFilteredEmpty ? (
        <div className="max-w-md mx-auto mt-16 p-6 bg-white border border-slate-200 rounded-xl text-center space-y-3">
          <p className="text-sm font-medium text-slate-900">No tasks match your current filters</p>
          <p className="text-xs text-slate-500">
            Try clearing the search query or switching back to all priorities.
          </p>
          <button
            type="button"
            onClick={onClearFilters}
            className="inline-flex items-center px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 cursor-pointer"
          >
            Clear Filters
          </button>
        </div>
      ) : (
        <div
          className={`grid gap-4 items-start ${
            inspectorOpen
              ? 'grid-cols-1 md:grid-cols-2 2xl:grid-cols-4'
              : 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-4'
          }`}
        >
          {BOARD_LANES.map((lane) => {
            const laneCards = cards.filter((c) => lane.matches(c.column));
            return (
              <section key={lane.id} className="flex flex-col gap-2.5 min-w-0">
                <div className="flex items-center justify-between px-1 pb-1.5 border-b border-slate-200/90">
                  <h2 className="text-xs font-semibold text-slate-800 tracking-tight">
                    {lane.label}
                  </h2>
                  <span className="text-xs font-mono tabular-nums text-slate-400">
                    {laneCards.length}
                  </span>
                </div>

                <div className="space-y-2.5">
                  {loading && (
                    <div className="space-y-2.5">
                      {[0, 1].map((idx) => (
                        <div
                          key={idx}
                          className="p-3.5 rounded-xl border border-slate-200 bg-white space-y-2.5 animate-pulse"
                        >
                          <div className="flex justify-between">
                            <div className="h-3 w-8 bg-slate-200 rounded" />
                            <div className="h-3 w-16 bg-slate-100 rounded" />
                          </div>
                          <div className="h-4 w-4/5 bg-slate-200 rounded" />
                          <div className="h-3 w-1/3 bg-slate-100 rounded" />
                        </div>
                      ))}
                    </div>
                  )}

                  {!loading &&
                    laneCards.map((card) => {
                      const isSelected = card.id === selectedCardId && inspectorOpen;
                      const isRunning = runningIds.has(card.id);
                      const needsQuestion =
                        card.column === 'needs_human' &&
                        card.activeGate?.type === 'NEEDS_HUMAN_INPUT';
                      const assignedAgent = card.assignedAgentId
                        ? profilesById.get(card.assignedAgentId)
                        : undefined;
                      const ownerHuman = card.ownerHumanId
                        ? profilesById.get(card.ownerHumanId)
                        : undefined;

                      return (
                        <div
                          key={card.id}
                          role="button"
                          tabIndex={0}
                          onClick={() => onSelectCard(card.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onSelectCard(card.id);
                            }
                          }}
                          className={`w-full text-left p-3.5 rounded-xl border transition-colors cursor-pointer space-y-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 ${
                            isSelected
                              ? 'bg-white border-slate-900 ring-1 ring-slate-900/10'
                              : 'bg-white border-slate-200 hover:border-slate-300'
                          }`}
                        >
                          {/* Priority & Spend Row */}
                          <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
                            <span
                              className={
                                card.priority === 'P0'
                                  ? 'font-semibold text-rose-700'
                                  : card.priority === 'P1'
                                    ? 'font-medium text-slate-600'
                                    : 'text-slate-400'
                              }
                            >
                              {card.priority}
                            </span>
                            <span className="text-slate-400">
                              ${card.spentUsd.toFixed(2)} / ${card.budgetCapUsd.toFixed(2)}
                            </span>
                          </div>

                          {/* Title */}
                          <div className="text-[13px] font-semibold text-slate-900 leading-snug line-clamp-2">
                            {card.title}
                          </div>

                          {/* Assignee & Owner Row + Action/Status */}
                          <div className="flex items-center justify-between gap-2 pt-0.5">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <div className="flex items-center -space-x-1.5 shrink-0">
                                {assignedAgent && <ActorAvatar profile={assignedAgent} size="xs" />}
                                {ownerHuman && <ActorAvatar profile={ownerHuman} size="xs" />}
                              </div>
                              <span className="text-[11px] text-slate-600 truncate">
                                {assignedAgent?.name ?? 'Agent'}
                              </span>
                            </div>

                            {isRunning && (
                              <span className="inline-flex items-center gap-1.5 text-[11px] text-sky-700 font-medium shrink-0">
                                <Loader2 className="w-3 h-3 animate-spin" />
                                <ElapsedTimer startedAt={runningStartedAt[card.id]} />
                              </span>
                            )}

                            {!isRunning && card.column === 'backlog' && (
                              <button
                                type="button"
                                disabled={busyAction !== null}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onQuickStart(card.id);
                                }}
                                className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold text-slate-800 bg-slate-100 hover:bg-slate-900 hover:text-white rounded-md transition-colors disabled:opacity-40 shrink-0 cursor-pointer"
                              >
                                <Play className="w-3 h-3" />
                                <span>Start</span>
                              </button>
                            )}

                            {!isRunning && card.column === 'needs_human' && (
                              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 shrink-0">
                                <AlertCircle className="w-3.5 h-3.5" />
                                <span>{needsQuestion ? 'Reply' : 'Review'}</span>
                                {card.comments.length > 0 && (
                                  <span className="inline-flex items-center gap-0.5 font-mono tabular-nums text-slate-400 ml-1">
                                    <MessageSquare className="w-3 h-3" />
                                    {card.comments.length}
                                  </span>
                                )}
                              </span>
                            )}

                            {card.column === 'qa_done' && (
                              <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700 font-medium shrink-0">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>Merged</span>
                                {card.subCards.length > 0 && (
                                  <span className="inline-flex items-center gap-0.5 font-mono tabular-nums text-slate-400 ml-1">
                                    <GitBranch className="w-3 h-3" />
                                    {card.subCards.length}
                                  </span>
                                )}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}

                  {!loading && laneCards.length === 0 && (
                    <div className="px-3 py-6 rounded-xl border border-dashed border-slate-200/90 text-center text-xs text-slate-400">
                      {lane.emptyHint}
                    </div>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
};

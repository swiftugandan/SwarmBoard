import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, Search, X } from 'lucide-react';
import type { ActorProfile, KanbanCard, WorkspaceSettings } from '@swarm/types';
import {
  ApiError,
  approveMergeCard,
  assignCard,
  cancelCard,
  createCard,
  deleteCard,
  fetchBoard,
  fetchCardDetails,
  rerunCard,
  startCard,
  steerCard,
  type BoardResponse,
  type CardDetailResponse,
} from '../lib/api';
import { ActorAvatar } from './common/ActorAvatar';
import { Select } from './common/Select';
import { CardInspectorDrawer } from './kanban/CardInspectorDrawer';
import { CreateTaskModal, type CreateTaskFormValues } from './kanban/CreateTaskModal';
import { KanbanBoardGrid } from './kanban/KanbanBoardGrid';

interface KanbanWorkbenchProps {
  showCreateModal: boolean;
  onCloseCreateModal: () => void;
  refreshSignal: number;
  settings: WorkspaceSettings | null;
  profiles: ActorProfile[];
  activeHumanId: string;
  onChangeActiveHuman: (humanId: string) => void;
  onOpenBranchInWorkspace: (branch: string) => void;
}

export const KanbanWorkbench: React.FC<KanbanWorkbenchProps> = ({
  showCreateModal,
  onCloseCreateModal,
  refreshSignal,
  settings,
  profiles,
  activeHumanId,
  onChangeActiveHuman,
  onOpenBranchInWorkspace,
}) => {
  const [board, setBoard] = useState<BoardResponse | null>(null);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [details, setDetails] = useState<CardDetailResponse | null>(null);
  const [drawerTab, setDrawerTab] = useState<'overview' | 'activity' | 'diff'>('overview');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [promoteSkill, setPromoteSkill] = useState<boolean>(
    settings?.autoPromoteSafeSkills ?? false
  );

  // Search & Priority Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [priorityFilter, setPriorityFilter] = useState<'ALL' | 'P0' | 'P1' | 'P2'>('ALL');

  const profilesById = useMemo(
    () => new Map(profiles.map((p) => [p.id, p])),
    [profiles]
  );
  const humans = useMemo(() => profiles.filter((p) => p.kind === 'human'), [profiles]);
  const agents = useMemo(() => profiles.filter((p) => p.kind === 'agent'), [profiles]);
  const activeHuman = profilesById.get(activeHumanId) ?? humans[0] ?? null;

  useEffect(() => {
    if (settings) {
      setPromoteSkill(settings.autoPromoteSafeSkills);
    }
  }, [settings?.autoPromoteSafeSkills]);

  const loadBoard = useCallback(async () => {
    try {
      const data = await fetchBoard();
      setBoard(data);
      setSelectedCardId((prev) => {
        if (prev && data.cards.some((c) => c.id === prev)) return prev;
        return data.cards[0]?.id ?? null;
      });
    } catch {
      // ignore transient network error during reconnect
    }
  }, []);

  const loadDetails = useCallback(async (cardId: string) => {
    try {
      const data = await fetchCardDetails(cardId);
      setDetails(data);
    } catch {
      // ignore if card was deleted
    }
  }, []);

  useEffect(() => {
    loadBoard();
  }, [loadBoard, refreshSignal]);

  useEffect(() => {
    if (selectedCardId && inspectorOpen) {
      loadDetails(selectedCardId);
    }
  }, [selectedCardId, inspectorOpen, refreshSignal, loadDetails]);

  useEffect(() => {
    if (!inspectorOpen || showCreateModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (e.key === 'Escape' && !isEditable) {
        setInspectorOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inspectorOpen, showCreateModal]);

  const cards = board?.cards ?? [];
  const runningIds = useMemo(() => new Set(board?.runningCardIds ?? []), [board?.runningCardIds]);
  const runningStartedAt = board?.runningStartedAt ?? {};

  const filteredCards = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return cards.filter((c) => {
      if (priorityFilter !== 'ALL' && c.priority !== priorityFilter) return false;
      if (!q) return true;
      const assigned = c.assignedAgentId ? profilesById.get(c.assignedAgentId) : undefined;
      const owner = c.ownerHumanId ? profilesById.get(c.ownerHumanId) : undefined;
      return (
        c.title.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q) ||
        c.branch.toLowerCase().includes(q) ||
        (assigned?.name.toLowerCase().includes(q) ?? false) ||
        (assigned?.id.toLowerCase().includes(q) ?? false) ||
        (owner?.name.toLowerCase().includes(q) ?? false) ||
        (owner?.id.toLowerCase().includes(q) ?? false)
      );
    });
  }, [cards, searchQuery, priorityFilter, profilesById]);

  const selectedCard: KanbanCard | null =
    cards.find((c) => c.id === selectedCardId) ?? null;
  const selectedIsRunning = selectedCard ? runningIds.has(selectedCard.id) : false;

  const workingCount = board?.runningCardIds.length ?? 0;
  const reviewCount = useMemo(
    () => cards.filter((c) => c.column === 'needs_human').length,
    [cards]
  );

  const handleSelectCard = (cardId: string) => {
    setSelectedCardId(cardId);
    setInspectorOpen(true);
    setErrorBanner(null);
  };

  const handleAssign = async (
    cardId: string,
    patch: { assignedAgentId?: string; ownerHumanId?: string }
  ) => {
    setBusyAction('assign');
    setErrorBanner(null);
    try {
      await assignCard(cardId, patch);
      await loadBoard();
      await loadDetails(cardId);
    } catch (err) {
      setErrorBanner(err instanceof ApiError ? err.message : 'Failed to update assignment');
    } finally {
      setBusyAction(null);
    }
  };

  const handleLaunch = async (cardId: string, isRerun = false) => {
    setBusyAction('launch');
    setErrorBanner(null);
    try {
      if (isRerun) {
        await rerunCard(cardId);
      } else {
        await startCard(cardId);
      }
      setSelectedCardId(cardId);
      setInspectorOpen(true);
      setDrawerTab('activity');
      await loadBoard();
      await loadDetails(cardId);
    } catch (err) {
      setErrorBanner(err instanceof ApiError ? err.message : 'Failed to start agent');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancel = async (cardId: string) => {
    setBusyAction('cancel');
    setErrorBanner(null);
    try {
      await cancelCard(cardId);
      await loadBoard();
      await loadDetails(cardId);
    } catch (err) {
      setErrorBanner(err instanceof ApiError ? err.message : 'Failed to stop agent');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSteer = async (text: string): Promise<boolean> => {
    if (!selectedCard) return false;
    setBusyAction('steer');
    setErrorBanner(null);
    try {
      await steerCard(selectedCard.id, text, activeHuman?.id);
      await loadBoard();
      await loadDetails(selectedCard.id);
      return true;
    } catch (err) {
      setErrorBanner(err instanceof ApiError ? err.message : 'Failed to send message');
      return false;
    } finally {
      setBusyAction(null);
    }
  };

  const handleApproveMerge = async (cardId: string) => {
    setBusyAction('merge');
    setErrorBanner(null);
    try {
      await approveMergeCard(cardId, promoteSkill, activeHuman?.id);
      await loadBoard();
      await loadDetails(cardId);
    } catch (err) {
      setErrorBanner(err instanceof ApiError ? err.message : 'Failed to merge changes');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDelete = async (cardId: string) => {
    setBusyAction('delete');
    setErrorBanner(null);
    try {
      await deleteCard(cardId);
      setDetails(null);
      setInspectorOpen(false);
      await loadBoard();
    } catch (err) {
      setErrorBanner(err instanceof ApiError ? err.message : 'Failed to delete task');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateTask = async (values: CreateTaskFormValues): Promise<boolean> => {
    setBusyAction('create');
    setErrorBanner(null);
    try {
      const data = await createCard(values);
      await loadBoard();
      setSelectedCardId(data.card.id);
      setInspectorOpen(true);
      setDrawerTab(values.startImmediately ? 'activity' : 'overview');
      await loadDetails(data.card.id);
      return true;
    } catch (err) {
      setErrorBanner(err instanceof ApiError ? err.message : 'Failed to create task');
      return false;
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden bg-slate-50">
      {/* Slim Search, Priority, Summary & Active Human Toolbar */}
      <div className="px-5 sm:px-6 py-2.5 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 flex-1 min-w-[220px] max-w-md">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter tasks or agents..."
              className="w-full pl-8 pr-7 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-0.5 bg-slate-100 p-0.5 rounded-lg">
            {(['ALL', 'P0', 'P1', 'P2'] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPriorityFilter(p)}
                className={`px-2 py-1 text-[11px] font-medium rounded-md transition-colors cursor-pointer ${
                  priorityFilter === p
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                {p === 'ALL' ? 'All' : p}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-4 text-xs text-slate-500">
          <div className="hidden sm:flex items-center gap-3 font-mono tabular-nums">
            <span>{cards.length} tasks</span>
            {workingCount > 0 && <span className="text-sky-700 font-medium">{workingCount} working</span>}
            {reviewCount > 0 && (
              <span className="text-amber-700 font-medium">{reviewCount} to review</span>
            )}
          </div>

          {humans.length > 0 && (
            <div className="pl-3 sm:border-l border-slate-200">
              <Select
                ariaLabel="Active human identity"
                variant="subtle"
                size="sm"
                align="right"
                menuMinWidth={240}
                value={activeHuman?.id ?? ''}
                onChange={onChangeActiveHuman}
                options={humans.map((h) => ({
                  value: h.id,
                  label: h.name,
                  meta: h.id,
                  description: h.role,
                  leading: <ActorAvatar profile={h} size="xs" />,
                }))}
              />
            </div>
          )}
        </div>
      </div>

      {errorBanner && (
        <div className="px-6 py-2.5 bg-rose-50 border-b border-rose-200 text-xs text-rose-800 flex items-center justify-between shrink-0">
          <span className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            {errorBanner}
          </span>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            className="text-rose-700 hover:text-rose-900 font-medium cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main Split: 4-Column Board + Closeable Inspector Drawer */}
      <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
        <KanbanBoardGrid
          cards={filteredCards}
          totalCardCount={cards.length}
          loading={board === null}
          profilesById={profilesById}
          selectedCardId={selectedCardId}
          inspectorOpen={inspectorOpen && selectedCard !== null}
          runningIds={runningIds}
          runningStartedAt={runningStartedAt}
          busyAction={busyAction}
          onSelectCard={handleSelectCard}
          onQuickStart={(id) => handleLaunch(id, false)}
          onClearFilters={() => {
            setSearchQuery('');
            setPriorityFilter('ALL');
          }}
        />

        {inspectorOpen && selectedCard && (
          <CardInspectorDrawer
            card={selectedCard}
            details={details?.card.id === selectedCard.id ? details : null}
            profiles={profiles}
            profilesById={profilesById}
            activeHuman={activeHuman}
            isRunning={selectedIsRunning}
            startedAt={runningStartedAt[selectedCard.id] ?? details?.startedAt ?? null}
            drawerTab={drawerTab}
            busyAction={busyAction}
            promoteSkill={promoteSkill}
            onClose={() => setInspectorOpen(false)}
            onChangeDrawerTab={setDrawerTab}
            onTogglePromoteSkill={setPromoteSkill}
            onAssign={handleAssign}
            onLaunch={handleLaunch}
            onCancel={handleCancel}
            onApproveMerge={handleApproveMerge}
            onDelete={handleDelete}
            onSteer={handleSteer}
            onOpenBranchInWorkspace={onOpenBranchInWorkspace}
          />
        )}
      </div>

      <CreateTaskModal
        open={showCreateModal}
        busy={busyAction === 'create'}
        defaults={settings}
        agents={agents}
        activeHumanId={activeHuman?.id ?? ''}
        onClose={onCloseCreateModal}
        onSubmit={handleCreateTask}
      />
    </div>
  );
};

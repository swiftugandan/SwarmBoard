import crypto from 'node:crypto';
import type {
  CardRepository,
  EventBus,
  FxJournalStore,
  GitGateway,
  ObjectStore,
  SandboxPool,
} from '@swarm/ports';
import type {
  AgentActivityEvent,
  CardDetailResponse,
  CardExecutionArtifacts,
  KanbanCard,
} from '@swarm/types';
import type { SkillRegistry } from '@swarm/skills-sdk';
import type { ProfileService } from './ProfileService.ts';

export interface BoardServiceDeps {
  repository: CardRepository & FxJournalStore;
  objectStore: ObjectStore;
  gitGateway: GitGateway;
  sandboxPool: SandboxPool;
  skillRegistry: SkillRegistry;
  eventBus: EventBus;
  profileService?: ProfileService;
  seedStarterCards?: boolean;
}

export interface RunningStateHooks {
  isCardRunning: (cardId: string) => boolean;
  getStartedAt: (cardId: string) => number | null;
  cancelCard: (cardId: string) => boolean;
}

/**
 * BoardService owns Kanban task persistence, startup recovery, activity timelines,
 * artifact retrieval, human merge/promotion approvals, and full cascade cleanup on delete.
 */
export class BoardService {
  private readonly repo: CardRepository & FxJournalStore;
  private readonly s3: ObjectStore;
  private readonly git: GitGateway;
  private readonly sandboxes: SandboxPool;
  private readonly skills: SkillRegistry;
  private readonly eventBus: EventBus;
  private readonly profiles?: ProfileService;
  private cards = new Map<string, KanbanCard>();
  private runningHooks: RunningStateHooks = {
    isCardRunning: () => false,
    getStartedAt: () => null,
    cancelCard: () => false,
  };

  constructor(deps: BoardServiceDeps) {
    this.repo = deps.repository;
    this.s3 = deps.objectStore;
    this.git = deps.gitGateway;
    this.sandboxes = deps.sandboxPool;
    this.skills = deps.skillRegistry;
    this.eventBus = deps.eventBus;
    this.profiles = deps.profileService;

    this.loadAndRecoverCards(deps.seedStarterCards ?? true);
  }

  bindRunningHooks(hooks: RunningStateHooks): void {
    this.runningHooks = hooks;
  }

  private loadAndRecoverCards(seedStarterCards: boolean): void {
    const stored = this.repo.loadAllCards();
    const defaultAgentId = this.profiles?.getDefaultAgent().id ?? 'agt-atlas';
    const defaultHumanId = this.profiles?.getDefaultHuman().id ?? 'hum-priya';

    for (const card of stored) {
      let dirty = false;
      if (!card.assignedAgentId || (this.profiles && this.profiles.get(card.assignedAgentId)?.kind !== 'agent')) {
        card.assignedAgentId = defaultAgentId;
        dirty = true;
      }
      if (!card.ownerHumanId || (this.profiles && this.profiles.get(card.ownerHumanId)?.kind !== 'human')) {
        card.ownerHumanId = defaultHumanId;
        dirty = true;
      }
      if (card.column === 'in_progress' || card.column === 'contract_gate') {
        card.column = 'needs_human';
        card.activeGate = {
          type: 'NEEDS_TOOL_APPROVAL',
          reason:
            'The control-plane server restarted while this agent was executing. Review progress or click Re-run / Steer to continue.',
          requestedAt: Date.now(),
        };
        card.updatedAt = Date.now();
        dirty = true;
      }
      if (dirty) {
        this.repo.saveCard(card);
      }
      this.cards.set(card.id, card);
    }

    if (this.cards.size === 0 && seedStarterCards) {
      this.seedInitialTasks();
    }
  }

  private seedInitialTasks(): void {
    const defaultSha = this.skills.getDefaultSkillSha();
    this.createCard({
      title: 'Fix sliding-window rate limiter refill bug',
      description:
        'src/rateLimiter.mjs resets token counts cleanly on boundary windows, which causes burst leaks when partial windows expire. Inspect src/rateLimiter.mjs and tests/core.test.mjs, fix the bug using monotonic elapsed refill math, add edge-case unit tests, and ensure all tests pass.',
      priority: 'P0',
      assignedAgentId: 'agt-atlas',
      ownerHumanId: 'hum-priya',
      budgetCapUsd: 2.5,
      maxDepth: 2,
      skillSha: defaultSha,
    });
    this.createCard({
      title: 'Add HMAC webhook signature verification to auth utility',
      description:
        'Add a timing-safe verifyWebhookSignature(payload, signature, secret) helper in src/auth.mjs using Node crypto.timingSafeEqual, plus thorough unit tests in tests/core.test.mjs verifying valid signatures, tampered payloads, and mismatched lengths.',
      priority: 'P1',
      assignedAgentId: 'agt-nova',
      ownerHumanId: 'hum-elena',
      budgetCapUsd: 2.5,
      maxDepth: 2,
      skillSha: defaultSha,
    });
    this.createCard({
      title: 'Add burst-safe sliding window & mutate code-review skill',
      description:
        'Add a SlidingWindowRateLimiter class alongside FixedWindowRateLimiter in src/rateLimiter.mjs with unit tests in tests/core.test.mjs, and propose a concise code-review skill refinement for boundary timestamp validation.',
      priority: 'P2',
      assignedAgentId: 'agt-veritas',
      ownerHumanId: 'hum-priya',
      budgetCapUsd: 3.0,
      maxDepth: 2,
      skillSha: defaultSha,
    });
  }

  listCards(): KanbanCard[] {
    return Array.from(this.cards.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  getCard(cardId: string): KanbanCard | undefined {
    return this.cards.get(cardId);
  }

  saveCard(card: KanbanCard, emitUpdate = true): KanbanCard {
    card.updatedAt = Date.now();
    this.cards.set(card.id, card);
    this.repo.saveCard(card);
    if (emitUpdate) {
      this.eventBus.emit({
        type: 'board_updated',
        cardId: card.id,
        card,
        running: this.runningHooks.isCardRunning(card.id),
        startedAt: this.runningHooks.getStartedAt(card.id),
      });
    }
    return card;
  }

  createCard(params: {
    id?: string;
    title: string;
    description: string;
    priority?: 'P0' | 'P1' | 'P2';
    assignedAgentId?: string;
    ownerHumanId?: string;
    budgetCapUsd?: number;
    maxDepth?: number;
    maxActiveReplicas?: number;
    skillSha?: string;
  }): KanbanCard {
    const id = params.id ?? `card-${crypto.randomBytes(3).toString('hex')}`;
    const wfId = `wf-${id}`;
    const resolvedAgent =
      this.profiles?.get(params.assignedAgentId)?.kind === 'agent'
        ? params.assignedAgentId
        : this.profiles?.getDefaultAgent().id ?? 'agt-atlas';
    const resolvedHuman =
      this.profiles?.get(params.ownerHumanId)?.kind === 'human'
        ? params.ownerHumanId
        : this.profiles?.getDefaultHuman().id ?? 'hum-priya';

    const card: KanbanCard = {
      id,
      title: params.title.trim(),
      description: params.description.trim(),
      column: 'backlog',
      priority: params.priority ?? 'P1',
      assignedAgentId: resolvedAgent,
      ownerHumanId: resolvedHuman,
      rootWorkflowId: wfId,
      rootSessionId: `${id}-gen0`,
      skillSha: params.skillSha ?? this.skills.getDefaultSkillSha(),
      branch: `agent/${wfId}/main`,
      budgetCapUsd: Math.max(0.1, Math.min(50, params.budgetCapUsd ?? 3.0)),
      spentUsd: 0,
      maxDepth: Math.max(0, Math.min(3, params.maxDepth ?? 2)),
      maxActiveReplicas: Math.max(1, Math.min(8, params.maxActiveReplicas ?? 4)),
      subCards: [],
      comments: [],
      activeGate: null,
      prUrl: null,
      auditLogUri: null,
      updatedAt: Date.now(),
    };

    this.cards.set(card.id, card);
    this.repo.saveCard(card);
    const ownerProfile = this.profiles?.get(resolvedHuman);
    this.recordActivity(
      card.id,
      card.rootSessionId,
      ownerProfile?.name ?? 'System',
      'status',
      `Task created on branch ${card.branch}`,
      undefined,
      ownerProfile?.id
    );
    this.eventBus.emit({
      type: 'board_updated',
      cardId: card.id,
      card,
      running: false,
      startedAt: null,
    });
    return card;
  }

  assignCard(
    cardId: string,
    params: { assignedAgentId?: string; ownerHumanId?: string }
  ): KanbanCard {
    const card = this.cards.get(cardId);
    if (!card) throw new Error(`Card not found: ${cardId}`);

    if (params.assignedAgentId !== undefined) {
      if (this.runningHooks.isCardRunning(cardId)) {
        throw new Error('Cannot reassign agent while task is actively running.');
      }
      const agent = this.profiles?.get(params.assignedAgentId);
      if (!agent || agent.kind !== 'agent') {
        throw new Error(`Invalid agent profile ID: ${params.assignedAgentId}`);
      }
      card.assignedAgentId = agent.id;
    }

    if (params.ownerHumanId !== undefined) {
      const human = this.profiles?.get(params.ownerHumanId);
      if (!human || human.kind !== 'human') {
        throw new Error(`Invalid human profile ID: ${params.ownerHumanId}`);
      }
      card.ownerHumanId = human.id;
    }

    return this.saveCard(card, true);
  }

  reassignDeletedProfile(deletedId: string): number {
    const fallbackAgentId = this.profiles?.getDefaultAgent().id ?? 'agt-atlas';
    const fallbackHumanId = this.profiles?.getDefaultHuman().id ?? 'hum-priya';
    let updatedCount = 0;

    for (const card of this.cards.values()) {
      let dirty = false;
      if (card.assignedAgentId === deletedId) {
        card.assignedAgentId = fallbackAgentId;
        dirty = true;
      }
      if (card.ownerHumanId === deletedId) {
        card.ownerHumanId = fallbackHumanId;
        dirty = true;
      }
      if (dirty) {
        this.saveCard(card, true);
        updatedCount += 1;
      }
    }
    return updatedCount;
  }

  recordActivity(
    cardId: string,
    sessionId: string,
    agentLabel: string,
    kind: AgentActivityEvent['kind'],
    summary: string,
    detail?: string,
    actorId?: string
  ): AgentActivityEvent {
    const evt: AgentActivityEvent = {
      id: `evt-${crypto.randomBytes(4).toString('hex')}`,
      cardId,
      sessionId,
      agentLabel,
      actorId,
      kind,
      summary,
      detail,
      timestamp: Date.now(),
    };
    this.repo.appendEvent(evt);
    this.eventBus.emit({
      type: 'card_event',
      cardId,
      event: evt,
    });
    return evt;
  }

  getArtifacts(cardId: string): CardExecutionArtifacts {
    return this.repo.getArtifacts(cardId);
  }

  saveArtifacts(artifacts: CardExecutionArtifacts): void {
    this.repo.saveArtifacts(artifacts);
  }

  getCardDetails(cardId: string): CardDetailResponse | null {
    const card = this.cards.get(cardId);
    if (!card) return null;

    const artifacts = this.repo.getArtifacts(cardId);

    // Refresh unified diff dynamically from active sandbox or pushed agent branch
    if (artifacts.activeSandboxId) {
      const vm = this.sandboxes.getInstance(artifacts.activeSandboxId);
      if (vm?.diskDir) {
        const liveDiff = this.git.getUnifiedDiff({ sandboxDir: vm.diskDir });
        if (liveDiff) artifacts.unifiedDiff = liveDiff;
      }
    } else if (!artifacts.mergedCommitSha && this.git.listBranches().includes(card.branch)) {
      const branchDiff = this.git.getUnifiedDiff({ branch: card.branch });
      if (branchDiff) artifacts.unifiedDiff = branchDiff;
    }

    return {
      card,
      running: this.runningHooks.isCardRunning(cardId),
      startedAt: this.runningHooks.getStartedAt(cardId),
      artifacts,
      events: this.repo.getCardEvents(cardId, 200),
    };
  }

  async approveAndMergeCard(
    cardId: string,
    options?: { promoteMutatedSkill?: boolean; actorId?: string }
  ): Promise<{ card: KanbanCard; merge: { merged: boolean; sha: string; message: string } }> {
    const card = this.cards.get(cardId);
    if (!card) throw new Error(`Card not found: ${cardId}`);
    if (this.runningHooks.isCardRunning(cardId)) {
      throw new Error('Cannot merge while agent is actively running. Stop or wait for completion first.');
    }

    const requestedReviewer = this.profiles?.get(options?.actorId);
    const ownerReviewer = this.profiles?.get(card.ownerHumanId);
    const reviewer =
      (requestedReviewer?.kind === 'human' ? requestedReviewer : undefined) ??
      (ownerReviewer?.kind === 'human' ? ownerReviewer : undefined) ??
      this.profiles?.getDefaultHuman();
    const reviewerLabel = reviewer?.name ?? 'Human Reviewer';
    const reviewerId = reviewer?.id;

    const artifacts = this.repo.getArtifacts(cardId);
    let merge = { merged: false, sha: '', message: 'No agent branch changes to merge' };

    if (this.git.listBranches().includes(card.branch)) {
      merge = await this.git.mergeAgentBranchIntoMain(card.branch, card.title);
      artifacts.mergedCommitSha = merge.sha;
      this.recordActivity(
        card.id,
        card.rootSessionId,
        reviewerLabel,
        'git_commit',
        `Merged ${card.branch} → main (${merge.sha.slice(0, 7)})`,
        merge.message,
        reviewerId
      );
      this.eventBus.emit({ type: 'repo_updated' });
    }

    if (options?.promoteMutatedSkill && artifacts.mutatedSkillDraft?.injectionSafe) {
      const draft = artifacts.mutatedSkillDraft;
      const promoted = this.skills.promoteMarkdown(draft.name, draft.markdown);
      draft.promoted = true;
      card.skillSha = promoted.skill.sha;
      this.recordActivity(
        card.id,
        card.rootSessionId,
        reviewerLabel,
        'skill_mutation',
        `Promoted skill ${draft.name} v${draft.version} (${promoted.skill.sha}) to .skills/main`,
        promoted.promotedPath,
        reviewerId
      );
      this.eventBus.emit({ type: 'skills_updated' });
    }

    // Archive structured JSONL audit log to S3
    const events = this.repo.getCardEvents(cardId, 500);
    const jsonl = events.map((e) => JSON.stringify(e)).join('\n');
    const auditKey = `audit/${card.rootSessionId}.jsonl`;
    this.s3.putObject(auditKey, jsonl || '{"empty":true}', { contentType: 'application/x-ndjson' });

    card.auditLogUri = `s3://agent-artifacts/${auditKey}`;
    card.column = 'qa_done';
    card.activeGate = null;
    card.prUrl = merge.sha ? `local-git://main/${merge.sha.slice(0, 7)}` : `local-git://main`;

    // Release active sandbox cleanly
    if (artifacts.activeSandboxId) {
      this.sandboxes.release(artifacts.activeSandboxId);
      artifacts.activeSandboxId = null;
    }

    this.repo.saveArtifacts(artifacts);
    this.saveCard(card, true);

    return { card, merge };
  }

  async deleteCard(cardId: string): Promise<boolean> {
    const card = this.cards.get(cardId);
    if (!card) return false;

    this.runningHooks.cancelCard(cardId);

    const artifacts = this.repo.getArtifacts(cardId);
    if (artifacts.activeSandboxId) {
      this.sandboxes.release(artifacts.activeSandboxId);
    }

    // Delete durable libfx session journals for root & sub-cards
    this.repo.deleteSessionJournal(card.rootSessionId);
    for (const sub of card.subCards) {
      this.repo.deleteSessionJournal(sub.sessionId);
    }

    // Prune orphan agent branches associated with this workflow
    const branchPrefix = `agent/${card.rootWorkflowId}/`;
    const matchingBranches = this.git.listBranches().filter((b) => b.startsWith(branchPrefix));
    for (const b of matchingBranches) {
      await this.git.deleteBranch(b);
    }

    this.cards.delete(cardId);
    this.repo.deleteCard(cardId);
    this.eventBus.emit({ type: 'card_deleted', cardId });
    if (matchingBranches.length > 0) {
      this.eventBus.emit({ type: 'repo_updated' });
    }
    return true;
  }
}

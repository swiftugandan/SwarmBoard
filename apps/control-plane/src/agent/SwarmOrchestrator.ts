import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  BudgetExceededError,
  checkSpawnBounds,
  type GrantPolicyRegistry,
  type HierarchicalBudgetLedger,
} from '@swarm/governance';
import type { ObservabilityHub } from '@swarm/observability';
import type {
  AgentRuntimePort,
  GitGateway,
  SandboxPool,
  ToolExecutionContext,
} from '@swarm/ports';
import type { SkillRegistry } from '@swarm/skills-sdk';
import type { ActorProfile, KanbanCard, KanbanSubCard, TenantContext, WorkspaceSettings } from '@swarm/types';
import type { BoardService } from '../services/BoardService.ts';
import type { ProfileService } from '../services/ProfileService.ts';
import { createWorkspaceToolRegistry, type SubAgentDelegationRequest } from './createWorkspaceTools.ts';

interface ActiveRunHandle {
  cardId: string;
  controller: AbortController;
  startedAt: number;
  steer: (text: string, steerId?: string) => Promise<void>;
  cancel: () => void;
}

export interface SwarmOrchestratorDeps {
  workspaceRoot: string;
  boardService: BoardService;
  agentRuntime: AgentRuntimePort;
  sandboxPool: SandboxPool;
  gitGateway: GitGateway;
  skillRegistry: SkillRegistry;
  grantRegistry: GrantPolicyRegistry;
  budgetLedger: HierarchicalBudgetLedger;
  obs: ObservabilityHub;
  tenant?: TenantContext;
  profileService?: ProfileService;
  getSettings?: () => WorkspaceSettings;
}

/**
 * SwarmOrchestrator — Unified control-plane execution engine powered by `@swarm/fx-runtime` (libfx).
 * - Uses one AgentRuntimePort for BOTH root Coordinators (`gen:0`) and child Replicas/Mutants (`gen:1`)
 * - Streams tool calls, thoughts, and status transitions directly into BoardService & ControlPlaneEventBus
 * - Enforces live hierarchical USD budget caps via BudgetExceededError mid-turn cancellation
 * - Uses native libfx `turn.steer()` for mid-flight human steering without restart loops
 * - Enforces monotonic capability attenuation (`ToolRegistry.attenuate` + `GrantPolicyRegistry`) on sub-agents
 */
export class SwarmOrchestrator {
  private readonly workspaceRoot: string;
  private readonly board: BoardService;
  private readonly runtime: AgentRuntimePort;
  private readonly sandboxes: SandboxPool;
  private readonly git: GitGateway;
  private readonly skills: SkillRegistry;
  private readonly grants: GrantPolicyRegistry;
  private readonly budget: HierarchicalBudgetLedger;
  private readonly obs: ObservabilityHub;
  private readonly tenant: TenantContext;
  private readonly profiles?: ProfileService;
  private readonly getSettings?: () => WorkspaceSettings;
  private readonly rootToolRegistry;
  private readonly activeRuns = new Map<string, ActiveRunHandle>();

  constructor(deps: SwarmOrchestratorDeps) {
    this.workspaceRoot = deps.workspaceRoot;
    this.board = deps.boardService;
    this.runtime = deps.agentRuntime;
    this.sandboxes = deps.sandboxPool;
    this.git = deps.gitGateway;
    this.skills = deps.skillRegistry;
    this.grants = deps.grantRegistry;
    this.budget = deps.budgetLedger;
    this.obs = deps.obs;
    this.profiles = deps.profileService;
    this.getSettings = deps.getSettings;
    this.tenant = deps.tenant ?? {
      tenantId: 'tenant-acme',
      actorId: 'coordinator',
      grantSetId: 'grant-root-eng',
    };

    this.rootToolRegistry = createWorkspaceToolRegistry({
      sandboxPool: this.sandboxes,
      gitGateway: this.git,
      skillRegistry: this.skills,
      saveArtifacts: (_cardId, artifacts) => this.board.saveArtifacts(artifacts),
      delegateSubAgent: (req) => this.runChildSubAgent(req),
    });

    this.board.bindRunningHooks({
      isCardRunning: (id) => this.isCardRunning(id),
      getStartedAt: (id) => this.activeRuns.get(id)?.startedAt ?? null,
      cancelCard: (id) => this.cancelCard(id),
    });
  }

  get backendName(): string {
    return this.runtime.backendName;
  }

  isCardRunning(cardId: string): boolean {
    return this.activeRuns.has(cardId);
  }

  getRunningStartedAtMap(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [id, handle] of this.activeRuns.entries()) {
      out[id] = handle.startedAt;
    }
    return out;
  }

  startCardInBackground(cardId: string, initialSteer?: string): { started: boolean; reason?: string } {
    const card = this.board.getCard(cardId);
    if (!card) return { started: false, reason: 'Card not found' };
    if (this.activeRuns.has(cardId)) {
      return { started: false, reason: 'Agent is already running for this card' };
    }

    const controller = new AbortController();
    const handle: ActiveRunHandle = {
      cardId,
      controller,
      startedAt: Date.now(),
      steer: async () => {},
      cancel: () => controller.abort(),
    };
    this.activeRuns.set(cardId, handle);

    void this.runCardLifecycle(card, handle, initialSteer).finally(() => {
      this.activeRuns.delete(cardId);
      const latest = this.board.getCard(cardId);
      if (latest) {
        this.board.saveCard(latest, true);
      }
    });

    return { started: true };
  }

  /**
   * Synchronously awaits a full card execution — ideal for deterministic evals and integration tests.
   */
  async runCard(cardId: string, initialSteer?: string): Promise<KanbanCard> {
    const card = this.board.getCard(cardId);
    if (!card) throw new Error(`Card not found: ${cardId}`);
    if (this.activeRuns.has(cardId)) {
      throw new Error(`Card ${cardId} is already running`);
    }

    const controller = new AbortController();
    const handle: ActiveRunHandle = {
      cardId,
      controller,
      startedAt: Date.now(),
      steer: async () => {},
      cancel: () => controller.abort(),
    };
    this.activeRuns.set(cardId, handle);
    try {
      await this.runCardLifecycle(card, handle, initialSteer);
      return this.board.getCard(cardId) ?? card;
    } finally {
      this.activeRuns.delete(cardId);
      const latest = this.board.getCard(cardId);
      if (latest) {
        this.board.saveCard(latest, true);
      }
    }
  }

  cancelCard(cardId: string): boolean {
    const handle = this.activeRuns.get(cardId);
    if (!handle) return false;
    handle.cancel();
    handle.controller.abort();
    return true;
  }

  cancelAllRunning(): void {
    for (const [cardId] of this.activeRuns) {
      this.cancelCard(cardId);
    }
  }

  private resolveAgentProfile(card: KanbanCard): ActorProfile | undefined {
    return this.profiles?.get(card.assignedAgentId) ?? this.profiles?.getDefaultAgent();
  }

  async steerCard(
    cardId: string,
    text: string,
    actorId?: string
  ): Promise<{ mode: 'steered_live' | 'started_continuation'; card: KanbanCard }> {
    const card = this.board.getCard(cardId);
    if (!card) throw new Error(`Card not found: ${cardId}`);

    const requestedHuman = this.profiles?.get(actorId);
    const ownerHuman = this.profiles?.get(card.ownerHumanId);
    const human =
      (requestedHuman?.kind === 'human' ? requestedHuman : undefined) ??
      (ownerHuman?.kind === 'human' ? ownerHuman : undefined) ??
      this.profiles?.getDefaultHuman();
    const authorName = human?.name ?? 'Human Reviewer';
    const authorId = human?.id;

    const steerId = `steer-${crypto.randomBytes(3).toString('hex')}`;
    card.comments.push({
      id: `cmt-${crypto.randomBytes(3).toString('hex')}`,
      author: authorName,
      authorId,
      role: 'human',
      body: text,
      steeredMessageId: steerId,
      createdAt: Date.now(),
    });
    this.board.saveCard(card, true);
    this.board.recordActivity(
      card.id,
      card.rootSessionId,
      authorName,
      'human_steer',
      text,
      undefined,
      authorId
    );

    const active = this.activeRuns.get(cardId);
    if (active) {
      try {
        await active.steer(text, steerId);
        return { mode: 'steered_live', card };
      } catch {
        // If the active turn ended while steering, fall through to start a continuation turn
      }
    }

    this.startCardInBackground(cardId, text);
    return { mode: 'started_continuation', card };
  }

  private buildSystemInstructions(
    card: KanbanCard,
    isSubAgent: boolean,
    agentProfile?: ActorProfile
  ): string {
    const agentsMdPath = path.join(this.workspaceRoot, 'AGENTS.md');
    const agentsMd = fs.existsSync(agentsMdPath) ? fs.readFileSync(agentsMdPath, 'utf8').slice(0, 6000) : '';
    const skillsCtx = this.skills.buildPromptContext().slice(0, 6000);

    const personaLine = agentProfile
      ? `Your agent identity is ${agentProfile.name} (ID: ${agentProfile.id}, Role: ${agentProfile.role}).${
          agentProfile.specialty ? ` Specialty focus: ${agentProfile.specialty}` : ''
        }`
      : '';

    const roleDirective = isSubAgent
      ? [
          'You are a bounded gen:1 specialist sub-agent inside SwarmBoard.',
          personaLine,
          'Operate strictly within your attenuated tool set. Be concise, factual, and return structured findings.',
        ]
          .filter(Boolean)
          .join(' ')
      : [
          'You are a SwarmBoard Autonomous Agent running inside an isolated workspace.',
          personaLine,
          `Work strictly on branch "${card.branch}". Never attempt to push to main.`,
          'Workflow: (1) list_files & read_file to inspect the codebase, (2) write_file to implement clean fixes & unit tests, (3) run_tests to verify 100% pass, (4) call get_diff and summarize changes clearly.',
          'If requirements are ambiguous or you hit an unrecoverable blocker, call request_human_input.',
        ]
          .filter(Boolean)
          .join(' ');

    return [
      roleDirective,
      agentsMd ? `## Workspace Contract (AGENTS.md)\n${agentsMd}` : '',
      skillsCtx ? `## Active Promoted Skills (.skills/)\n${skillsCtx}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  private ensureSandboxForCard(card: KanbanCard, artifacts: ToolExecutionContext['artifacts']): string {
    if (artifacts.activeSandboxId) {
      const existing = this.sandboxes.getInstance(artifacts.activeSandboxId);
      if (existing && existing.status === 'running') {
        return existing.id;
      }
    }

    const existingBranch = this.git.listBranches().includes(card.branch) ? card.branch : undefined;
    const vm = this.sandboxes.provision({
      sessionId: card.rootSessionId,
      workflowId: card.rootWorkflowId,
      tenantId: this.tenant.tenantId,
      branch: card.branch,
      checkoutRef: existingBranch,
    });
    artifacts.activeSandboxId = vm.id;
    this.board.saveArtifacts(artifacts);
    return vm.id;
  }

  private async runCardLifecycle(card: KanbanCard, handle: ActiveRunHandle, steeringPrompt?: string): Promise<void> {
    const traceId = this.obs.createTraceId();
    const runStartedAt = Date.now();
    const emitSpan = (status: 'ok' | 'error') => {
      this.obs.recordSpan({
        traceId,
        sessionId: card.rootSessionId,
        rootWorkflowId: card.rootWorkflowId,
        generation: 0,
        skillSha: card.skillSha,
        name: `swarm.card.${card.id}`,
        attributes: { backend: this.runtime.backendName, branch: card.branch },
        startedAt: runStartedAt,
        endedAt: Date.now(),
        status,
      });
    };

    const artifacts = this.board.getArtifacts(card.id);
    this.budget.registerRoot(card.rootWorkflowId, card.budgetCapUsd, card.spentUsd);

    card.column = 'contract_gate';
    card.activeGate = null;
    this.board.saveCard(card, true);

    const agentProfile = this.resolveAgentProfile(card);
    const agentLabel = agentProfile?.name ?? 'Agent';
    const agentActorId = agentProfile?.id;

    const sandboxId = this.ensureSandboxForCard(card, artifacts);
    this.board.recordActivity(
      card.id,
      card.rootSessionId,
      agentLabel,
      'status',
      `Prepared isolated workspace on ${card.branch}`,
      undefined,
      agentActorId
    );

    card.column = 'in_progress';
    this.board.saveCard(card, true);

    const promptText = steeringPrompt
      ? `Human reviewer steering instruction:\n${steeringPrompt}\n\nOriginal task: ${card.title}\n${card.description}`
      : `Task: ${card.title}\n\nDescription:\n${card.description}\n\nInspect the workspace, implement the solution with tests, run \`run_tests\`, and summarize your verified changes.`;

    const activeModel = agentProfile?.model || this.getSettings?.().defaultModel;
    let session;
    try {
      session = await this.runtime.openSession({
        sessionId: card.rootSessionId,
        model: activeModel,
        instructions: this.buildSystemInstructions(card, false, agentProfile),
        tools: this.rootToolRegistry.list(),
        baseContext: {
          card,
          tenant: {
            ...this.tenant,
            actorId: agentActorId ?? this.tenant.actorId,
          },
          sessionId: card.rootSessionId,
          generation: 0,
          sandboxId,
          artifacts,
        },
        onUsageTick: (estimatedUsd) => {
          const totalSpentUsd = this.budget.chargeOrThrow(card.rootWorkflowId, card.rootSessionId, estimatedUsd);
          card.spentUsd = totalSpentUsd;
          this.board.saveCard(card, true);
        },
      });

      const turnId = `turn-${Date.now().toString(36)}`;
      const resumedTurn = !steeringPrompt ? session.resume(handle.controller.signal) : null;
      const turn = resumedTurn ?? session.prompt(promptText, handle.controller.signal, turnId);
      if (resumedTurn) {
        this.board.recordActivity(
          card.id,
          card.rootSessionId,
          agentLabel,
          'status',
          'Resumed previous run from checkpoint',
          undefined,
          agentActorId
        );
      }
      handle.steer = turn.steer;
      handle.cancel = () => {
        turn.cancel();
        handle.controller.abort();
      };

      let textBuffer = '';
      for await (const evt of turn.events) {
        if (evt.type === 'text_delta') {
          textBuffer += evt.delta;
        } else if (evt.type === 'tool_start') {
          if (textBuffer.trim()) {
            this.board.recordActivity(
              card.id,
              card.rootSessionId,
              agentLabel,
              'thought',
              textBuffer.trim().slice(0, 220),
              textBuffer.trim().length > 220 ? textBuffer.trim() : undefined,
              agentActorId
            );
            textBuffer = '';
          }
          this.board.recordActivity(
            card.id,
            card.rootSessionId,
            agentLabel,
            'tool_call',
            `${evt.name}(${evt.inputPreview.slice(0, 120)})`,
            evt.inputPreview,
            agentActorId
          );
        } else if (evt.type === 'tool_end') {
          this.board.recordActivity(
            card.id,
            card.rootSessionId,
            agentLabel,
            'tool_result',
            `${evt.name} → ${evt.ok ? 'ok' : 'error'}`,
            evt.outputPreview,
            agentActorId
          );
        }
      }

      const outcome = await turn.result;
      const finalSummary = (outcome.finalText || textBuffer).trim();

      if (outcome.stopReason === 'budget_exceeded') {
        card.column = 'needs_human';
        card.activeGate = {
          type: 'NEEDS_TOOL_APPROVAL',
          reason: outcome.finalText || `Budget cap $${card.budgetCapUsd.toFixed(2)} reached.`,
          requestedAt: Date.now(),
        };
        this.board.recordActivity(
          card.id,
          card.rootSessionId,
          'Budget Guard',
          'error',
          `Halted execution: ${card.activeGate.reason}`
        );
        this.board.saveCard(card, true);
        emitSpan('error');
        return;
      }

      if (outcome.stopReason === 'cancelled') {
        card.column = 'needs_human';
        card.activeGate = {
          type: 'NEEDS_TOOL_APPROVAL',
          reason: 'Agent run stopped by human reviewer. Re-run or send a steering note to continue.',
          requestedAt: Date.now(),
        };
        this.board.recordActivity(
          card.id,
          card.rootSessionId,
          agentLabel,
          'status',
          'Run cancelled by human reviewer.',
          undefined,
          agentActorId
        );
        this.board.saveCard(card, true);
        emitSpan('ok');
        return;
      }

      if (outcome.stopReason === 'human_input') {
        card.column = 'needs_human';
        card.activeGate = {
          type: 'NEEDS_HUMAN_INPUT',
          reason: outcome.humanQuestion || 'Agent requested human input.',
          requestedAt: Date.now(),
        };
        this.board.recordActivity(
          card.id,
          card.rootSessionId,
          agentLabel,
          'status',
          `Paused for human input: ${card.activeGate.reason}`,
          undefined,
          agentActorId
        );
        this.board.saveCard(card, true);
        emitSpan('ok');
        return;
      }

      if (outcome.stopReason === 'error') {
        throw new Error(finalSummary || 'Agent turn ended with error');
      }

      // Commit & push sandbox changes to scoped agent branch via HostGitSmartHttpProxy
      const vm = this.sandboxes.getInstance(sandboxId);
      if (vm?.diskDir) {
        const diff = this.git.getUnifiedDiff({ sandboxDir: vm.diskDir });
        artifacts.unifiedDiff = diff;
        if (diff.trim()) {
          const push = this.git.pushFromSandbox({
            sandboxId: vm.id,
            tenantId: this.tenant.tenantId,
            branch: card.branch,
            force: false,
            message: `SwarmBoard: ${card.title}`,
            filesChanged: this.sandboxes.listFiles(vm.id),
            auditLogUri: `s3://agent-artifacts/audit/${card.rootSessionId}.jsonl`,
            skillSha: card.skillSha,
            generation: 0,
            sandboxDir: vm.diskDir,
          });
          if (push.allowed && push.commit) {
            artifacts.unifiedDiff =
              this.git.getUnifiedDiff({ branch: card.branch }) ||
              this.git.getUnifiedDiff({ sandboxDir: vm.diskDir });
            this.board.recordActivity(
              card.id,
              card.rootSessionId,
              agentLabel,
              'git_commit',
              `Committed ${push.commit.sha.slice(0, 7)} to ${card.branch}`,
              push.commit.message,
              agentActorId
            );
          } else if (!push.allowed) {
            this.board.recordActivity(
              card.id,
              card.rootSessionId,
              'Git Proxy',
              'error',
              `Push rejected: ${push.reason}`
            );
          }
        }
      }

      if (finalSummary) {
        card.comments.push({
          id: `cmt-${crypto.randomBytes(3).toString('hex')}`,
          author: agentLabel,
          authorId: agentActorId,
          role: 'agent',
          body: finalSummary,
          createdAt: Date.now(),
        });
        this.board.recordActivity(
          card.id,
          card.rootSessionId,
          agentLabel,
          'thought',
          finalSummary.slice(0, 220),
          finalSummary.length > 220 ? finalSummary : undefined,
          agentActorId
        );
      }

      card.column = 'needs_human';
      card.activeGate = {
        type: 'NEEDS_TOOL_APPROVAL',
        reason:
          artifacts.lastTestPassed === false
            ? 'Agent completed run, but tests failed. Inspect diff/tests and steer or re-run.'
            : 'Ready for human review. Inspect diff and test output, then click Approve & Merge.',
        candidateSkillName: artifacts.mutatedSkillDraft?.name,
        candidateSkillSha: artifacts.mutatedSkillDraft?.sha,
        evalPassRate: artifacts.mutatedSkillDraft?.evalPassRate,
        requestedAt: Date.now(),
      };

      this.board.saveArtifacts(artifacts);
      this.board.saveCard(card, true);
      emitSpan('ok');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      card.column = 'needs_human';
      card.activeGate = {
        type: 'NEEDS_TOOL_APPROVAL',
        reason: err instanceof BudgetExceededError ? msg : `Agent error: ${msg}`,
        requestedAt: Date.now(),
      };
      this.board.recordActivity(
        card.id,
        card.rootSessionId,
        agentLabel,
        'error',
        msg,
        undefined,
        agentActorId
      );
      this.board.saveCard(card, true);
      emitSpan('error');
    } finally {
      if (session) {
        await session.close().catch(() => {});
      }
    }
  }

  /**
   * Executes a bounded gen:1 sub-agent using the EXACT SAME AgentRuntimePort,
   * monotonically attenuated ToolRegistry, CoW sandbox fork, and libfx childObserve lineage.
   */
  private async runChildSubAgent(req: SubAgentDelegationRequest): Promise<Record<string, unknown>> {
    const { card, generation, sandboxId, artifacts, childObserve, signal } = req.parentCtx;

    const bounds = checkSpawnBounds({
      parentGeneration: generation,
      currentActiveReplicas: card.subCards.filter((s) => s.status === 'running').length,
      remainingBudgetUsd: this.budget.getSummary(card.rootWorkflowId).remainingUsd,
      policy: {
        maxDepth: card.maxDepth,
        maxActiveReplicas: card.maxActiveReplicas,
        budgetCapUsd: card.budgetCapUsd,
      },
    });
    if (!bounds.allowed) {
      return { error: bounds.reason ?? 'Sub-agent spawn denied by governance bounds' };
    }

    const childGen = generation + 1;
    const subId = `sub-${crypto.randomBytes(3).toString('hex')}`;
    const childSessionId = `${card.id}-gen${childGen}-${subId}`;
    const childBranch = `agent/${card.rootWorkflowId}/${subId}`;
    const childGrantSetId = `grant-${subId}`;

    // Enforce strict parent -> child monotonic grant attenuation
    const grantCheck = this.grants.register(
      {
        grantSetId: childGrantSetId,
        tenantId: this.tenant.tenantId,
        allowedScopes: req.kind === 'mutant' ? ['workspace:read', 'skills:mutate'] : ['workspace:read', 'tests:run'],
        allowedBranchesPrefix: `agent/${card.rootWorkflowId}/`,
        allowExternalWriteMcp: false,
      },
      this.tenant.grantSetId
    );
    if (!grantCheck.ok) {
      return { error: `Monotonic grant attenuation denied: ${grantCheck.violations.join('; ')}` };
    }

    // Monotonic tool registry attenuation (never allows recursive spawn_subagent or write_file)
    const childRegistry = this.rootToolRegistry.attenuate(req.allowedTools);
    const childVm = this.sandboxes.forkCow(sandboxId, {
      sessionId: childSessionId,
      workflowId: card.rootWorkflowId,
      branch: childBranch,
    });

    const subCard: KanbanSubCard = {
      id: subId,
      title: req.title,
      sessionId: childSessionId,
      kind: req.kind,
      generation: childGen,
      skillSha: card.skillSha,
      tier: 'unkernel_t1',
      branch: childBranch,
      status: 'running',
      grantSetId: childGrantSetId,
      costUsd: 0,
    };
    card.subCards.push(subCard);
    this.board.saveCard(card, true);
    this.board.recordActivity(
      card.id,
      childSessionId,
      `${req.title} (gen:${childGen})`,
      'subagent',
      `Spawned CoW sandbox ${childVm.id} with attenuated tools [${req.allowedTools.join(', ')}]`
    );

    const parentAgentProfile = this.resolveAgentProfile(card);
    let childSession;
    try {
      childSession = await this.runtime.openSession({
        sessionId: childSessionId,
        model: parentAgentProfile?.model || this.getSettings?.().defaultModel,
        instructions: this.buildSystemInstructions(card, true, parentAgentProfile),
        tools: childRegistry.list(),
        parentObserve: childObserve,
        baseContext: {
          card,
          tenant: {
            ...this.tenant,
            actorId: parentAgentProfile?.id ?? this.tenant.actorId,
            grantSetId: childGrantSetId,
          },
          sessionId: childSessionId,
          generation: childGen,
          sandboxId: childVm.id,
          artifacts,
        },
        onUsageTick: (estimatedUsd) => {
          const totalSpentUsd = this.budget.chargeOrThrow(card.rootWorkflowId, childSessionId, estimatedUsd);
          subCard.costUsd = Number((subCard.costUsd + estimatedUsd).toFixed(4));
          card.spentUsd = totalSpentUsd;
          this.board.saveCard(card, true);
        },
      });

      const turn = childSession.prompt(req.goal, signal, `sub-turn-${subId}`);
      for await (const evt of turn.events) {
        if (evt.type === 'tool_start') {
          this.board.recordActivity(
            card.id,
            childSessionId,
            `${req.title} (gen:${childGen})`,
            'tool_call',
            `${evt.name}(${evt.inputPreview.slice(0, 100)})`
          );
        }
      }

      const outcome = await turn.result;
      subCard.status = outcome.stopReason === 'end_turn' ? 'completed' : 'blocked';
      this.board.saveCard(card, true);
      this.board.recordActivity(
        card.id,
        childSessionId,
        `${req.title} (gen:${childGen})`,
        'subagent',
        `Completed (${outcome.stopReason}): ${(outcome.finalText || 'Done').slice(0, 180)}`,
        outcome.finalText
      );

      return {
        subCardId: subCard.id,
        status: subCard.status,
        summary: outcome.finalText || 'Sub-agent finished.',
      };
    } catch (err) {
      subCard.status = 'blocked';
      this.board.saveCard(card, true);
      const msg = err instanceof Error ? err.message : String(err);
      return { subCardId: subCard.id, status: 'blocked', error: msg };
    } finally {
      if (childSession) {
        await childSession.close().catch(() => {});
      }
      this.sandboxes.release(childVm.id);
    }
  }
}

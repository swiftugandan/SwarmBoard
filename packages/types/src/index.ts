/**
 * @swarm/types — Pure, browser-safe domain models and API DTOs.
 * INVARIANT: This package MUST NEVER import any `node:*` runtime modules.
 */

export type KanbanColumnId =
  | 'backlog'
  | 'contract_gate'
  | 'in_progress'
  | 'needs_human'
  | 'qa_done';

export type ActorKind = 'human' | 'agent';

export interface ActorProfile {
  id: string;
  kind: ActorKind;
  name: string;
  handle: string;
  role: string;
  avatarUrl: string;
  model?: string;
  specialty?: string;
  createdAt: number;
  updatedAt: number;
}

export interface TenantContext {
  readonly tenantId: string;
  readonly actorId: string;
  readonly grantSetId: string;
}

export interface KanbanSubCard {
  id: string;
  title: string;
  sessionId: string;
  kind: 'replica' | 'mutant';
  generation: number;
  skillSha: string;
  tier: 'unkernel_t1';
  branch: string;
  status: 'queued' | 'running' | 'paused' | 'completed' | 'blocked';
  grantSetId: string;
  costUsd: number;
}

export interface KanbanComment {
  id: string;
  author: string;
  authorId?: string;
  role: 'human' | 'agent' | 'system';
  body: string;
  steeredMessageId?: string;
  createdAt: number;
}

export interface KanbanGateInfo {
  type: 'NEEDS_HUMAN_INPUT' | 'NEEDS_TOOL_APPROVAL';
  reason: string;
  candidateSkillName?: string;
  candidateSkillSha?: string;
  evalPassRate?: number;
  requestedAt: number;
}

export interface KanbanCard {
  id: string;
  title: string;
  description: string;
  column: KanbanColumnId;
  priority: 'P0' | 'P1' | 'P2';
  assignedAgentId?: string;
  ownerHumanId?: string;
  rootWorkflowId: string;
  rootSessionId: string;
  skillSha: string;
  branch: string;
  budgetCapUsd: number;
  spentUsd: number;
  maxDepth: number;
  maxActiveReplicas: number;
  subCards: KanbanSubCard[];
  comments: KanbanComment[];
  activeGate: KanbanGateInfo | null;
  prUrl: string | null;
  auditLogUri: string | null;
  updatedAt: number;
}

export interface AgentActivityEvent {
  id: string;
  cardId: string;
  sessionId: string;
  agentLabel: string;
  actorId?: string;
  kind:
    | 'thought'
    | 'tool_call'
    | 'tool_result'
    | 'subagent'
    | 'skill_mutation'
    | 'git_commit'
    | 'human_steer'
    | 'status'
    | 'error';
  summary: string;
  detail?: string;
  timestamp: number;
}

export interface MutatedSkillDraft {
  name: string;
  version: string;
  sha: string;
  markdown: string;
  diffNote: string;
  injectionSafe: boolean;
  evalPassRate: number;
  promoted: boolean;
}

export interface CardExecutionArtifacts {
  cardId: string;
  unifiedDiff: string;
  lastTestOutput: string;
  lastTestPassed: boolean | null;
  activeSandboxId: string | null;
  mergedCommitSha: string | null;
  mutatedSkillDraft?: MutatedSkillDraft | null;
}

export interface SkillDefinition {
  name: string;
  version: string;
  description: string;
  allowedTools: string[];
  body: string;
  sha: string;
  sourceBranch: string;
  status: 'promoted' | 'candidate' | 'rejected';
  evalPassRate?: number;
  injectionSafe?: boolean;
  filePath?: string;
}

export interface RepoCommitInfo {
  sha: string;
  shortSha: string;
  branch: string;
  author: string;
  date: string;
  subject: string;
  body: string;
}

export interface RepoOverview {
  branch: string;
  branches: string[];
  files: string[];
  commits: RepoCommitInfo[];
  diffFromMain: string;
}

export interface TestRunOutput {
  branch: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export interface BoardResponse {
  cards: KanbanCard[];
  runningCardIds: string[];
  runningStartedAt: Record<string, number>;
  stats: {
    activeSandboxes: number;
    branches: number;
    promotedSkills: number;
  };
}

export interface CardDetailResponse {
  card: KanbanCard;
  running: boolean;
  startedAt: number | null;
  artifacts: CardExecutionArtifacts;
  events: AgentActivityEvent[];
}

export interface SkillMutationResponse {
  skill: SkillDefinition;
  markdown: string;
  passed: boolean;
  findings: string[];
  promotedPath?: string;
  skills: SkillDefinition[];
}

export interface WorkspaceSettings {
  defaultModel: string;
  defaultBudgetCapUsd: number;
  defaultMaxDepth: number;
  defaultMaxActiveReplicas: number;
  autoStartNewTasks: boolean;
  autoPromoteSafeSkills: boolean;
  updatedAt: number;
}

export interface AdminOverview {
  backend: string;
  uptimeSec: number;
  apiKeyConfigured: boolean;
  authTokenEnabled: boolean;
  counts: {
    totalCards: number;
    backlogCards: number;
    inProgressCards: number;
    needsReviewCards: number;
    doneCards: number;
    runningCards: number;
    activeSandboxes: number;
    idleSandboxes: number;
    branches: number;
    promotedSkills: number;
    blockedPushAttempts: number;
  };
  guardrails: {
    protectedBranches: string[];
    forcePushBlocked: boolean;
    promptInjectionScanner: boolean;
    sandboxEnvScrubbed: boolean;
  };
}

export type SsePayload =
  | {
      eventSeq: number;
      type: 'connected';
      timestamp: number;
    }
  | {
      eventSeq: number;
      type: 'board_updated';
      cardId?: string;
      card?: KanbanCard;
      running?: boolean;
      startedAt?: number | null;
      timestamp: number;
    }
  | {
      eventSeq: number;
      type: 'card_deleted';
      cardId: string;
      timestamp: number;
    }
  | {
      eventSeq: number;
      type: 'card_event';
      cardId: string;
      event: AgentActivityEvent;
      timestamp: number;
    }
  | {
      eventSeq: number;
      type: 'skills_updated';
      timestamp: number;
    }
  | {
      eventSeq: number;
      type: 'repo_updated';
      timestamp: number;
    }
  | {
      eventSeq: number;
      type: 'settings_updated';
      settings: WorkspaceSettings;
      timestamp: number;
    }
  | {
      eventSeq: number;
      type: 'profiles_updated';
      profiles: ActorProfile[];
      timestamp: number;
    };

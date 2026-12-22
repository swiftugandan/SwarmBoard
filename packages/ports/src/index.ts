import type {
  ActorProfile,
  AgentActivityEvent,
  CardExecutionArtifacts,
  KanbanCard,
  RepoCommitInfo,
  SsePayload,
  TenantContext,
  WorkspaceSettings,
} from '@swarm/types';

// --- Object Storage Port (S3 / R2 conditional writes & object versioning) ---

export interface StoredObjectVersion {
  versionId: string;
  etag: string;
  contentType: string;
  body: Buffer;
  createdAt: number;
}

export interface PutObjectOptions {
  contentType?: string;
  ifMatch?: string;
  ifNoneMatch?: '*';
}

export interface ObjectStore {
  putObject(key: string, body: Buffer | string, options?: PutObjectOptions): StoredObjectVersion;
  getObject(key: string, versionId?: string): StoredObjectVersion | null;
  listVersions(key: string): Array<{ versionId: string; etag: string; bytes: number; createdAt: number }>;
  listKeys(prefix?: string): string[];
}

// --- Git Gateway Port (Out-of-VM Smart-HTTP Proxy & Workspace Repo) ---

export interface ActiveSandboxLease {
  sandboxId: string;
  tenantId: string;
  workflowId: string;
  sessionId: string;
  allowedBranchPrefix: string;
  expiresAt: number;
}

export interface GitCommitRecord {
  sha: string;
  branch: string;
  message: string;
  filesChanged: string[];
  trailers: {
    'Agent-Session-Id': string;
    'Workflow-Run-Id': string;
    'Audit-Log-Uri': string;
    'Skill-Sha'?: string;
    'Generation'?: string;
  };
  committedAt: number;
}

export interface GitPushResult {
  allowed: boolean;
  commit?: GitCommitRecord;
  reason?: string;
  mintedShortLivedTokenId?: string;
}

export interface SandboxPushParams {
  sandboxId: string;
  tenantId: string;
  branch: string;
  force: boolean;
  message: string;
  filesChanged: string[];
  auditLogUri: string;
  skillSha?: string;
  generation?: number;
  sandboxDir: string;
}

export interface MergeResult {
  merged: boolean;
  sha: string;
  message: string;
}

export interface GitGateway {
  readonly originRepoDir: string;
  registerLease(lease: ActiveSandboxLease): void;
  revokeLease(sandboxId: string): void;
  pushFromSandbox(params: SandboxPushParams): GitPushResult;
  listBranches(): string[];
  listRepoFiles(branch?: string): string[];
  readRepoFile(filePath: string, branch?: string): string;
  humanSaveRepoFile(filePath: string, content: string, commitMessage?: string): Promise<{ sha: string }>;
  getUnifiedDiff(params: { branch?: string; sandboxDir?: string }): string;
  mergeAgentBranchIntoMain(branch: string, cardTitle: string): Promise<MergeResult>;
  deleteBranch(branch: string): Promise<boolean>;
  getCommitLog(branch?: string, limit?: number): RepoCommitInfo[];
  getBlockedAttempts(): Array<{ sandboxId: string; branch: string; reason: string; timestamp: number }>;
}

// --- Sandbox Pool Port ---

export interface SandboxInstance {
  id: string;
  sessionId: string;
  workflowId: string;
  tenantId: string;
  branch: string;
  vcpus: 1;
  guestRamMb: number;
  hostRamHeadroomMb: number;
  bootMs: number;
  diskDir: string;
  egressAllowlist: string[];
  createdAt: number;
  status: 'running' | 'terminated';
}

export interface RealExecOutput {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  truncated: boolean;
}

export interface SandboxPool {
  provision(params: {
    sessionId: string;
    workflowId: string;
    tenantId: string;
    branch: string;
    checkoutRef?: string;
    egressAllowlist?: string[];
  }): SandboxInstance;
  forkCow(
    parentSandboxId: string,
    childParams: { sessionId: string; workflowId: string; branch: string }
  ): SandboxInstance;
  getInstance(sandboxId: string): SandboxInstance | undefined;
  listFiles(sandboxId: string): string[];
  writeFile(sandboxId: string, filePath: string, content: string): { path: string; bytes: number };
  readFile(sandboxId: string, filePath: string): string | null;
  execRealCommand(
    sandboxId: string,
    program: 'node' | 'git',
    args: string[],
    timeoutMs?: number
  ): Promise<RealExecOutput>;
  runTestsOnBranch(branch?: string): Promise<RealExecOutput>;
  kwnetConnect(sandboxId: string, host: string): { allowed: boolean; reason?: string };
  release(sandboxId: string): void;
  listActive(): SandboxInstance[];
}

// --- Persistence & Journal Ports (SQLite / libfx Durability Bridge) ---

export interface FxJournalEntryRecord {
  readonly cursor: string;
  readonly idempotencyKey: string;
  readonly data: Uint8Array;
}

export interface FxCheckpointRecord {
  readonly sessionId: string;
  readonly through: string;
  readonly data: Uint8Array;
  readonly updatedAt: number;
}

export interface FxJournalStore {
  loadJournal(sessionId: string): {
    checkpoint: FxCheckpointRecord | null;
    records: FxJournalEntryRecord[];
  };
  appendJournal(params: {
    sessionId: string;
    expectedCursor: string | null;
    idempotencyKey: string;
    data: Uint8Array;
  }): { cursor: string };
  saveCheckpoint(record: FxCheckpointRecord): void;
  deleteSessionJournal(sessionId: string): void;
}

export interface CardRepository {
  saveCard(card: KanbanCard): void;
  loadAllCards(): KanbanCard[];
  deleteCard(cardId: string): void;
  saveArtifacts(artifacts: CardExecutionArtifacts): void;
  getArtifacts(cardId: string): CardExecutionArtifacts;
  appendEvent(evt: AgentActivityEvent): void;
  getCardEvents(cardId: string, limit?: number): AgentActivityEvent[];
}

export interface WorkspaceSettingsRepository {
  loadSettings(): WorkspaceSettings | null;
  saveSettings(settings: WorkspaceSettings): void;
}

export interface ProfileRepository {
  loadAllProfiles(): ActorProfile[];
  saveProfile(profile: ActorProfile): void;
  deleteProfile(profileId: string): void;
}

// --- Agent Runtime & Declarative Tool Ports (wrapping libfx) ---

export interface ToolExecutionContext {
  readonly card: KanbanCard;
  readonly tenant: TenantContext;
  readonly sessionId: string;
  readonly generation: number;
  readonly sandboxId: string;
  readonly artifacts: CardExecutionArtifacts;
  readonly signal: AbortSignal;
  readonly executionId: string;
  /** Optional libfx child observation handle for propagating parent-tool lineage */
  readonly childObserve?: unknown;
}

export interface AgentTool<TArgs = Record<string, unknown>, TResult = Record<string, unknown>> {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  /** `true` when re-running after a crash is safe; `false` for side-effecting tools */
  readonly idempotent: boolean;
  /** Serializes overlapping mutations; defaults to `!idempotent` */
  readonly writes?: boolean;
  readonly riskTier: 'read' | 'workspace_write' | 'delegate' | 'control';
  execute(args: TArgs, ctx: ToolExecutionContext): Promise<TResult> | TResult;
}

export type AgentStreamEvent =
  | { type: 'text_delta'; delta: string }
  | { type: 'reasoning_delta'; delta: string }
  | { type: 'user_message'; text: string; id?: string }
  | { type: 'tool_start'; id: string; name: string; inputPreview: string }
  | { type: 'tool_end'; id: string; name: string; ok: boolean; outputPreview: string };

export interface AgentTurnOutcome {
  readonly stopReason: 'end_turn' | 'cancelled' | 'budget_exceeded' | 'human_input' | 'max_turns' | 'error';
  readonly finalText: string;
  readonly humanQuestion?: string;
  readonly usage?: {
    inputTokens?: number;
    outputTokens?: number;
    reasoningTokens?: number;
  };
}

export interface ActiveAgentSession {
  readonly sessionId: string;
  prompt(input: string, signal: AbortSignal, turnId?: string): {
    events: AsyncIterable<AgentStreamEvent>;
    result: Promise<AgentTurnOutcome>;
    steer(text: string, steerId?: string): Promise<void>;
    cancel(): void;
  };
  resume(signal: AbortSignal): {
    events: AsyncIterable<AgentStreamEvent>;
    result: Promise<AgentTurnOutcome>;
    steer(text: string, steerId?: string): Promise<void>;
    cancel(): void;
  } | null;
  close(): Promise<void>;
}

export interface OpenSessionParams {
  readonly sessionId: string;
  readonly instructions: string;
  readonly tools: readonly AgentTool[];
  readonly baseContext: Omit<ToolExecutionContext, 'executionId' | 'signal' | 'childObserve'>;
  readonly model?: string;
  readonly onToolBefore?: (name: string, args: Record<string, unknown>) => void;
  readonly onToolAfter?: (name: string, ok: boolean, resultPreview: string) => void;
  readonly onUsageTick?: (estimatedUsd: number) => void;
  readonly parentObserve?: unknown;
}

export interface AgentRuntimePort {
  readonly backendName: string;
  openSession(params: OpenSessionParams): Promise<ActiveAgentSession>;
}

// --- Real-Time SSE Event Bus ---

export type SsePayloadInput = SsePayload extends infer U
  ? U extends SsePayload
    ? Omit<U, 'eventSeq' | 'timestamp'>
    : never
  : never;

export interface EventBus {
  emit(payload: SsePayloadInput): SsePayload;
  subscribe(listener: (payload: SsePayload) => void, lastEventSeq?: number): () => void;
  getReplaySince(lastEventSeq: number): SsePayload[];
}

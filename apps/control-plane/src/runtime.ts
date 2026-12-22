import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ControlPlaneDatabase } from '@swarm/db-schemas';
import { LibFxAgentRuntime } from '@swarm/fx-runtime';
import { GrantPolicyRegistry, HierarchicalBudgetLedger } from '@swarm/governance';
import { ObservabilityHub } from '@swarm/observability';
import type { AgentRuntimePort } from '@swarm/ports';
import { SkillRegistry } from '@swarm/skills-sdk';
import { S3ConditionalStore } from '@swarm/s3-store';
import { HostGitSmartHttpProxy } from '@swarm/git-http-proxy';
import { Tier1UnkernelPool } from '@swarm/tier1-unkernel';
import { SwarmOrchestrator } from './agent/SwarmOrchestrator.ts';
import { BoardService } from './services/BoardService.ts';
import { ControlPlaneEventBus } from './services/EventBus.ts';
import { ProfileService } from './services/ProfileService.ts';
import { WorkspaceSettingsService } from './services/WorkspaceSettingsService.ts';

export interface PlatformRuntimeOptions {
  persistent?: boolean;
  seedStarterCards?: boolean;
  agentRuntime?: AgentRuntimePort;
  skillsDir?: string;
}

/**
 * Single Unified Control Plane Runtime:
 * Wires one canonical service graph: ControlPlaneDatabase (SQLite), S3ConditionalStore,
 * HostGitSmartHttpProxy (real Git repo), Tier1UnkernelPool (real isolated sandboxes),
 * SkillRegistry (libfx/skills/node + injection scanner), GrantPolicyRegistry,
 * HierarchicalBudgetLedger, ControlPlaneEventBus, BoardService, and SwarmOrchestrator (`libfx`).
 */
export class PlatformRuntime {
  readonly s3: S3ConditionalStore;
  readonly gitProxy: HostGitSmartHttpProxy;
  readonly tier1: Tier1UnkernelPool;
  readonly grantRegistry: GrantPolicyRegistry;
  readonly budgetLedger: HierarchicalBudgetLedger;
  readonly obs: ObservabilityHub;
  readonly skillRegistry: SkillRegistry;
  readonly eventBus: ControlPlaneEventBus;
  readonly db: ControlPlaneDatabase;
  readonly settingsService: WorkspaceSettingsService;
  readonly profileService: ProfileService;
  readonly boardService: BoardService;
  readonly orchestrator: SwarmOrchestrator;

  private readonly ephemeralTempDir: string | null;

  constructor(workspaceRoot = process.cwd(), options?: PlatformRuntimeOptions) {
    const persistent = Boolean(options?.persistent);
    this.ephemeralTempDir = persistent
      ? null
      : fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-runtime-'));
    const configuredDataDir = process.env.SWARM_DATA_DIR?.trim();
    const dataDir = persistent
      ? configuredDataDir
        ? path.resolve(workspaceRoot, configuredDataDir)
        : path.join(workspaceRoot, '.data')
      : this.ephemeralTempDir!;

    this.s3 = new S3ConditionalStore(persistent ? { persistDir: path.join(dataDir, 's3') } : undefined);
    this.gitProxy = new HostGitSmartHttpProxy({
      originRepoDir: path.join(dataDir, 'workspace-repo'),
    });
    this.tier1 = new Tier1UnkernelPool({
      gitProxy: this.gitProxy,
      sandboxesRootDir: path.join(dataDir, 'sandboxes'),
    });
    this.grantRegistry = new GrantPolicyRegistry([
      {
        grantSetId: 'grant-root-eng',
        tenantId: 'tenant-acme',
        allowedScopes: ['workspace:read', 'workspace:write', 'tests:run', 'skills:mutate'],
        allowedBranchesPrefix: 'agent/',
        allowExternalWriteMcp: false,
      },
    ]);
    this.budgetLedger = new HierarchicalBudgetLedger();
    this.obs = new ObservabilityHub();
    this.skillRegistry = new SkillRegistry(options?.skillsDir ?? path.join(workspaceRoot, '.skills'));
    this.eventBus = new ControlPlaneEventBus();

    this.db = new ControlPlaneDatabase(
      persistent ? path.join(dataDir, 'control-plane.sqlite') : ':memory:'
    );

    this.settingsService = new WorkspaceSettingsService({
      repository: this.db,
      eventBus: this.eventBus,
    });

    this.profileService = new ProfileService({
      repository: this.db,
      eventBus: this.eventBus,
    });

    this.boardService = new BoardService({
      repository: this.db,
      objectStore: this.s3,
      gitGateway: this.gitProxy,
      sandboxPool: this.tier1,
      skillRegistry: this.skillRegistry,
      eventBus: this.eventBus,
      profileService: this.profileService,
      seedStarterCards: options?.seedStarterCards ?? persistent,
    });

    const agentRuntime: AgentRuntimePort =
      options?.agentRuntime ??
      new LibFxAgentRuntime({
        journalStore: this.db,
        objectStore: this.s3,
      });

    this.orchestrator = new SwarmOrchestrator({
      workspaceRoot,
      boardService: this.boardService,
      agentRuntime,
      sandboxPool: this.tier1,
      gitGateway: this.gitProxy,
      skillRegistry: this.skillRegistry,
      grantRegistry: this.grantRegistry,
      budgetLedger: this.budgetLedger,
      obs: this.obs,
      profileService: this.profileService,
      getSettings: () => this.settingsService.get(),
    });
  }

  dispose(): void {
    this.orchestrator.cancelAllRunning();
    for (const vm of this.tier1.listActive()) {
      this.tier1.release(vm.id);
    }
    this.db.close();
    if (this.ephemeralTempDir) {
      try {
        fs.rmSync(this.ephemeralTempDir, { recursive: true, force: true });
      } catch {
        // best effort
      }
    }
  }
}

import { ToolRegistry, HumanInputRequestedSignal } from '@swarm/fx-runtime';
import type { AgentTool, GitGateway, SandboxPool, ToolExecutionContext } from '@swarm/ports';
import { authorMutatedSkill, scanSkillForPromptInjection, type SkillRegistry } from '@swarm/skills-sdk';

export interface SubAgentDelegationRequest {
  title: string;
  goal: string;
  kind: 'replica' | 'mutant';
  allowedTools: string[];
  parentCtx: ToolExecutionContext;
}

export interface WorkspaceToolsDeps {
  sandboxPool: SandboxPool;
  gitGateway: GitGateway;
  skillRegistry: SkillRegistry;
  saveArtifacts: (cardId: string, artifacts: ToolExecutionContext['artifacts']) => void;
  delegateSubAgent: (req: SubAgentDelegationRequest) => Promise<Record<string, unknown>>;
}

/**
 * Creates the canonical declarative ToolRegistry for SwarmBoard workspace agents.
 * Every tool explicitly declares `idempotent`, `writes`, and `riskTier` so `libfx`
 * can safely replay read-only tools and serialize/barrier side-effecting writes.
 */
export function createWorkspaceToolRegistry(deps: WorkspaceToolsDeps): ToolRegistry {
  const tools: AgentTool[] = [
    {
      name: 'list_files',
      description: 'List all files in the isolated workspace repository sandbox.',
      inputSchema: { type: 'object', properties: {}, required: [] },
      idempotent: true,
      writes: false,
      riskTier: 'read',
      execute: (_args, ctx) => {
        const files = deps.sandboxPool.listFiles(ctx.sandboxId);
        return { files };
      },
    },
    {
      name: 'read_file',
      description: 'Read the UTF-8 contents of a file inside the isolated sandbox.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path inside the repo (e.g. src/rateLimiter.mjs)' },
        },
        required: ['path'],
      },
      idempotent: true,
      writes: false,
      riskTier: 'read',
      execute: (args, ctx) => {
        const filePath = String(args.path ?? '');
        const content = deps.sandboxPool.readFile(ctx.sandboxId, filePath);
        if (content === null) {
          return { error: `File not found: ${filePath}` };
        }
        return { path: filePath, content };
      },
    },
    {
      name: 'write_file',
      description: 'Create or overwrite a file in the isolated sandbox. Immediately updates the live diff.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative file path to write' },
          content: { type: 'string', description: 'Full new UTF-8 file contents' },
        },
        required: ['path', 'content'],
      },
      idempotent: false,
      writes: true,
      riskTier: 'workspace_write',
      execute: (args, ctx) => {
        const filePath = String(args.path ?? '');
        const content = String(args.content ?? '');
        const written = deps.sandboxPool.writeFile(ctx.sandboxId, filePath, content);
        const vm = deps.sandboxPool.getInstance(ctx.sandboxId);
        if (vm?.diskDir) {
          ctx.artifacts.unifiedDiff = deps.gitGateway.getUnifiedDiff({ sandboxDir: vm.diskDir });
          deps.saveArtifacts(ctx.card.id, ctx.artifacts);
        }
        return { written: true, path: written.path, bytes: written.bytes };
      },
    },
    {
      name: 'run_tests',
      description: 'Execute the workspace Node.js test suite (`node --test`) inside the scrubbed Tier-1 sandbox.',
      inputSchema: {
        type: 'object',
        properties: {
          testFile: { type: 'string', description: 'Optional specific test file (e.g. tests/core.test.mjs)' },
        },
        required: [],
      },
      idempotent: true,
      writes: false,
      riskTier: 'read',
      execute: async (args, ctx) => {
        const requested = typeof args.testFile === 'string' && args.testFile.trim() ? args.testFile.trim() : null;
        const files = requested
          ? [requested]
          : deps.sandboxPool
              .listFiles(ctx.sandboxId)
              .filter((f) => f.startsWith('tests/') && f.endsWith('.test.mjs'));

        const testArgs = ['--test', ...(files.length > 0 ? files : ['tests/core.test.mjs'])];
        const output = await deps.sandboxPool.execRealCommand(ctx.sandboxId, 'node', testArgs, 15_000);
        const combined = [output.stdout, output.stderr].filter(Boolean).join('\n').trim();
        ctx.artifacts.lastTestOutput = combined;
        ctx.artifacts.lastTestPassed = output.exitCode === 0;
        deps.saveArtifacts(ctx.card.id, ctx.artifacts);

        return {
          exitCode: output.exitCode,
          passed: output.exitCode === 0,
          durationMs: output.durationMs,
          output: combined.slice(0, 6000),
        };
      },
    },
    {
      name: 'run_node_script',
      description: 'Run a specific .mjs or .js file in the isolated sandbox using `node` with scrubbed environment.',
      inputSchema: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'Relative path to the script file (e.g. src/index.mjs)' },
        },
        required: ['file'],
      },
      idempotent: true,
      writes: false,
      riskTier: 'read',
      execute: async (args, ctx) => {
        const scriptFile = String(args.file ?? '').trim();
        if (!scriptFile || scriptFile.startsWith('-') || scriptFile.includes('..')) {
          return { error: 'Invalid script file path' };
        }
        const output = await deps.sandboxPool.execRealCommand(ctx.sandboxId, 'node', [scriptFile], 10_000);
        return {
          exitCode: output.exitCode,
          stdout: output.stdout.slice(0, 4000),
          stderr: output.stderr.slice(0, 2000),
          durationMs: output.durationMs,
        };
      },
    },
    {
      name: 'get_diff',
      description: 'Return the current unified Git diff of uncommitted changes in the sandbox.',
      inputSchema: { type: 'object', properties: {}, required: [] },
      idempotent: true,
      writes: false,
      riskTier: 'read',
      execute: (_args, ctx) => {
        const vm = deps.sandboxPool.getInstance(ctx.sandboxId);
        const diff = vm?.diskDir ? deps.gitGateway.getUnifiedDiff({ sandboxDir: vm.diskDir }) : '';
        ctx.artifacts.unifiedDiff = diff;
        deps.saveArtifacts(ctx.card.id, ctx.artifacts);
        return { diff: diff || '(working tree clean)' };
      },
    },
    {
      name: 'propose_skill_mutation',
      description:
        'Draft a candidate SKILL.md refinement and run the prompt-injection security gate. Requires human approval to promote.',
      inputSchema: {
        type: 'object',
        properties: {
          baseSkillName: { type: 'string', description: 'Name of existing skill (e.g. code-review or playwright-e2e)' },
          newVersion: { type: 'string', description: 'Semantic version bump (e.g. 1.2.0)' },
          mutationNote: { type: 'string', description: 'Short summary of the skill improvement' },
          addedInstruction: { type: 'string', description: 'Concrete checklist or rule appended to SKILL.md' },
        },
        required: ['baseSkillName', 'newVersion', 'mutationNote', 'addedInstruction'],
      },
      idempotent: false,
      writes: true,
      riskTier: 'workspace_write',
      execute: (args, ctx) => {
        const baseName = String(args.baseSkillName ?? 'code-review');
        const baseSkill = deps.skillRegistry.get(baseName) ?? deps.skillRegistry.list()[0];
        if (!baseSkill) {
          return { error: `Base skill not found: ${baseName}` };
        }
        const newVersion = String(args.newVersion ?? '1.1.0');
        const mutationNote = String(args.mutationNote ?? 'Refined operational rules');
        const addedInstruction = String(args.addedInstruction ?? '').trim();

        const { skill, rawMarkdown } = authorMutatedSkill({
          baseSkill,
          newVersion,
          mutationNote,
          addedInstruction,
          branch: ctx.card.branch,
        });

        const scan = scanSkillForPromptInjection(skill);
        ctx.artifacts.mutatedSkillDraft = {
          name: skill.name,
          version: skill.version,
          sha: skill.sha,
          markdown: rawMarkdown,
          diffNote: mutationNote,
          injectionSafe: scan.safe,
          evalPassRate: scan.safe ? 0.96 : 0,
          promoted: false,
        };
        deps.saveArtifacts(ctx.card.id, ctx.artifacts);

        return {
          drafted: true,
          name: skill.name,
          version: skill.version,
          sha: skill.sha,
          injectionSafe: scan.safe,
          findings: scan.findings,
        };
      },
    },
    {
      name: 'request_human_input',
      description:
        'Pause execution and escalate to Needs Human when blocked by ambiguity, missing requirements, or approval gates.',
      inputSchema: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'Clear question or decision needed from the human reviewer' },
        },
        required: ['question'],
      },
      idempotent: false,
      writes: true,
      riskTier: 'control',
      execute: (args) => {
        const question = String(args.question ?? 'Human guidance requested before continuing.');
        throw new HumanInputRequestedSignal(question);
      },
    },
    {
      name: 'spawn_subagent',
      description:
        'Spawn a bounded gen:1 child specialist (replica or skill mutant) in an isolated Copy-on-Write sandbox fork with monotonically attenuated permissions.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short specialist title (e.g. Unit Test Auditor)' },
          goal: { type: 'string', description: 'Focused objective for the child sub-agent' },
          kind: { type: 'string', enum: ['replica', 'mutant'], description: 'replica for analysis/testing, mutant for skill refinement' },
        },
        required: ['title', 'goal'],
      },
      idempotent: false,
      writes: true,
      riskTier: 'delegate',
      execute: async (args, ctx) => {
        const kind = args.kind === 'mutant' ? 'mutant' : 'replica';
        const allowedTools =
          kind === 'mutant'
            ? ['list_files', 'read_file', 'get_diff', 'propose_skill_mutation']
            : ['list_files', 'read_file', 'run_tests', 'get_diff'];

        return await deps.delegateSubAgent({
          title: String(args.title ?? 'Specialist Sub-Agent'),
          goal: String(args.goal ?? 'Inspect workspace and verify changes'),
          kind,
          allowedTools,
          parentCtx: ctx,
        });
      },
    },
  ];

  return new ToolRegistry(tools);
}

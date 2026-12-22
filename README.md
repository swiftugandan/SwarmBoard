# SwarmBoard

**SwarmBoard** is an autonomous, self-mutating, and self-replicating agentic Kanban platform powered by Vercel's native `libfx` engine. Humans and bounded AI engineering swarms collaborate on real Git branches inside isolated Tier-1 sandboxes, with live tool-call streaming, monotonic capability attenuation, prompt-injection-scanned `.skills/` mutations, and human-gated merges into `main`.

## Monorepo Architecture

```text
├── apps/
│   ├── web/                # @swarm/web — React 19 + Tailwind CSS Kanban, Workspace & Skills UI
│   └── control-plane/      # @swarm/control-plane — PlatformRuntime, SwarmOrchestrator, BoardService,
│                           #   ControlPlaneEventBus, Workspace ToolRegistry & Express /api/* router
├── packages/
│   ├── types/              # @swarm/types — Pure, browser-safe domain models, API DTOs & SsePayload
│   ├── ports/              # @swarm/ports — Hexagonal ports (ObjectStore, GitGateway, SandboxPool, AgentRuntimePort)
│   ├── fx-runtime/         # @swarm/fx-runtime — Native libfx adapter, ToolRegistry & SwarmFxPersistenceAdapter
│   ├── governance/         # @swarm/governance — Monotonic GrantPolicyRegistry, spawn bounds, live BudgetExceededError
│   ├── db-schemas/         # @swarm/db-schemas — Node 22 native SQLite cards + cursor-fenced fx_journal
│   ├── skills-sdk/         # @swarm/skills-sdk — Unified SkillRegistry (libfx/skills/node + injection scanner)
│   └── observability/      # @swarm/observability — OpenTelemetry-style execution spans
├── services/
│   ├── s3-store/           # @swarm/s3-store — Conditional-write (If-Match/If-None-Match) object store + disk hydration
│   ├── git-http-proxy/     # @swarm/git-http-proxy — Serialized out-of-VM Git proxy blocking main/--force pushes
│   └── tier1-unkernel/     # @swarm/tier1-unkernel — Isolated disk-backed Git sandboxes, scrubbed exec & CoW forks
├── evals/
│   └── runner/             # @swarm/evals-runner — 10-check end-to-end invariant, libfx & security verification suite
├── .skills/                # Versioned SKILL.md modules dynamically loaded into Coordinator prompts
├── deploy/                 # 12-Factor docker-compose.yml for containerized deployment
├── AGENTS.md               # Repository engineering contract (injected into Coordinator agents)
└── server.ts               # Express + Vite runtime entrypoint with graceful shutdown
```

## Quick Start

```bash
# Install dependencies
npm install

# Run the full-stack control plane + web app on port 3000
npm run dev

# Type-check (strict mode) and compile production assets
npm run typecheck
npm run build

# Run the 10-check architecture, libfx & security verification suite
npm run test
```

## Key Operational Flows

1. **Kanban Swarm Execution:** Create a task (`New Task` or press `N`) and launch the Coordinator agent (`gen:0`). The agent provisions an isolated Tier-1 Git sandbox, inspects/edits files, spawns bounded `gen:1` Replicas or Mutants with monotonically attenuated grants and tools, runs real `node --test` suites in a scrubbed environment, and opens a Human Review Gate with a unified Git diff.
2. **Live Steering & Cancellation:** Send mid-flight instructions directly into an active `libfx` turn, stop execution cleanly via **Stop Agent**, or inspect/re-run directly from the card drawer.
3. **Workspace & Git Inspector:** Jump straight from any Kanban card into its branch (`Workspace & Git` or press `2`) to inspect diffs, commit trailers, and run `node --test` on any branch.
4. **Self-Mutating `.skills/`:** Author or mutate `SKILL.md` modules (`Skills` or press `3`). Every mutation is enforced by the prompt-injection scanner and directory boundary guard before promotion to `.skills/` on disk.

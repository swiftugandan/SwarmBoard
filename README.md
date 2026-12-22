# SwarmBoard

**SwarmBoard** is a collaborative, autonomous agentic Kanban platform powered by Vercel's [`libfx`](https://github.com/vercel-labs/fx) runtime. Humans and specialized AI engineering agents work side by side on real Git branches inside isolated workspaces—with persistent team/agent identities and avatars, live mid-flight steering, bounded sub-agent delegation, prompt-injection-scanned `.skills/` updates, and human-gated merges into `main`.

## Highlights

- **Kanban Swarm Workflow (`Board`)**: Queue tasks, assign specialized agents and human owners, launch autonomous runs, watch live tool calls and test output stream over SSE, steer agents mid-turn without restarting, and review unified diffs before clicking **Approve & Merge**.
- **Human & Agent Profiles (`Settings`)**: Persistent identities with stable IDs (e.g., `hum-priya`, `hum-elena`, `agt-atlas`, `agt-nova`, `agt-veritas`), roles, avatars, agent specialties injected into system prompts, and optional per-agent model overrides.
- **Real Git & Isolated Workspaces (`Code`)**: Every task executes on a scoped branch (`agent/<workflowId>/main`) inside an isolated sandbox with scrubbed environment variables. Protected branch (`main`/`master`) and force-push attempts are blocked at the Git proxy layer.
- **Versioned Self-Mutating Skills (`Skills`)**: Manage Markdown skill modules in `.skills/`. Both human edits and agent-proposed skill updates pass a mandatory prompt-injection and path-boundary gate before promotion.
- **Workspace Settings & Admin Controls (`Settings`)**: Configure default model, per-task USD spend caps, sub-agent depth/concurrency limits, release idle sandboxes, and run `main` branch test suites.
- **Durable Persistence**: Native Node 22 SQLite (`node:sqlite` in WAL mode) for cards, events, profiles, workspace settings, and cursor-fenced `libfx` session journals, plus conditional-write object storage for audit logs.

## Monorepo Structure

```text
├── apps/
│   ├── web/                # @swarm/web — React 19 + Tailwind CSS v4 frontend (Board, Code, Skills, Settings)
│   └── control-plane/      # @swarm/control-plane — PlatformRuntime, SwarmOrchestrator, BoardService,
│                           #   ProfileService, WorkspaceSettingsService, EventBus, Express /api/* router & Dockerfile
├── packages/
│   ├── types/              # @swarm/types — Shared browser-safe domain types, DTOs & SSE event payloads
│   ├── ports/              # @swarm/ports — Hexagonal ports (ObjectStore, GitGateway, SandboxPool, Repositories)
│   ├── fx-runtime/         # @swarm/fx-runtime — Native libfx adapter, ToolRegistry & cursor-fenced persistence
│   ├── governance/         # @swarm/governance — Monotonic grant/tool attenuation, spawn bounds & tree USD budgets
│   ├── db-schemas/         # @swarm/db-schemas — Node 22 SQLite schema, WAL storage & startup crash recovery
│   ├── skills-sdk/         # @swarm/skills-sdk — libfx/skills/node loader, mutation authoring & injection scanner
│   └── observability/      # @swarm/observability — Structured execution trace spans
├── services/
│   ├── s3-store/           # @swarm/s3-store — Conditional-write (If-Match/If-None-Match) object store + disk mirror
│   ├── git-http-proxy/     # @swarm/git-http-proxy — Serialized Git proxy enforcing branch & force-push policies
│   └── tier1-unkernel/     # @swarm/tier1-unkernel — Isolated Git sandboxes, scrubbed test execution & CoW forks
├── evals/
│   └── runner/             # @swarm/evals-runner — 12-check end-to-end architecture, libfx & security test suite
├── scripts/
│   └── build-server.mjs    # esbuild bundler compiling @swarm/control-plane into dist/server-runtime.mjs
├── .skills/                # Versioned SKILL.md modules loaded into agent system prompts
├── deploy/
│   └── docker-compose.yml  # Production container orchestration with persistent volume & healthcheck
├── AGENTS.md               # Workspace engineering contract injected into autonomous agents
├── server.ts               # Unified Express entrypoint (Vite middleware in dev; native Node 22 bundle in prod)
└── LICENSE                 # MIT License
```

## Prerequisites

- **Node.js 22+** (uses native `node:sqlite` and ESM execution)
- **Git** available on `PATH` (used for isolated sandbox clones, diffs, and branch merges)

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Configure environment variables (optional — works in local mode without a key)
cp .env.example .env

# 3. Start development server (Express control plane + Vite middleware on port 3000)
npm run dev
```

Open `http://localhost:3000`.

### Available Scripts

| Script | Description |
| :--- | :--- |
| `npm run dev` | Starts the development server with live TypeScript (`tsx server.ts`) and Vite middleware on port `3000`. |
| `npm run build` | Builds both the production frontend SPA (`dist/`) and standalone Node 22 server bundle (`dist/server-runtime.mjs`). |
| `npm run start` | Boots the production server natively via `node server.ts` (requires `npm run build` first). |
| `npm run test` | Runs the 12-check end-to-end architecture, `libfx`, governance, profiles, and security verification suite. |
| `npm run typecheck` | Runs strict TypeScript type-checking (`tsc --noEmit`) across all workspaces. |
| `npm run lint` | Alias for strict TypeScript validation (`tsc --noEmit`). |
| `npm run clean` | Removes build outputs (`dist/`). |

## Environment Variables

| Variable | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `GEMINI_API_KEY` | For live AI runs | *(unset)* | Server-side Gemini API key used by `libfx` (never exposed to browser or agent sandboxes). |
| `SWARM_MODEL` | No | `gemini-3-flash-preview` | Default model used for autonomous agent turns (overridable in Settings or per agent profile). |
| `SWARM_API_TOKEN` | No | *(unset)* | Optional Bearer token required on `/api/*` endpoints (except `/api/health`) for production deployments. |
| `SWARM_DATA_DIR` | No | `./.data` | Directory for persisted SQLite database, Git origin repo, sandboxes, and S3 audit mirror. |
| `PORT` | No | `3000` | HTTP port the Express server listens on. |
| `NODE_ENV` | No | `development` | Set to `production` to serve built static assets with production caching and error handling. |

## Production & Docker Deployment

### Native Node.js Production Run

```bash
npm run build
NODE_ENV=production npm run start
```

### Docker Compose

```bash
docker compose -f deploy/docker-compose.yml up --build
```

The multi-stage container (`apps/control-plane/Dockerfile`):
- Builds both the Vite SPA and `dist/server-runtime.mjs`, then prunes dev dependencies.
- Runs as the non-root `node` user with `git` installed for isolated task workspaces.
- Persists SQLite, Git branches, and audit logs to `/app/.data`.
- Exposes a live `HEALTHCHECK` against `GET /api/health` and drains connections/sandboxes/SQLite cleanly on `SIGTERM`.

## Control Plane API Overview

| Endpoint | Purpose |
| :--- | :--- |
| `GET /api/health` | Readiness & runtime counts (exempt from `SWARM_API_TOKEN`). |
| `GET /api/stream` | Live Server-Sent Events stream with `Last-Event-ID` monotonic replay. |
| `GET /api/board` | Lists Kanban cards, active run timers, and workspace summary counts. |
| `POST /api/cards` | Creates a task with agent/owner assignment, budget cap, and depth bounds. |
| `PATCH /api/cards/:id/assign` | Reassigns a card's agent (when idle) or human owner. |
| `POST /api/cards/:id/start` / `rerun` / `cancel` | Starts, re-runs, or cancels an autonomous agent execution. |
| `POST /api/cards/:id/steer` | Sends a live human steering message into an active or paused task. |
| `POST /api/cards/:id/approve-merge` | Merges the task branch into `main`, optionally promotes a safe skill draft, and archives JSONL audit logs. |
| `GET/POST/PUT/DELETE /api/profiles` | Full CRUD for human and agent profiles, IDs, specialties, and avatars. |
| `GET /api/repo/overview`, `GET/PUT /api/repo/file`, `POST /api/repo/test` | Branch inspector, `main` file editor, and sandboxed `node --test` runner. |
| `GET /api/skills`, `POST /api/skills/mutate`, `POST /api/skills/save` | Versioned `.skills/` management with mandatory prompt-injection scanning. |
| `GET/PUT /api/settings`, `GET /api/admin/overview`, `POST /api/admin/release-idle-sandboxes` | Workspace defaults and routine admin maintenance. |

## Keyboard Shortcuts

- `1` / `2` / `3` / `4` — Switch between **Board**, **Code**, **Skills**, and **Settings**
- `N` — Open **New Task** dialog (while on the Board)
- `Escape` — Close open dropdowns, modals, or the Task Inspector drawer

## Security Guardrails

- **Credential Isolation**: API keys stay strictly in server `process.env` and are scrubbed from sandboxed child processes.
- **Git Branch Protection**: Direct pushes to `main`/`master` and `--force` history rewrites are blocked at the proxy.
- **Monotonic Attenuation**: Delegated sub-agents only receive a strict subset of parent grants and tools, bounded by depth, concurrency, and hierarchical USD spend caps.
- **Input & Profile Safety**: Parameterized SQLite queries, origin verification on mutating requests, optional timing-safe Bearer auth, avatar URL validation, and prompt-injection scanning on all skill edits.

## License

This project is licensed under the [MIT License](./LICENSE).

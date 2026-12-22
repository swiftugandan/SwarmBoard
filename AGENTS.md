# AGENTS.md — Repository Engineering Contract

## Monorepo Layout
- `apps/web` — React 19 + Tailwind CSS Kanban, Workspace & Git, and Skills UI (imports browser-safe DTOs exclusively from `@swarm/types`).
- `apps/control-plane` — `PlatformRuntime`, `SwarmOrchestrator`, `BoardService`, `ControlPlaneEventBus`, declarative workspace `ToolRegistry`, and Express `/api/*` router with `Last-Event-ID` SSE replay.
- `packages/{types,ports,fx-runtime,governance,db-schemas,skills-sdk,observability}` — Pure types, hexagonal ports, native `libfx` adapter (`ToolRegistry`, `SwarmFxPersistenceAdapter`), monotonic `GrantPolicyRegistry` & live budget enforcement, SQLite persistence, unified `SkillRegistry`, and execution spans.
- `services/{s3-store,git-http-proxy,tier1-unkernel}` — Conditional-write object storage with disk hydration, serialized out-of-VM Git Smart-HTTP proxy, and isolated disk-backed Tier-1 sandboxes.
- `evals/runner` — 10-check end-to-end invariant, `libfx` fencing, and security verification suite (`npm run test`).

## Architectural & Security Invariants
1. **Zero-Secret Durable State:** Never persist OAuth tokens, GitHub PATs, or model API keys in SQLite journals, S3 checkpoints, sandbox environments, or client bundles.
2. **Monotonic Capability Attenuation:** Every delegated child Replica or Mutant (`gen+1`) must register a strictly narrowed `GrantSetPolicy` via `GrantPolicyRegistry` and a strictly narrowed `ToolRegistry` subset.
3. **Out-of-VM Git Enforcement:** Direct pushes to `main` and `--force` pushes are blocked by `HostGitSmartHttpProxy`. All agent commits carry session, workflow, skill SHA, and audit log trailers.
4. **Enforced Skill Safety:** Newly mutated `.skills/` entries must pass `scanSkillForPromptInjection` and strict path containment inside `SkillRegistry.promoteMarkdown()` before reaching disk.
5. **Target Workspace Code Standards:** Write clean Node.js 22 ESM (`.mjs`) modules with zero external runtime dependencies and deterministic `node:test` + `node:assert/strict` unit tests under `tests/*.test.mjs`.
6. **Verify Before Hand-off:** Run `run_tests` (full suite, `exitCode === 0`) and inspect `get_diff` before handing a card to `needs_human`. Use `request_human_input` only when genuinely blocked on a product decision.

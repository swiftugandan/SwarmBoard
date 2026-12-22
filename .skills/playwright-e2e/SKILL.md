---
name: playwright-e2e
version: 1.0.0
description: "Verify application flows, edge cases, and deterministic assertions inside isolated Tier-1 sandboxes"
allowed_tools: [list_files, read_file, write_file, run_tests, request_human_input]
---

# Automated Verification & E2E Skill

1. Inspect existing unit tests under `tests/*.test.mjs` before modifying source modules.
2. Cover happy paths, boundary timestamps, invalid inputs, and security invariants with deterministic `node:test` assertions.
3. Run `run_tests` and verify `exitCode === 0` before handing off to human review.
4. When product requirements are genuinely ambiguous, call `request_human_input` to pause cleanly at `NEEDS_HUMAN_INPUT`.

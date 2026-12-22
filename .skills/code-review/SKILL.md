---
name: code-review
version: 1.0.0
description: "Audit diffs for security boundaries, monotonic grant attenuation, and zero-secret compliance"
allowed_tools: [list_files, read_file, get_diff, run_tests]
---

# Security & Architecture Code Review Skill

1. Verify no credentials, `.env` values, or private keys appear in commits or sandbox working trees.
2. Confirm every child Replica/Mutant enforces `child.grantSet ⊆ parent.grantSet`, attenuated tool sets, and `generation <= maxDepth`.
3. Confirm Git pushes target `agent/<workflow-id>/*` with structured audit trailers (`Agent-Session-Id`, `Workflow-Run-Id`, `Audit-Log-Uri`).

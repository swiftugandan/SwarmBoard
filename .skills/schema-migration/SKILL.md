---
name: schema-migration
version: 1.0.0
description: "Author backward-compatible SQLite migrations for ControlPlaneDatabase and durable libfx journals"
allowed_tools: [list_files, read_file, write_file, run_tests, get_diff]
---

# Zero-Downtime SQLite Schema Migration Skill

1. All `ControlPlaneDatabase` SQLite schema updates must be additive (`CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ... ADD COLUMN`) to preserve existing `.data/control-plane.sqlite` state across restarts.
2. Never persist raw API keys, OAuth tokens, or ephemeral Git credentials in `fx_journal`, `fx_checkpoints`, or `kanban_cards`.
3. Preserve strictly monotonic sequence ordering for `fx_journal` cursor fencing and SSE `eventSeq` replay.

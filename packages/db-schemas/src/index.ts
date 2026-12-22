import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  ActorProfile,
  AgentActivityEvent,
  CardExecutionArtifacts,
  KanbanCard,
  WorkspaceSettings,
} from '@swarm/types';
import type {
  CardRepository,
  FxCheckpointRecord,
  FxJournalEntryRecord,
  FxJournalStore,
  ProfileRepository,
  WorkspaceSettingsRepository,
} from '@swarm/ports';

export type {
  AgentActivityEvent,
  CardExecutionArtifacts,
};

export class JournalCursorConflictError extends Error {
  readonly expectedCursor: string | null;
  readonly actualCursor: string | null;

  constructor(expectedCursor: string | null, actualCursor: string | null) {
    super(
      `Journal cursor fenced: expected=${expectedCursor ?? 'null'}, actual=${actualCursor ?? 'null'}`
    );
    this.name = 'JournalCursorConflictError';
    this.expectedCursor = expectedCursor;
    this.actualCursor = actualCursor;
  }
}

/**
 * Durable SQLite storage for the control plane (Node 22 native node:sqlite DatabaseSync).
 * Implements both CardRepository (Kanban cards, artifacts, activity events)
 * and FxJournalStore (durable libfx append-only session journals + binary checkpoints with fencing).
 */
export class ControlPlaneDatabase
  implements CardRepository, FxJournalStore, WorkspaceSettingsRepository, ProfileRepository
{
  private db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS kanban_cards (
        card_id TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS card_artifacts (
        card_id TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS agent_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL,
        card_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        agent_label TEXT NOT NULL,
        kind TEXT NOT NULL,
        summary TEXT NOT NULL,
        detail TEXT,
        timestamp INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_events_card ON agent_events(card_id, seq);

      CREATE TABLE IF NOT EXISTS fx_journal (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        cursor TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        data BLOB NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE(session_id, idempotency_key)
      );
      CREATE INDEX IF NOT EXISTS idx_fx_journal_session ON fx_journal(session_id, seq);

      CREATE TABLE IF NOT EXISTS fx_checkpoints (
        session_id TEXT PRIMARY KEY,
        through_cursor TEXT NOT NULL,
        data BLOB NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workspace_settings (
        settings_key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS actor_profiles (
        profile_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    // Backwards-compatible migration: ensure agent_events has actor_id column
    const cols = this.db.prepare('PRAGMA table_info(agent_events)').all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'actor_id')) {
      this.db.exec('ALTER TABLE agent_events ADD COLUMN actor_id TEXT');
    }
  }

  saveCard(card: KanbanCard): void {
    this.db
      .prepare(
        `INSERT INTO kanban_cards (card_id, payload_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(card_id) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`
      )
      .run(card.id, JSON.stringify(card), card.updatedAt);
  }

  loadAllCards(): KanbanCard[] {
    const rows = this.db
      .prepare('SELECT payload_json FROM kanban_cards ORDER BY updated_at DESC')
      .all() as Array<{ payload_json: string }>;
    return rows.map((r) => JSON.parse(r.payload_json) as KanbanCard);
  }

  deleteCard(cardId: string): void {
    this.db.prepare('DELETE FROM kanban_cards WHERE card_id = ?').run(cardId);
    this.db.prepare('DELETE FROM card_artifacts WHERE card_id = ?').run(cardId);
    this.db.prepare('DELETE FROM agent_events WHERE card_id = ?').run(cardId);
  }

  saveArtifacts(artifacts: CardExecutionArtifacts): void {
    this.db
      .prepare(
        `INSERT INTO card_artifacts (card_id, payload_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(card_id) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`
      )
      .run(artifacts.cardId, JSON.stringify(artifacts), Date.now());
  }

  getArtifacts(cardId: string): CardExecutionArtifacts {
    const row = this.db
      .prepare('SELECT payload_json FROM card_artifacts WHERE card_id = ?')
      .get(cardId) as { payload_json: string } | undefined;
    if (!row) {
      return {
        cardId,
        unifiedDiff: '',
        lastTestOutput: '',
        lastTestPassed: null,
        activeSandboxId: null,
        mergedCommitSha: null,
        mutatedSkillDraft: null,
      };
    }
    return JSON.parse(row.payload_json) as CardExecutionArtifacts;
  }

  appendEvent(evt: AgentActivityEvent): void {
    this.db
      .prepare(
        `INSERT INTO agent_events (event_id, card_id, session_id, agent_label, actor_id, kind, summary, detail, timestamp)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        evt.id,
        evt.cardId,
        evt.sessionId,
        evt.agentLabel,
        evt.actorId ?? null,
        evt.kind,
        evt.summary,
        evt.detail ?? null,
        evt.timestamp
      );
  }

  getCardEvents(cardId: string, limit = 150): AgentActivityEvent[] {
    const rows = this.db
      .prepare(
        `SELECT event_id, card_id, session_id, agent_label, actor_id, kind, summary, detail, timestamp
         FROM agent_events
         WHERE card_id = ?
         ORDER BY seq ASC
         LIMIT ?`
      )
      .all(cardId, limit) as Array<{
      event_id: string;
      card_id: string;
      session_id: string;
      agent_label: string;
      actor_id: string | null;
      kind: AgentActivityEvent['kind'];
      summary: string;
      detail: string | null;
      timestamp: number;
    }>;

    return rows.map((r) => ({
      id: r.event_id,
      cardId: r.card_id,
      sessionId: r.session_id,
      agentLabel: r.agent_label,
      actorId: r.actor_id ?? undefined,
      kind: r.kind,
      summary: r.summary,
      detail: r.detail ?? undefined,
      timestamp: r.timestamp,
    }));
  }

  // --- FxJournalStore implementation (durable libfx persistence) ---

  loadJournal(sessionId: string): {
    checkpoint: FxCheckpointRecord | null;
    records: FxJournalEntryRecord[];
  } {
    const cpRow = this.db
      .prepare('SELECT session_id, through_cursor, data, updated_at FROM fx_checkpoints WHERE session_id = ?')
      .get(sessionId) as
      | { session_id: string; through_cursor: string; data: Uint8Array; updated_at: number }
      | undefined;

    const checkpoint: FxCheckpointRecord | null = cpRow
      ? {
          sessionId: cpRow.session_id,
          through: cpRow.through_cursor,
          data: new Uint8Array(cpRow.data),
          updatedAt: cpRow.updated_at,
        }
      : null;

    const rows = this.db
      .prepare(
        `SELECT cursor, idempotency_key, data
         FROM fx_journal
         WHERE session_id = ?
         ORDER BY seq ASC`
      )
      .all(sessionId) as Array<{ cursor: string; idempotency_key: string; data: Uint8Array }>;

    const allRecords: FxJournalEntryRecord[] = rows.map((r) => ({
      cursor: r.cursor,
      idempotencyKey: r.idempotency_key,
      data: new Uint8Array(r.data),
    }));

    if (!checkpoint) {
      return { checkpoint: null, records: allRecords };
    }

    const cpIdx = allRecords.findIndex((r) => r.cursor === checkpoint.through);
    const tail = cpIdx >= 0 ? allRecords.slice(cpIdx + 1) : allRecords;
    return { checkpoint, records: tail };
  }

  appendJournal(params: {
    sessionId: string;
    expectedCursor: string | null;
    idempotencyKey: string;
    data: Uint8Array;
  }): { cursor: string } {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      // Idempotent replay check
      const existing = this.db
        .prepare('SELECT cursor FROM fx_journal WHERE session_id = ? AND idempotency_key = ?')
        .get(params.sessionId, params.idempotencyKey) as { cursor: string } | undefined;
      if (existing) {
        this.db.exec('COMMIT');
        return { cursor: existing.cursor };
      }

      // Strict single-writer cursor fencing
      const latest = this.db
        .prepare('SELECT seq, cursor FROM fx_journal WHERE session_id = ? ORDER BY seq DESC LIMIT 1')
        .get(params.sessionId) as { seq: number; cursor: string } | undefined;
      const currentHead = latest?.cursor ?? null;

      if (params.expectedCursor !== currentHead) {
        // Allow expectedCursor to match checkpoint.through when journal was trimmed
        const cp = this.db
          .prepare('SELECT through_cursor FROM fx_checkpoints WHERE session_id = ?')
          .get(params.sessionId) as { through_cursor: string } | undefined;
        if (!(currentHead === null && cp && cp.through_cursor === params.expectedCursor)) {
          throw new JournalCursorConflictError(params.expectedCursor, currentHead);
        }
      }

      const nextSeq = (latest?.seq ?? 0) + 1;
      const nextCursor = `c-${nextSeq}-${Date.now().toString(36)}`;

      this.db
        .prepare(
          `INSERT INTO fx_journal (session_id, cursor, idempotency_key, data, created_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(params.sessionId, nextCursor, params.idempotencyKey, params.data, Date.now());

      this.db.exec('COMMIT');
      return { cursor: nextCursor };
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback error if not in transaction
      }
      throw err;
    }
  }

  saveCheckpoint(record: FxCheckpointRecord): void {
    this.db
      .prepare(
        `INSERT INTO fx_checkpoints (session_id, through_cursor, data, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           through_cursor = excluded.through_cursor,
           data = excluded.data,
           updated_at = excluded.updated_at`
      )
      .run(record.sessionId, record.through, record.data, record.updatedAt);
  }

  deleteSessionJournal(sessionId: string): void {
    this.db.prepare('DELETE FROM fx_journal WHERE session_id = ?').run(sessionId);
    this.db.prepare('DELETE FROM fx_checkpoints WHERE session_id = ?').run(sessionId);
  }

  // --- WorkspaceSettingsRepository implementation ---

  loadSettings(): WorkspaceSettings | null {
    const row = this.db
      .prepare('SELECT payload_json FROM workspace_settings WHERE settings_key = ?')
      .get('default') as { payload_json: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.payload_json) as WorkspaceSettings;
    } catch {
      return null;
    }
  }

  saveSettings(settings: WorkspaceSettings): void {
    this.db
      .prepare(
        `INSERT INTO workspace_settings (settings_key, payload_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(settings_key) DO UPDATE SET
           payload_json = excluded.payload_json,
           updated_at = excluded.updated_at`
      )
      .run('default', JSON.stringify(settings), settings.updatedAt);
  }

  // --- ProfileRepository implementation ---

  loadAllProfiles(): ActorProfile[] {
    const rows = this.db
      .prepare('SELECT payload_json FROM actor_profiles ORDER BY kind DESC, updated_at ASC')
      .all() as Array<{ payload_json: string }>;
    const out: ActorProfile[] = [];
    for (const r of rows) {
      try {
        out.push(JSON.parse(r.payload_json) as ActorProfile);
      } catch {
        // skip malformed row
      }
    }
    return out;
  }

  saveProfile(profile: ActorProfile): void {
    this.db
      .prepare(
        `INSERT INTO actor_profiles (profile_id, kind, payload_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(profile_id) DO UPDATE SET
           kind = excluded.kind,
           payload_json = excluded.payload_json,
           updated_at = excluded.updated_at`
      )
      .run(profile.id, profile.kind, JSON.stringify(profile), profile.updatedAt);
  }

  deleteProfile(profileId: string): void {
    this.db.prepare('DELETE FROM actor_profiles WHERE profile_id = ?').run(profileId);
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // ignore if already closed
    }
  }
}

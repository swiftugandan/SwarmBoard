import {
  FxFencedError,
  type Persistence,
  type PersistenceLoadResult,
} from 'libfx';
import type { FxJournalStore, ObjectStore } from '@swarm/ports';
import { JournalCursorConflictError } from '@swarm/db-schemas';

const FORBIDDEN_SECRET_PATTERNS: readonly RegExp[] = [
  /oauth_vault_[A-Za-z0-9_-]{4,}/,
  /ghs_ephemeral_[A-Za-z0-9_-]{4,}/,
  /AIza[0-9A-Za-z_-]{20,}/,
];

/**
 * Enforces SwarmBoard's zero-secret persistence invariant:
 * No raw OAuth vault tokens, ephemeral Git tokens, or Gemini API keys may ever be written
 * into durable libfx journals or S3 checkpoints.
 */
export function assertZeroSecretPayload(bytes: Uint8Array, label: string): void {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
  for (const pattern of FORBIDDEN_SECRET_PATTERNS) {
    if (pattern.test(text)) {
      throw new Error(`Zero-secret invariant violated in ${label}: matched forbidden credential pattern`);
    }
  }
}

export function sanitizeSecretString(text: string): string {
  let clean = text;
  for (const pattern of FORBIDDEN_SECRET_PATTERNS) {
    clean = clean.replace(new RegExp(pattern.source, 'g'), '[REDACTED_CREDENTIAL]');
  }
  return clean;
}

/**
 * SwarmFxPersistenceAdapter bridges libfx's Persistence interface to:
 * 1. SQLite FxJournalStore (optimistically cursor-fenced WAL journal + latest checkpoint)
 * 2. Optional S3 ObjectStore mirror for checkpoints using conditional If-Match ETags
 *
 * When a stale process attempts to append against an outdated cursor, JournalCursorConflictError
 * is translated into libfx's native FxFencedError (code: 'FX_FENCED').
 */
export class SwarmFxPersistenceAdapter implements Persistence {
  readonly sessionId: string;
  private readonly journalStore: FxJournalStore;
  private readonly objectStore?: ObjectStore;
  private lastCheckpointEtag: string | null = null;

  constructor(params: {
    sessionId: string;
    journalStore: FxJournalStore;
    objectStore?: ObjectStore;
  }) {
    this.sessionId = params.sessionId;
    this.journalStore = params.journalStore;
    this.objectStore = params.objectStore;
  }

  private get s3CheckpointKey(): string {
    return `fx-checkpoints/${this.sessionId}/latest.bin`;
  }

  async load(): Promise<PersistenceLoadResult> {
    const loaded = this.journalStore.loadJournal(this.sessionId);

    if (this.objectStore) {
      const mirrored = this.objectStore.getObject(this.s3CheckpointKey);
      this.lastCheckpointEtag = mirrored?.etag ?? null;
    }

    const result: PersistenceLoadResult = {};
    if (loaded.checkpoint) {
      result.checkpoint = {
        data: loaded.checkpoint.data,
        through: loaded.checkpoint.through,
      };
    }
    if (loaded.records.length > 0) {
      result.journal = loaded.records.map((r) => ({
        cursor: r.cursor,
        data: r.data,
      }));
    }
    return result;
  }

  async append(input: Parameters<Persistence['append']>[0]): Promise<{ cursor: string }> {
    assertZeroSecretPayload(input.data, `fx-journal(${this.sessionId})`);

    try {
      return this.journalStore.appendJournal({
        sessionId: this.sessionId,
        expectedCursor: input.expected,
        idempotencyKey: input.idempotencyKey,
        data: input.data,
      });
    } catch (err) {
      if (
        err instanceof JournalCursorConflictError ||
        (err instanceof Error && (err as { code?: string }).code === 'FX_FENCED')
      ) {
        throw new FxFencedError(err.message);
      }
      throw err;
    }
  }

  async saveCheckpoint(input: { through: string; data: Uint8Array }): Promise<void> {
    assertZeroSecretPayload(input.data, `fx-checkpoint(${this.sessionId})`);

    this.journalStore.saveCheckpoint({
      sessionId: this.sessionId,
      through: input.through,
      data: input.data,
      updatedAt: Date.now(),
    });

    if (this.objectStore) {
      try {
        const stored = this.objectStore.putObject(
          this.s3CheckpointKey,
          Buffer.from(input.data),
          {
            contentType: 'application/octet-stream',
            ...(this.lastCheckpointEtag ? { ifMatch: this.lastCheckpointEtag } : {}),
          }
        );
        this.lastCheckpointEtag = stored.etag;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes('412') || message.includes('Precondition')) {
          throw new FxFencedError(`S3 checkpoint ETag fence conflict for ${this.sessionId}: ${message}`);
        }
        throw err;
      }
    }
  }
}

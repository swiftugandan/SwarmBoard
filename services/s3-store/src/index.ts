import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ObjectStore,
  PutObjectOptions,
  StoredObjectVersion,
} from '@swarm/ports';

export type { StoredObjectVersion };

export class ConditionalWriteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConditionalWriteError';
  }
}

/**
 * S3 / R2-compatible Object Storage implementing @swarm/ports ObjectStore:
 * - Conditional Writes (If-Match / If-None-Match) for single-writer checkpoint fencing
 * - Object Versioning for audit & recovery
 * - Durable disk mirror directory (persistDir) with automatic startup hydration
 */
export class S3ConditionalStore implements ObjectStore {
  private versions = new Map<string, StoredObjectVersion[]>();
  private persistDir: string | null;

  constructor(options?: { persistDir?: string }) {
    this.persistDir = options?.persistDir ?? null;
    if (this.persistDir) {
      fs.mkdirSync(this.persistDir, { recursive: true });
      this.hydrateFromDisk(this.persistDir);
    }
  }

  private hydrateFromDisk(rootDir: string, subDir = ''): void {
    const target = subDir ? path.join(rootDir, subDir) : rootDir;
    if (!fs.existsSync(target)) return;
    for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
      const rel = subDir ? `${subDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        this.hydrateFromDisk(rootDir, rel);
      } else {
        const full = path.join(rootDir, rel);
        const body = fs.readFileSync(full);
        const stat = fs.statSync(full);
        const etag = crypto.createHash('sha256').update(body).digest('hex').slice(0, 16);
        const contentType = rel.endsWith('.json')
          ? 'application/json'
          : rel.endsWith('.jsonl')
            ? 'application/x-ndjson'
            : 'application/octet-stream';
        this.versions.set(rel, [
          {
            versionId: 'v1-disk',
            etag,
            contentType,
            body,
            createdAt: Math.floor(stat.mtimeMs),
          },
        ]);
      }
    }
  }

  private mirrorToDisk(key: string, body: Buffer): void {
    if (!this.persistDir) return;
    const safeRel = key.replace(/^\/+/, '').replace(/\.\./g, '_');
    const resolvedBase = path.resolve(this.persistDir);
    const full = path.resolve(resolvedBase, safeRel);
    if (!full.startsWith(resolvedBase + path.sep)) {
      throw new Error(`Invalid object storage key: "${key}"`);
    }
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body);
  }

  putObject(key: string, body: Buffer | string, options?: PutObjectOptions): StoredObjectVersion {
    const history = this.versions.get(key) ?? [];
    const current = history.length > 0 ? history[history.length - 1] : null;

    if (options?.ifNoneMatch === '*' && current !== null) {
      throw new ConditionalWriteError(`Precondition failed (If-None-Match: *) for key "${key}"`);
    }
    if (options?.ifMatch !== undefined) {
      if (!current || current.etag !== options.ifMatch) {
        throw new ConditionalWriteError(
          `Precondition failed (If-Match: ${options.ifMatch}) for key "${key}"; current=${current?.etag ?? 'none'}`
        );
      }
    }

    const buf = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
    const etag = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
    const version: StoredObjectVersion = {
      versionId: `v${history.length + 1}-${crypto.randomBytes(3).toString('hex')}`,
      etag,
      contentType: options?.contentType ?? 'application/octet-stream',
      body: buf,
      createdAt: Date.now(),
    };
    history.push(version);
    this.versions.set(key, history);
    this.mirrorToDisk(key, buf);
    return version;
  }

  getObject(key: string, versionId?: string): StoredObjectVersion | null {
    const history = this.versions.get(key);
    if (!history || history.length === 0) return null;
    if (versionId) {
      return history.find((v) => v.versionId === versionId) ?? null;
    }
    return history[history.length - 1];
  }

  listVersions(key: string): Array<{ versionId: string; etag: string; bytes: number; createdAt: number }> {
    const history = this.versions.get(key) ?? [];
    return history.map((v) => ({
      versionId: v.versionId,
      etag: v.etag,
      bytes: v.body.byteLength,
      createdAt: v.createdAt,
    }));
  }

  listKeys(prefix = ''): string[] {
    return Array.from(this.versions.keys()).filter((k) => k.startsWith(prefix));
  }
}

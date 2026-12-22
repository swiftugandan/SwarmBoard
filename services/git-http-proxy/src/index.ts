import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { RepoCommitInfo } from '@swarm/types';
import type {
  ActiveSandboxLease,
  GitCommitRecord,
  GitGateway,
  GitPushResult,
  MergeResult,
  SandboxPushParams,
} from '@swarm/ports';
import { validateGitPushPolicy } from '@swarm/governance';

export type { ActiveSandboxLease, GitCommitRecord, GitPushResult, MergeResult, RepoCommitInfo };

const STARTER_REPO_FILES: Record<string, string> = {
  'package.json':
    JSON.stringify(
      {
        name: 'acme-platform-service',
        version: '1.0.0',
        type: 'module',
        scripts: {
          test: 'node --test tests/*.test.mjs',
        },
      },
      null,
      2
    ) + '\n',
  'README.md': `# Acme Platform Service

Target application repository managed by SwarmBoard's autonomous agentic platform.
Agents work on isolated \`agent/<workflowId>/*\` branches, execute real \`node --test\` suites,
and submit diffs for human review before merging into \`main\`.
`,
  'src/auth.mjs': `import crypto from 'node:crypto';

export function createSessionToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function verifyWebhookHmac(payload, signatureHex, secret) {
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(signatureHex || ''), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
`,
  'src/rateLimiter.mjs': `export class FixedWindowRateLimiter {
  constructor({ maxRequests = 60, windowMs = 60_000 } = {}) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
    this.buckets = new Map();
  }

  check(key, now = Date.now()) {
    const entry = this.buckets.get(key);
    if (!entry || now - entry.windowStart >= this.windowMs) {
      this.buckets.set(key, { count: 1, windowStart: now });
      return { allowed: true, remaining: this.maxRequests - 1 };
    }
    if (entry.count >= this.maxRequests) {
      return { allowed: false, remaining: 0, retryAfterMs: this.windowMs - (now - entry.windowStart) };
    }
    entry.count += 1;
    return { allowed: true, remaining: this.maxRequests - entry.count };
  }
}
`,
  'tests/core.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createSessionToken, verifyWebhookHmac } from '../src/auth.mjs';
import { FixedWindowRateLimiter } from '../src/rateLimiter.mjs';

test('createSessionToken returns base64url token', () => {
  const token = createSessionToken(24);
  assert.ok(token.length >= 32);
  assert.match(token, /^[A-Za-z0-9_-]+$/);
});

test('verifyWebhookHmac validates matching signatures and rejects tampered payloads', () => {
  const secret = 'test-secret-key';
  const body = JSON.stringify({ event: 'card.completed' });
  const sig = crypto.createHmac('sha256', secret).update(body).digest('hex');
  assert.equal(verifyWebhookHmac(body, sig, secret), true);
  assert.equal(verifyWebhookHmac(body + ' ', sig, secret), false);
});

test('FixedWindowRateLimiter enforces maxRequests per window', () => {
  const limiter = new FixedWindowRateLimiter({ maxRequests: 2, windowMs: 1000 });
  assert.equal(limiter.check('ip-1', 100).allowed, true);
  assert.equal(limiter.check('ip-1', 200).allowed, true);
  assert.equal(limiter.check('ip-1', 300).allowed, false);
  assert.equal(limiter.check('ip-1', 1200).allowed, true);
});
`,
};

function scrubbedGitEnv(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: '/tmp',
    LANG: 'en_US.UTF-8',
  };
}

function sanitizeRepoRelativePath(baseDir: string, relativePath: string): string {
  const cleaned = relativePath.replace(/^\/+/, '');
  const resolvedBase = path.resolve(baseDir);
  const resolved = path.resolve(resolvedBase, cleaned);
  if (resolved !== resolvedBase && !resolved.startsWith(resolvedBase + path.sep)) {
    throw new Error(`Path traversal blocked: "${relativePath}"`);
  }
  const rel = path.relative(resolvedBase, resolved);
  if (!rel || rel.split(path.sep).includes('.git')) {
    throw new Error('Direct edits to .git metadata are blocked');
  }
  return resolved;
}

function assertSafeGitRef(ref: string): string {
  const trimmed = ref.trim();
  if (!trimmed || trimmed.startsWith('-') || trimmed.includes('..') || !/^[a-zA-Z0-9._/-]+$/.test(trimmed)) {
    throw new Error(`Invalid Git branch or ref: "${ref}"`);
  }
  return trimmed;
}

/**
 * Host-Side Git Smart-HTTP Proxy & Workspace Origin Repository Manager implementing @swarm/ports GitGateway:
 * - Always backed by a real Git repository on disk (originRepoDir)
 * - Zero GitHub PATs or App private keys inside guest sandboxes
 * - Validates active sandbox lease & tenant claim on every push
 * - Enforces branch allowlist (agent/<workflow-id>/*), blocks main & --force
 * - Serializes working-tree mutations (human commits, merges, branch deletions) via an async mutex
 */
export class HostGitSmartHttpProxy implements GitGateway {
  readonly originRepoDir: string;
  private leases = new Map<string, ActiveSandboxLease>();
  private blockedAttempts: Array<{ sandboxId: string; branch: string; reason: string; timestamp: number }> = [];
  private repoLock: Promise<void> = Promise.resolve();

  constructor(options: { originRepoDir: string }) {
    this.originRepoDir = options.originRepoDir;
    this.ensureOriginRepoInitialized(this.originRepoDir);
  }

  private async withRepoLock<T>(fn: () => T | Promise<T>): Promise<T> {
    const previous = this.repoLock;
    let release!: () => void;
    this.repoLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private runGitSync(cwd: string, args: string[]): string {
    return execFileSync('git', args, {
      cwd,
      env: scrubbedGitEnv(),
      encoding: 'utf8',
      timeout: 15_000,
    }).trim();
  }

  private ensureOriginRepoInitialized(repoDir: string): void {
    const gitDir = path.join(repoDir, '.git');
    if (fs.existsSync(gitDir)) return;
    fs.mkdirSync(repoDir, { recursive: true });
    this.runGitSync(repoDir, ['init', '-b', 'main']);
    this.runGitSync(repoDir, ['config', 'user.name', 'Platform Bot']);
    this.runGitSync(repoDir, ['config', 'user.email', 'platform@acme.local']);

    for (const [relPath, content] of Object.entries(STARTER_REPO_FILES)) {
      const fullPath = path.join(repoDir, relPath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, content, 'utf8');
    }

    this.runGitSync(repoDir, ['add', '-A']);
    this.runGitSync(repoDir, ['commit', '-m', 'chore: initialize workspace repository']);
  }

  registerLease(lease: ActiveSandboxLease): void {
    this.leases.set(lease.sandboxId, lease);
  }

  revokeLease(sandboxId: string): void {
    this.leases.delete(sandboxId);
  }

  pushFromSandbox(params: SandboxPushParams): GitPushResult {
    const lease = this.leases.get(params.sandboxId);
    if (!lease || lease.expiresAt < Date.now()) {
      const reason = `Invalid or expired sandbox lease for "${params.sandboxId}"`;
      this.blockedAttempts.push({ sandboxId: params.sandboxId, branch: params.branch, reason, timestamp: Date.now() });
      return { allowed: false, reason };
    }

    if (lease.tenantId !== params.tenantId) {
      const reason = `Tenant mismatch on Git push: expected "${lease.tenantId}", got "${params.tenantId}"`;
      this.blockedAttempts.push({ sandboxId: params.sandboxId, branch: params.branch, reason, timestamp: Date.now() });
      return { allowed: false, reason };
    }

    const policy = validateGitPushPolicy({
      branch: params.branch,
      force: params.force,
      allowedPrefix: lease.allowedBranchPrefix,
    });

    if (!policy.allowed) {
      this.blockedAttempts.push({
        sandboxId: params.sandboxId,
        branch: params.branch,
        reason: policy.reason || 'Policy blocked',
        timestamp: Date.now(),
      });
      return { allowed: false, reason: policy.reason };
    }

    if (!fs.existsSync(params.sandboxDir)) {
      const reason = `Sandbox working tree not found: "${params.sandboxDir}"`;
      this.blockedAttempts.push({ sandboxId: params.sandboxId, branch: params.branch, reason, timestamp: Date.now() });
      return { allowed: false, reason };
    }

    const mintedShortLivedTokenId = `ghs_ephemeral_${crypto.randomBytes(6).toString('hex')}`;
    const trailers = {
      'Agent-Session-Id': lease.sessionId,
      'Workflow-Run-Id': lease.workflowId,
      'Audit-Log-Uri': params.auditLogUri,
      ...(params.skillSha ? { 'Skill-Sha': params.skillSha } : {}),
      ...(params.generation !== undefined ? { Generation: String(params.generation) } : {}),
    };

    let sha: string;
    try {
      this.runGitSync(params.sandboxDir, ['add', '-A']);
      const status = this.runGitSync(params.sandboxDir, ['status', '--porcelain']);
      if (status) {
        const trailerLines = Object.entries(trailers).map(([k, v]) => `${k}: ${v}`);
        const fullMsg = [params.message, '', ...trailerLines].join('\n');
        this.runGitSync(params.sandboxDir, ['commit', '-m', fullMsg]);
      }
      sha = this.runGitSync(params.sandboxDir, ['rev-parse', '--short', 'HEAD']);
      this.runGitSync(params.sandboxDir, ['push', 'origin', `${params.branch}:${params.branch}`]);
    } catch (err) {
      const reason = `Git push failed: ${err instanceof Error ? err.message : String(err)}`;
      this.blockedAttempts.push({
        sandboxId: params.sandboxId,
        branch: params.branch,
        reason,
        timestamp: Date.now(),
      });
      return { allowed: false, reason };
    }

    const commit: GitCommitRecord = {
      sha,
      branch: params.branch,
      message: params.message,
      filesChanged: params.filesChanged,
      trailers,
      committedAt: Date.now(),
    };

    return {
      allowed: true,
      commit,
      mintedShortLivedTokenId,
    };
  }

  listBranches(): string[] {
    const out = this.runGitSync(this.originRepoDir, ['branch', '--format=%(refname:short)']);
    return out
      .split('\n')
      .map((b) => b.trim())
      .filter(Boolean);
  }

  listRepoFiles(branch = 'main'): string[] {
    const safeBranch = assertSafeGitRef(branch);
    try {
      const out = this.runGitSync(this.originRepoDir, ['ls-tree', '-r', '--name-only', safeBranch]);
      return out
        .split('\n')
        .map((f) => f.trim())
        .filter(Boolean)
        .sort();
    } catch {
      return [];
    }
  }

  readRepoFile(filePath: string, branch = 'main'): string {
    const safeBranch = assertSafeGitRef(branch);
    const safeRel = filePath.replace(/^\/+/, '');
    if (!safeRel || safeRel.includes('..') || safeRel.startsWith('-') || safeRel.split('/').includes('.git')) {
      throw new Error('Invalid file path');
    }
    return this.runGitSync(this.originRepoDir, ['show', `${safeBranch}:${safeRel}`]);
  }

  async humanSaveRepoFile(filePath: string, content: string, commitMessage?: string): Promise<{ sha: string }> {
    return this.withRepoLock(() => {
      this.runGitSync(this.originRepoDir, ['checkout', 'main']);
      const full = sanitizeRepoRelativePath(this.originRepoDir, filePath);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, 'utf8');
      this.runGitSync(this.originRepoDir, ['add', full]);
      const status = this.runGitSync(this.originRepoDir, ['status', '--porcelain']);
      if (status) {
        this.runGitSync(this.originRepoDir, [
          'commit',
          '-m',
          commitMessage || `chore(human): update ${filePath}`,
        ]);
      }
      const sha = this.runGitSync(this.originRepoDir, ['rev-parse', '--short', 'HEAD']);
      return { sha };
    });
  }

  getUnifiedDiff(params: { branch?: string; sandboxDir?: string }): string {
    if (params.sandboxDir && fs.existsSync(params.sandboxDir)) {
      try {
        const porcelain = this.runGitSync(params.sandboxDir, ['status', '--porcelain']);
        for (const line of porcelain.split('\n')) {
          if (!line.startsWith('?? ')) continue;
          const rel = line.slice(3).trim();
          if (!rel || rel.endsWith('.env') || rel.includes('.env.') || rel.endsWith('.pem')) continue;
          this.runGitSync(params.sandboxDir, ['add', '-N', '--', rel]);
        }
        const committed = this.runGitSync(params.sandboxDir, ['diff', 'main...HEAD']);
        const unstaged = this.runGitSync(params.sandboxDir, ['diff']);
        return [committed, unstaged].filter(Boolean).join('\n').trim();
      } catch {
        return '';
      }
    }
    if (params.branch) {
      try {
        const safeBranch = assertSafeGitRef(params.branch);
        return this.runGitSync(this.originRepoDir, ['diff', `main...${safeBranch}`]);
      } catch {
        return '';
      }
    }
    return '';
  }

  async mergeAgentBranchIntoMain(branch: string, cardTitle: string): Promise<MergeResult> {
    return this.withRepoLock(() => {
      const safeBranch = assertSafeGitRef(branch);
      this.runGitSync(this.originRepoDir, ['checkout', 'main']);
      const branches = this.listBranches();
      if (!branches.includes(safeBranch)) {
        throw new Error(`Branch "${safeBranch}" not found in workspace repository`);
      }
      try {
        this.runGitSync(this.originRepoDir, [
          'merge',
          '--no-ff',
          safeBranch,
          '-m',
          `Merge branch '${safeBranch}' (${cardTitle.slice(0, 120)})`,
        ]);
        const sha = this.runGitSync(this.originRepoDir, ['rev-parse', '--short', 'HEAD']);
        return { merged: true, sha, message: `Merged ${safeBranch} into main at ${sha}` };
      } catch (err) {
        try {
          this.runGitSync(this.originRepoDir, ['merge', '--abort']);
        } catch {
          // ignore
        }
        throw new Error(
          `Merge conflict merging ${safeBranch} into main: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    });
  }

  async deleteBranch(branch: string): Promise<boolean> {
    return this.withRepoLock(() => {
      const safeBranch = assertSafeGitRef(branch);
      if (safeBranch === 'main' || safeBranch === 'master') return false;
      const existing = this.listBranches();
      if (!existing.includes(safeBranch)) return false;
      try {
        this.runGitSync(this.originRepoDir, ['checkout', 'main']);
        this.runGitSync(this.originRepoDir, ['branch', '-D', safeBranch]);
        return true;
      } catch {
        return false;
      }
    });
  }

  getCommitLog(branch = 'main', limit = 15): RepoCommitInfo[] {
    const safeBranch = assertSafeGitRef(branch);
    const boundedLimit = Math.max(1, Math.min(50, Math.floor(limit)));
    try {
      const fmt = '%H%x1f%h%x1f%an%x1f%ai%x1f%s%x1f%b%x1e';
      const out = this.runGitSync(this.originRepoDir, ['log', safeBranch, '-n', String(boundedLimit), `--format=${fmt}`]);
      return out
        .split('\x1e')
        .map((chunk) => chunk.trim())
        .filter(Boolean)
        .map((chunk) => {
          const [sha, shortSha, author, date, subject, body = ''] = chunk.split('\x1f');
          return { sha, shortSha, branch, author, date, subject, body: body.trim() };
        });
    } catch {
      return [];
    }
  }

  getBlockedAttempts() {
    return [...this.blockedAttempts];
  }
}

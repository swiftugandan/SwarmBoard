import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { truncateToolOutput, validateEgressHost } from '@swarm/governance';
import type {
  GitGateway,
  RealExecOutput,
  SandboxInstance,
  SandboxPool,
} from '@swarm/ports';

const execFileAsync = promisify(execFile);

export type UnkernelSandboxInstance = SandboxInstance;
export type { RealExecOutput };

function buildScrubbedSandboxEnv(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: '/tmp',
    LANG: 'en_US.UTF-8',
    NODE_ENV: 'test',
  };
}

function sanitizeSandboxPath(baseDir: string, relativePath: string): string {
  const cleaned = relativePath.replace(/^\/+/, '');
  const resolvedBase = path.resolve(baseDir);
  const resolved = path.resolve(resolvedBase, cleaned);
  if (resolved !== resolvedBase && !resolved.startsWith(resolvedBase + path.sep)) {
    throw new Error(`Path traversal blocked: "${relativePath}" escapes sandbox boundary`);
  }
  const rel = path.relative(resolvedBase, resolved);
  if (!rel || rel.split(path.sep).includes('.git')) {
    throw new Error('Direct edits to .git metadata are blocked');
  }
  return resolved;
}

/**
 * Tier-1 Isolated Sandbox Pool:
 * - Always backed by isolated local Git clones on disk (`sandboxesRootDir`)
 * - Fast Copy-on-Write (`forkCow`) cloning for gen:1 child sub-agents (strips .env/.pem secrets)
 * - Real scrubbed-environment Node.js / `node --test` execution (zero host API keys)
 * - Default-deny egress allowlist check (`kwnetConnect`) blocking metadata & untrusted hosts
 */
export class Tier1UnkernelPool implements SandboxPool {
  private instances = new Map<string, UnkernelSandboxInstance>();
  private gitProxy: GitGateway;
  private sandboxesRootDir: string;

  constructor(params: {
    gitProxy: GitGateway;
    sandboxesRootDir: string;
  }) {
    this.gitProxy = params.gitProxy;
    this.sandboxesRootDir = params.sandboxesRootDir;
    fs.mkdirSync(this.sandboxesRootDir, { recursive: true });
  }

  private runGitSync(cwd: string, args: string[]): string {
    return execFileSync('git', args, {
      cwd,
      env: buildScrubbedSandboxEnv(),
      encoding: 'utf8',
      timeout: 15_000,
    }).trim();
  }

  private listDiskFiles(rootDir: string, subDir = ''): string[] {
    const results: string[] = [];
    const target = subDir ? path.join(rootDir, subDir) : rootDir;
    if (!fs.existsSync(target)) return results;
    for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const rel = subDir ? `${subDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        results.push(...this.listDiskFiles(rootDir, rel));
      } else {
        results.push(rel);
      }
    }
    return results.sort();
  }

  provision(params: {
    sessionId: string;
    workflowId: string;
    tenantId: string;
    branch: string;
    checkoutRef?: string;
    egressAllowlist?: string[];
  }): UnkernelSandboxInstance {
    const start = Date.now();
    const id = `uk-${crypto.randomBytes(4).toString('hex')}`;
    const diskDir = path.join(this.sandboxesRootDir, id);

    this.runGitSync(this.sandboxesRootDir, ['clone', '--local', this.gitProxy.originRepoDir, diskDir]);
    this.runGitSync(diskDir, ['config', 'user.name', `Agent (${params.sessionId})`]);
    this.runGitSync(diskDir, ['config', 'user.email', `${params.sessionId}@agents.local`]);
    if (params.checkoutRef) {
      this.runGitSync(diskDir, ['checkout', params.checkoutRef]);
    } else {
      this.runGitSync(diskDir, ['checkout', '-B', params.branch]);
    }

    const guestRamMb = 512;
    const instance: UnkernelSandboxInstance = {
      id,
      sessionId: params.sessionId,
      workflowId: params.workflowId,
      tenantId: params.tenantId,
      branch: params.branch,
      vcpus: 1,
      guestRamMb,
      hostRamHeadroomMb: Math.ceil(guestRamMb * 2.5),
      bootMs: Math.max(1, Date.now() - start),
      diskDir,
      egressAllowlist: params.egressAllowlist ?? ['registry.npmjs.org', 'pypi.org'],
      createdAt: Date.now(),
      status: 'running',
    };

    this.instances.set(id, instance);

    this.gitProxy.registerLease({
      sandboxId: id,
      tenantId: params.tenantId,
      workflowId: params.workflowId,
      sessionId: params.sessionId,
      allowedBranchPrefix: `agent/${params.workflowId}/`,
      expiresAt: Date.now() + 3600_000,
    });

    return instance;
  }

  forkCow(
    parentSandboxId: string,
    childParams: {
      sessionId: string;
      workflowId: string;
      branch: string;
    }
  ): UnkernelSandboxInstance {
    const parent = this.instances.get(parentSandboxId);
    if (!parent || parent.status !== 'running' || !fs.existsSync(parent.diskDir)) {
      throw new Error(`Parent Tier-1 sandbox not active: ${parentSandboxId}`);
    }

    const start = Date.now();
    const id = `uk-cow-${crypto.randomBytes(4).toString('hex')}`;
    const diskDir = path.join(this.sandboxesRootDir, id);

    this.runGitSync(this.sandboxesRootDir, ['clone', '--local', parent.diskDir, diskDir]);
    this.runGitSync(diskDir, ['config', 'user.name', `Agent (${childParams.sessionId})`]);
    this.runGitSync(diskDir, ['config', 'user.email', `${childParams.sessionId}@agents.local`]);
    this.runGitSync(diskDir, ['remote', 'set-url', 'origin', this.gitProxy.originRepoDir]);
    this.runGitSync(diskDir, ['checkout', '-B', childParams.branch]);

    // Copy dirty non-secret working tree files from parent into isolated child sandbox
    for (const rel of this.listDiskFiles(parent.diskDir)) {
      if (rel.endsWith('.env') || rel.includes('.env.') || rel.endsWith('.pem')) continue;
      const src = path.join(parent.diskDir, rel);
      const dst = path.join(diskDir, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }

    const forked: UnkernelSandboxInstance = {
      ...parent,
      id,
      sessionId: childParams.sessionId,
      workflowId: childParams.workflowId,
      branch: childParams.branch,
      bootMs: Math.max(1, Date.now() - start),
      diskDir,
      createdAt: Date.now(),
      status: 'running',
    };
    this.instances.set(id, forked);

    this.gitProxy.registerLease({
      sandboxId: id,
      tenantId: parent.tenantId,
      workflowId: childParams.workflowId,
      sessionId: childParams.sessionId,
      allowedBranchPrefix: `agent/${childParams.workflowId}/`,
      expiresAt: Date.now() + 3600_000,
    });

    return forked;
  }

  getInstance(sandboxId: string): UnkernelSandboxInstance | undefined {
    return this.instances.get(sandboxId);
  }

  listFiles(sandboxId: string): string[] {
    const vm = this.instances.get(sandboxId);
    if (!vm) throw new Error(`Sandbox not found: ${sandboxId}`);
    return this.listDiskFiles(vm.diskDir);
  }

  writeFile(sandboxId: string, filePath: string, content: string): { path: string; bytes: number } {
    const vm = this.instances.get(sandboxId);
    if (!vm || vm.status !== 'running') throw new Error(`Sandbox not running: ${sandboxId}`);
    const full = sanitizeSandboxPath(vm.diskDir, filePath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
    return { path: filePath, bytes: Buffer.byteLength(content, 'utf8') };
  }

  readFile(sandboxId: string, filePath: string): string | null {
    const vm = this.instances.get(sandboxId);
    if (!vm) return null;
    const full = sanitizeSandboxPath(vm.diskDir, filePath);
    if (!fs.existsSync(full)) return null;
    return fs.readFileSync(full, 'utf8');
  }

  /**
   * Executes a real Node.js / Git command inside the isolated disk sandbox with scrubbed env (zero host secrets).
   */
  async execRealCommand(
    sandboxId: string,
    program: 'node' | 'git',
    args: string[],
    timeoutMs = 15_000
  ): Promise<RealExecOutput> {
    const vm = this.instances.get(sandboxId);
    if (!vm || vm.status !== 'running') throw new Error(`Tier-1 sandbox not active: ${sandboxId}`);
    if (program === 'git' && args[0] === 'push') {
      throw new Error('Direct git push from inside sandbox is forbidden; route via HostGitSmartHttpProxy.');
    }

    const start = Date.now();
    try {
      const { stdout, stderr } = await execFileAsync(program, args, {
        cwd: vm.diskDir,
        env: buildScrubbedSandboxEnv(),
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024,
      });
      const outCap = truncateToolOutput(stdout);
      const errCap = truncateToolOutput(stderr);
      return {
        exitCode: 0,
        stdout: outCap.text,
        stderr: errCap.text,
        durationMs: Date.now() - start,
        truncated: outCap.truncated || errCap.truncated,
      };
    } catch (err: unknown) {
      const execErr = err as { code?: number; stdout?: string; stderr?: string; message?: string };
      const outCap = truncateToolOutput(execErr.stdout || '');
      const errCap = truncateToolOutput(execErr.stderr || execErr.message || 'Command failed');
      return {
        exitCode: typeof execErr.code === 'number' ? execErr.code : 1,
        stdout: outCap.text,
        stderr: errCap.text,
        durationMs: Date.now() - start,
        truncated: outCap.truncated || errCap.truncated,
      };
    }
  }

  async runTestsOnBranch(branch = 'main'): Promise<RealExecOutput> {
    const validBranches = this.gitProxy.listBranches();
    if (!validBranches.includes(branch)) {
      throw new Error(`Unknown Git branch: "${branch}"`);
    }
    const tmp = this.provision({
      sessionId: 'human-qa',
      workflowId: 'human-qa',
      tenantId: 'tenant-acme',
      branch: `qa-check-${Date.now().toString(36)}`,
      checkoutRef: branch,
    });
    try {
      const files = this.listFiles(tmp.id).filter((f) => f.startsWith('tests/') && f.endsWith('.test.mjs'));
      return await this.execRealCommand(tmp.id, 'node', [
        '--test',
        ...(files.length > 0 ? files : ['tests/core.test.mjs']),
      ]);
    } finally {
      this.release(tmp.id);
    }
  }

  kwnetConnect(sandboxId: string, host: string): { allowed: boolean; reason?: string } {
    const vm = this.instances.get(sandboxId);
    if (!vm) return { allowed: false, reason: 'Unknown sandbox' };
    return validateEgressHost(host, vm.egressAllowlist);
  }

  release(sandboxId: string): void {
    const vm = this.instances.get(sandboxId);
    if (vm) {
      vm.status = 'terminated';
      this.gitProxy.revokeLease(sandboxId);
      try {
        fs.rmSync(vm.diskDir, { recursive: true, force: true });
      } catch {
        // best effort
      }
    }
  }

  listActive(): UnkernelSandboxInstance[] {
    return Array.from(this.instances.values()).filter((v) => v.status === 'running');
  }
}

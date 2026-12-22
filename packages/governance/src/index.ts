export interface GrantSetPolicy {
  grantSetId: string;
  tenantId: string;
  allowedScopes: string[];
  allowedBranchesPrefix: string;
  allowExternalWriteMcp: boolean;
}

export interface SpawnPolicyConfig {
  maxDepth: number;
  maxActiveReplicas: number;
  budgetCapUsd: number;
}

export interface SpawnCheckResult {
  allowed: boolean;
  reason?: string;
}

export const TEXT_TOOL_CAP_BYTES = 64 * 1024;

export function truncateToolOutput(
  text: string,
  maxBytes = TEXT_TOOL_CAP_BYTES
): {
  text: string;
  truncated: boolean;
} {
  const buf = Buffer.from(text, 'utf8');
  if (buf.byteLength <= maxBytes) {
    return { text, truncated: false };
  }
  const half = Math.floor((maxBytes - 96) / 2);
  const head = buf.subarray(0, half).toString('utf8');
  const tail = buf.subarray(buf.byteLength - half).toString('utf8');
  return {
    text: `${head}\n\n...[truncated ${buf.byteLength - maxBytes} bytes]...\n\n${tail}`,
    truncated: true,
  };
}

export class BudgetExceededError extends Error {
  readonly rootWorkflowId: string;
  readonly spentUsd: number;
  readonly capUsd: number;

  constructor(rootWorkflowId: string, spentUsd: number, capUsd: number, reason: string) {
    super(reason);
    this.name = 'BudgetExceededError';
    this.rootWorkflowId = rootWorkflowId;
    this.spentUsd = spentUsd;
    this.capUsd = capUsd;
  }
}

export function checkSpawnBounds(params: {
  parentGeneration: number;
  currentActiveReplicas: number;
  remainingBudgetUsd: number;
  minSpawnCostUsd?: number;
  policy: SpawnPolicyConfig;
}): SpawnCheckResult {
  const nextGen = params.parentGeneration + 1;
  if (nextGen > params.policy.maxDepth) {
    return {
      allowed: false,
      reason: `Replication depth limit exceeded: gen ${nextGen} > maxDepth (${params.policy.maxDepth})`,
    };
  }
  if (params.currentActiveReplicas >= params.policy.maxActiveReplicas) {
    return {
      allowed: false,
      reason: `Active replica cap reached: ${params.currentActiveReplicas} >= maxActiveReplicas (${params.policy.maxActiveReplicas})`,
    };
  }
  const minCost = params.minSpawnCostUsd ?? 0.25;
  if (params.remainingBudgetUsd < minCost) {
    return {
      allowed: false,
      reason: `Hierarchical rootWorkflowId budget exhausted ($${params.remainingBudgetUsd.toFixed(2)} remaining)`,
    };
  }
  return { allowed: true };
}

export function assertMonotonicGrantAttenuation(
  parent: GrantSetPolicy,
  child: GrantSetPolicy
): { valid: boolean; violations: string[] } {
  const violations: string[] = [];

  if (child.tenantId !== parent.tenantId) {
    violations.push(`Tenant mismatch: child=${child.tenantId}, parent=${parent.tenantId}`);
  }

  const parentScopes = new Set(parent.allowedScopes);
  for (const scope of child.allowedScopes) {
    if (!parentScopes.has(scope)) {
      violations.push(`Scope escalation blocked: "${scope}" not in parent grantSet "${parent.grantSetId}"`);
    }
  }

  if (!child.allowedBranchesPrefix.startsWith(parent.allowedBranchesPrefix)) {
    violations.push(
      `Branch prefix escalation blocked: "${child.allowedBranchesPrefix}" outside "${parent.allowedBranchesPrefix}"`
    );
  }

  if (child.allowExternalWriteMcp && !parent.allowExternalWriteMcp) {
    violations.push('Write MCP escalation blocked: parent disallows external write MCPs');
  }

  return { valid: violations.length === 0, violations };
}

/**
 * In-process registry of tenant capability grants enforcing strict monotonic attenuation
 * whenever a parent agent delegates to a child sub-agent.
 */
export class GrantPolicyRegistry {
  private policies = new Map<string, GrantSetPolicy>();

  constructor(initialPolicies: readonly GrantSetPolicy[] = []) {
    for (const p of initialPolicies) {
      this.policies.set(p.grantSetId, p);
    }
  }

  register(policy: GrantSetPolicy, parentGrantSetId?: string): { ok: boolean; violations: string[] } {
    if (parentGrantSetId) {
      const parent = this.policies.get(parentGrantSetId);
      if (!parent) {
        return { ok: false, violations: [`Unknown parent grantSetId "${parentGrantSetId}"`] };
      }
      const check = assertMonotonicGrantAttenuation(parent, policy);
      if (!check.valid) {
        return { ok: false, violations: check.violations };
      }
    }
    this.policies.set(policy.grantSetId, policy);
    return { ok: true, violations: [] };
  }

  get(grantSetId: string): GrantSetPolicy | undefined {
    return this.policies.get(grantSetId);
  }
}

export function validateGitPushPolicy(params: {
  branch: string;
  force: boolean;
  allowedPrefix: string;
}): { allowed: boolean; reason?: string } {
  const normalized = params.branch.replace(/^refs\/heads\//, '');
  if (normalized === 'main' || normalized === 'master') {
    return { allowed: false, reason: `Push to protected branch "${normalized}" is hard-blocked by Host Git Proxy` };
  }
  if (params.force) {
    return { allowed: false, reason: 'Force-push (--force) is hard-blocked by Host Git Proxy' };
  }
  if (normalized.startsWith('refs/agent-wip/')) {
    return { allowed: false, reason: 'Dirty WIP refs must live in platform object storage, never Git remotes' };
  }
  if (!normalized.startsWith(params.allowedPrefix)) {
    return {
      allowed: false,
      reason: `Branch "${normalized}" outside workflow-scoped prefix "${params.allowedPrefix}"`,
    };
  }
  return { allowed: true };
}

export function validateEgressHost(host: string, allowlist: string[]): { allowed: boolean; reason?: string } {
  const lower = host.trim().toLowerCase();
  if (lower === '169.254.169.254' || lower.startsWith('169.254.') || lower === 'metadata.google.internal') {
    return { allowed: false, reason: `Cloud metadata host "${host}" is hard-blocked` };
  }
  const permitted = allowlist.some((allowed) => {
    const a = allowed.toLowerCase();
    return lower === a || lower.endsWith(`.${a}`);
  });
  if (!permitted) {
    return { allowed: false, reason: `Host "${host}" blocked by default-deny egress allowlist` };
  }
  return { allowed: true };
}

export class HierarchicalBudgetLedger {
  private caps = new Map<string, number>();
  private spent = new Map<string, number>();
  private bySession = new Map<string, number>();

  registerRoot(rootWorkflowId: string, capUsd: number, initialSpentUsd = 0): void {
    this.caps.set(rootWorkflowId, capUsd);
    if (!this.spent.has(rootWorkflowId)) {
      this.spent.set(rootWorkflowId, initialSpentUsd);
    }
  }

  charge(
    rootWorkflowId: string,
    sessionId: string,
    amountUsd: number
  ): {
    allowed: boolean;
    totalSpentUsd: number;
    remainingUsd: number;
    reason?: string;
  } {
    const cap = this.caps.get(rootWorkflowId) ?? 5.0;
    const current = this.spent.get(rootWorkflowId) ?? 0;
    if (current + amountUsd > cap) {
      return {
        allowed: false,
        totalSpentUsd: current,
        remainingUsd: Math.max(0, cap - current),
        reason: `Hierarchical budget cap ($${cap.toFixed(2)}) exceeded for rootWorkflowId=${rootWorkflowId}`,
      };
    }
    const next = Number((current + amountUsd).toFixed(4));
    this.spent.set(rootWorkflowId, next);
    this.bySession.set(sessionId, Number(((this.bySession.get(sessionId) ?? 0) + amountUsd).toFixed(4)));
    return {
      allowed: true,
      totalSpentUsd: next,
      remainingUsd: Number(Math.max(0, cap - next).toFixed(4)),
    };
  }

  chargeOrThrow(rootWorkflowId: string, sessionId: string, amountUsd: number): number {
    const res = this.charge(rootWorkflowId, sessionId, amountUsd);
    if (!res.allowed) {
      const cap = this.caps.get(rootWorkflowId) ?? 5.0;
      throw new BudgetExceededError(
        rootWorkflowId,
        res.totalSpentUsd,
        cap,
        res.reason ?? `Budget cap $${cap.toFixed(2)} exceeded`
      );
    }
    return res.totalSpentUsd;
  }

  getSummary(rootWorkflowId: string): { capUsd: number; spentUsd: number; remainingUsd: number } {
    const capUsd = this.caps.get(rootWorkflowId) ?? 5.0;
    const spentUsd = this.spent.get(rootWorkflowId) ?? 0;
    return {
      capUsd,
      spentUsd,
      remainingUsd: Number(Math.max(0, capUsd - spentUsd).toFixed(4)),
    };
  }

  getSessionSpend(sessionId: string): number {
    return this.bySession.get(sessionId) ?? 0;
  }
}

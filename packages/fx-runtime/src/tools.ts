import type { FxHostTool, FxToolContext } from 'libfx';
import type { AgentTool, ToolExecutionContext } from '@swarm/ports';
import { sanitizeSecretString } from './persistence.ts';

/**
 * Sentinel error thrown by a tool (e.g. `request_human_input`) to pause the active
 * turn cleanly and transition the card to `needs_human`.
 */
export class HumanInputRequestedSignal extends Error {
  readonly question: string;

  constructor(question: string) {
    super(`Human input requested: ${question}`);
    this.name = 'HumanInputRequestedSignal';
    this.question = question;
  }
}

export interface FxToolBridgeOptions {
  baseContext: Omit<ToolExecutionContext, 'executionId' | 'signal' | 'childObserve'>;
  onToolBefore?: (name: string, args: Record<string, unknown>) => void;
  onToolAfter?: (name: string, ok: boolean, resultPreview: string) => void;
  onHumanInputRequested?: (question: string) => void;
}

/**
 * Declarative ToolRegistry with monotonic subset attenuation for child/sub-agent delegations.
 * Adapts SwarmBoard's AgentTool definitions into libfx's FxHostTool format with:
 * - Accurate `idempotent` and `writes` crash-recovery metadata
 * - Consecutive identical failing tool-call loop guard (3x threshold)
 * - Zero-secret output redaction before values reach model context or libfx journals
 */
export class ToolRegistry {
  private readonly tools = new Map<string, AgentTool>();

  constructor(initialTools: readonly AgentTool[] = []) {
    for (const tool of initialTools) {
      this.register(tool);
    }
  }

  register(tool: AgentTool): this {
    if (!tool.name || !/^[A-Za-z0-9_-]{1,64}$/.test(tool.name)) {
      throw new Error(`Invalid tool name "${tool.name}"`);
    }
    this.tools.set(tool.name, tool);
    return this;
  }

  get(name: string): AgentTool | undefined {
    return this.tools.get(name);
  }

  list(): readonly AgentTool[] {
    return Array.from(this.tools.values());
  }

  names(): string[] {
    return Array.from(this.tools.keys());
  }

  /**
   * Monotonic subsetting: returns a child ToolRegistry containing ONLY tools
   * present in this parent registry. Attempting to escalate to an unknown tool throws.
   */
  attenuate(allowedNames: readonly string[]): ToolRegistry {
    const child = new ToolRegistry();
    for (const name of allowedNames) {
      const found = this.tools.get(name);
      if (!found) {
        throw new Error(`Monotonic tool attenuation denied: tool "${name}" is not in parent registry`);
      }
      child.register(found);
    }
    return child;
  }

  /**
   * Builds libfx FxHostTool descriptors bound to a single agent session's execution context.
   */
  toFxTools(options: FxToolBridgeOptions): FxHostTool[] {
    let lastFailedSignature = '';
    let repeatFailureCount = 0;

    return this.list().map((tool): FxHostTool => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      idempotent: tool.idempotent,
      writes: tool.writes ?? !tool.idempotent,
      execute: async (rawInput: unknown, fxCtx: FxToolContext): Promise<unknown> => {
        const args =
          rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)
            ? (rawInput as Record<string, unknown>)
            : {};

        options.onToolBefore?.(tool.name, args);

        const execCtx: ToolExecutionContext = {
          ...options.baseContext,
          executionId: fxCtx.executionId,
          signal: fxCtx.signal,
          childObserve: fxCtx.observation?.childObserve(),
        };

        try {
          const result = await tool.execute(args, execCtx);
          const safeJson = sanitizeSecretString(JSON.stringify(result ?? { ok: true }));
          const parsedResult = JSON.parse(safeJson) as Record<string, unknown>;

          const isFailure =
            parsedResult.error !== undefined ||
            (typeof parsedResult.exitCode === 'number' && parsedResult.exitCode !== 0);

          if (isFailure) {
            const sig = `${tool.name}:${JSON.stringify(args)}`;
            if (sig === lastFailedSignature) {
              repeatFailureCount += 1;
            } else {
              lastFailedSignature = sig;
              repeatFailureCount = 1;
            }
            if (repeatFailureCount >= 3) {
              parsedResult.loopGuardHint =
                'You repeated the same failing call 3 times. Change approach, inspect the diff/file contents carefully, or call request_human_input.';
            }
          } else {
            lastFailedSignature = '';
            repeatFailureCount = 0;
          }

          options.onToolAfter?.(tool.name, !isFailure, safeJson.slice(0, 1200));
          return parsedResult;
        } catch (err) {
          if (err instanceof HumanInputRequestedSignal) {
            options.onHumanInputRequested?.(err.question);
            options.onToolAfter?.(tool.name, true, `Paused for human input: ${err.question}`);
            return {
              pausedForHuman: true,
              question: err.question,
            };
          }

          const message = sanitizeSecretString(err instanceof Error ? err.message : String(err));
          const sig = `${tool.name}:${JSON.stringify(args)}`;
          if (sig === lastFailedSignature) {
            repeatFailureCount += 1;
          } else {
            lastFailedSignature = sig;
            repeatFailureCount = 1;
          }

          const errPayload: Record<string, unknown> = { error: message };
          if (repeatFailureCount >= 3) {
            errPayload.loopGuardHint =
              'You repeated the same failing call 3 times. Change approach or call request_human_input.';
          }
          options.onToolAfter?.(tool.name, false, message.slice(0, 1200));
          return errPayload;
        }
      },
    }));
  }
}

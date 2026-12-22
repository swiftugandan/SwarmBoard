import {
  createFxEngine,
  FxFencedError,
  type FxEngine,
  type FxEngineTurn,
  type FxHookEvent,
  type FxObserve,
  type FxTurnEvent,
  type FxUsage,
} from 'libfx';
import { getBackendInfo } from 'libfx/node';
import type {
  ActiveAgentSession,
  AgentRuntimePort,
  AgentStreamEvent,
  AgentTurnOutcome,
  FxJournalStore,
  ObjectStore,
  OpenSessionParams,
} from '@swarm/ports';
import { BudgetExceededError } from '@swarm/governance';
import { SwarmFxPersistenceAdapter, sanitizeSecretString } from './persistence.ts';
import { HumanInputRequestedSignal, ToolRegistry } from './tools.ts';

export { SwarmFxPersistenceAdapter, assertZeroSecretPayload, sanitizeSecretString } from './persistence.ts';
export { HumanInputRequestedSignal, ToolRegistry } from './tools.ts';
export { FxFencedError };

export const DEFAULT_GEMINI_FX_MODEL = process.env.SWARM_MODEL || 'gemini-3-flash-preview';

function sanitizeSessionId(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 200);
  return cleaned || `sess-${Date.now().toString(36)}`;
}

/**
 * Estimates USD spend from Gemini token usage for mid-turn budget enforcement.
 * Uses conservative upper-bound per-1M-token rates so cards cannot silently overrun caps.
 */
export function estimateUsageUsd(usage?: {
  inputTokens?: number | null;
  outputTokens?: number | null;
  reasoningTokens?: number | null;
}): number {
  if (!usage) return 0;
  const input = Math.max(0, usage.inputTokens ?? 0);
  const output = Math.max(0, (usage.outputTokens ?? 0) + (usage.reasoningTokens ?? 0));
  const raw = (input / 1_000_000) * 0.35 + (output / 1_000_000) * 1.4;
  return Number(Math.max(raw, input + output > 0 ? 0.002 : 0).toFixed(5));
}

function mapFxTurnEvent(evt: FxTurnEvent): AgentStreamEvent {
  switch (evt.type) {
    case 'text_delta':
      return { type: 'text_delta', delta: evt.delta };
    case 'reasoning_delta':
      return { type: 'reasoning_delta', delta: evt.delta };
    case 'user_message':
      return { type: 'user_message', text: evt.text, id: evt.id };
    case 'tool_start': {
      const preview =
        evt.inputTruncated && evt.inputPreview
          ? evt.inputPreview
          : evt.input !== undefined
            ? JSON.stringify(evt.input)
            : '{}';
      return {
        type: 'tool_start',
        id: evt.id,
        name: evt.name,
        inputPreview: sanitizeSecretString(preview).slice(0, 600),
      };
    }
    case 'tool_end':
      return {
        type: 'tool_end',
        id: evt.id,
        name: evt.name,
        ok: !evt.isError,
        outputPreview: sanitizeSecretString(evt.content ?? '').slice(0, 1000),
      };
  }
}

export interface LibFxRuntimeConfig {
  journalStore: FxJournalStore;
  objectStore?: ObjectStore;
  apiKey?: string;
  defaultModel?: string;
  onHookEvent?: (event: FxHookEvent) => void;
}

/**
 * Production AgentRuntimePort implementation backed by Vercel's native `libfx` engine.
 * - Uses native Zig addon (or Wasm fallback) selected automatically by `libfx`
 * - Persists opaque durable journals & checkpoints via SwarmFxPersistenceAdapter
 * - Propagates parent -> child tool observation lineage via `FxObserve`
 * - Supports native mid-turn `steer()`, `cancel()`, and crash-safe `resume()`
 * - Enforces real-time token budget caps via `model.end` hook telemetry
 */
export class LibFxAgentRuntime implements AgentRuntimePort {
  private resolvedBackendName = 'libfx-native';
  private readonly journalStore: FxJournalStore;
  private readonly objectStore?: ObjectStore;
  private readonly apiKeyProvider: () => string;
  private readonly defaultModel: string;
  private readonly onHookEvent?: (event: FxHookEvent) => void;

  constructor(config: LibFxRuntimeConfig) {
    this.journalStore = config.journalStore;
    this.objectStore = config.objectStore;
    this.defaultModel = config.defaultModel || DEFAULT_GEMINI_FX_MODEL;
    this.onHookEvent = config.onHookEvent;
    this.apiKeyProvider = () => {
      const key = config.apiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
      if (!key) {
        throw new Error('GEMINI_API_KEY is not configured in the server environment.');
      }
      return key;
    };

    void getBackendInfo()
      .then((info) => {
        if (info?.backend) {
          this.resolvedBackendName = `libfx-${info.backend}`;
        }
      })
      .catch(() => {
        this.resolvedBackendName = 'libfx-auto';
      });
  }

  get backendName(): string {
    return this.resolvedBackendName;
  }

  async openSession(params: OpenSessionParams): Promise<ActiveAgentSession> {
    const safeSessionId = sanitizeSessionId(params.sessionId);
    const persistence = new SwarmFxPersistenceAdapter({
      sessionId: safeSessionId,
      journalStore: this.journalStore,
      objectStore: this.objectStore,
    });

    let activeTurn: FxEngineTurn | null = null;
    let budgetExceededMessage: string | null = null;
    let requestedHumanQuestion: string | null = null;
    let providerErrorMessage: string | null = null;
    let latestUsage: FxUsage = {};

    const registry = new ToolRegistry(params.tools);
    const fxTools = registry.toFxTools({
      baseContext: params.baseContext,
      onToolBefore: params.onToolBefore,
      onToolAfter: params.onToolAfter,
      onHumanInputRequested: (question) => {
        requestedHumanQuestion = question;
        activeTurn?.cancel();
      },
    });

    const parentObserve = params.parentObserve as FxObserve | undefined;
    const observe: FxObserve = {
      ...(parentObserve?.parent ? { parent: parentObserve.parent } : {}),
      captureContent: false,
      onEvent: (event: FxHookEvent) => {
        this.onHookEvent?.(event);
        if (parentObserve) {
          void parentObserve.onEvent(event);
        }
        if (event.type === 'model.end') {
          if (event.data.error && !event.data.cancelled) {
            providerErrorMessage = event.data.error;
          }
          if (event.data.usage) {
            const stepCost = estimateUsageUsd(event.data.usage);
            if (stepCost > 0 && params.onUsageTick) {
              try {
                params.onUsageTick(stepCost);
              } catch (err) {
                if (err instanceof BudgetExceededError) {
                  budgetExceededMessage = err.message;
                  activeTurn?.cancel();
                } else {
                  throw err;
                }
              }
            }
          }
        } else if (event.type === 'turn.end' && event.data.outcome === 'failed') {
          providerErrorMessage = event.data.error || providerErrorMessage || 'Model turn failed';
        }
      },
    };

    const engine: FxEngine = await createFxEngine({
      provider: 'google',
      model: params.model || this.defaultModel,
      credentials: () => ({ apiKey: this.apiKeyProvider() }),
      instructions: params.instructions,
      tools: fxTools,
      persistence,
      sessionId: safeSessionId,
      observe,
    });

    const wrapTurn = (turn: FxEngineTurn) => {
      activeTurn = turn;
      budgetExceededMessage = null;
      requestedHumanQuestion = null;
      providerErrorMessage = null;
      const textChunks: string[] = [];

      const events: AsyncIterable<AgentStreamEvent> = {
        async *[Symbol.asyncIterator]() {
          try {
            for await (const rawEvt of turn) {
              if (rawEvt.type === 'text_delta') {
                textChunks.push(rawEvt.delta);
              }
              yield mapFxTurnEvent(rawEvt);
            }
          } catch (err) {
            if (!budgetExceededMessage && !requestedHumanQuestion) {
              throw err;
            }
          }
        },
      };

      const result: Promise<AgentTurnOutcome> = turn.result
        .then((res): AgentTurnOutcome => {
          latestUsage = res.usage ?? latestUsage;
          const finalText = textChunks.join('').trim();

          if (budgetExceededMessage) {
            return {
              stopReason: 'budget_exceeded',
              finalText: budgetExceededMessage,
              usage: res.usage,
            };
          }
          if (requestedHumanQuestion) {
            return {
              stopReason: 'human_input',
              finalText,
              humanQuestion: requestedHumanQuestion,
              usage: res.usage,
            };
          }
          if (res.stopReason === 'cancelled') {
            return { stopReason: 'cancelled', finalText, usage: res.usage };
          }
          if (providerErrorMessage || res.stopReason === 'refused') {
            return {
              stopReason: 'error',
              finalText: finalText || providerErrorMessage || `Turn stopped (${res.stopReason})`,
              usage: res.usage,
            };
          }
          if (res.stopReason === 'max_model_turns') {
            return { stopReason: 'max_turns', finalText, usage: res.usage };
          }
          return { stopReason: 'end_turn', finalText, usage: res.usage };
        })
        .catch((err): AgentTurnOutcome => {
          const finalText = textChunks.join('').trim();
          if (budgetExceededMessage) {
            return {
              stopReason: 'budget_exceeded',
              finalText: budgetExceededMessage,
              usage: latestUsage,
            };
          }
          if (requestedHumanQuestion) {
            return {
              stopReason: 'human_input',
              finalText,
              humanQuestion: requestedHumanQuestion,
              usage: latestUsage,
            };
          }
          const msg = err instanceof Error ? err.message : String(err);
          return {
            stopReason: 'error',
            finalText: finalText || msg,
            usage: latestUsage,
          };
        })
        .finally(() => {
          if (activeTurn === turn) {
            activeTurn = null;
          }
        });

      return {
        events,
        result,
        steer: async (text: string, steerId?: string) => {
          await turn.steer(text, steerId);
        },
        cancel: () => {
          turn.cancel();
        },
      };
    };

    return {
      sessionId: safeSessionId,
      prompt: (input: string, signal: AbortSignal, turnId?: string) => {
        const turn = engine.prompt(input, { signal, turnId });
        return wrapTurn(turn);
      },
      resume: (signal: AbortSignal) => {
        const turn = engine.resume({ signal });
        if (!turn) return null;
        return wrapTurn(turn);
      },
      close: async () => {
        await engine.close();
      },
    };
  }
}

// --- Deterministic Evaluation Runtime (Exercises real ToolRegistry + SwarmFxPersistenceAdapter) ---

export interface DeterministicScriptStep {
  thought?: string;
  toolCall?: { name: string; args: Record<string, unknown> };
  finalText?: string;
  simulatedCostUsd?: number;
}

/**
 * DeterministicAgentRuntime implements AgentRuntimePort for offline verification and evals.
 * It executes scripted steps through the exact same ToolRegistry and SwarmFxPersistenceAdapter
 * (including SQLite journal append, cursor fencing, and mid-turn BudgetExceededError checks),
 * ensuring SwarmOrchestrator and BoardService are tested end-to-end without live LLM calls.
 */
export class DeterministicAgentRuntime implements AgentRuntimePort {
  readonly backendName = 'deterministic-eval';
  private readonly journalStore: FxJournalStore;
  private readonly objectStore?: ObjectStore;
  private readonly scriptFactory: (sessionId: string, prompt: string) => DeterministicScriptStep[];

  constructor(params: {
    journalStore: FxJournalStore;
    objectStore?: ObjectStore;
    scriptFactory: (sessionId: string, prompt: string) => DeterministicScriptStep[];
  }) {
    this.journalStore = params.journalStore;
    this.objectStore = params.objectStore;
    this.scriptFactory = params.scriptFactory;
  }

  async openSession(params: OpenSessionParams): Promise<ActiveAgentSession> {
    const safeSessionId = sanitizeSessionId(params.sessionId);
    const persistence = new SwarmFxPersistenceAdapter({
      sessionId: safeSessionId,
      journalStore: this.journalStore,
      objectStore: this.objectStore,
    });

    const loaded = await persistence.load();
    let expectedCursor: string | null = null;
    if (loaded.journal) {
      for (const rec of loaded.journal as Iterable<{ cursor: string }>) {
        expectedCursor = rec.cursor;
      }
    } else if (loaded.checkpoint) {
      expectedCursor = loaded.checkpoint.through;
    }

    const registry = new ToolRegistry(params.tools);
    let cancelled = false;
    let humanQuestion: string | null = null;

    const fxTools = registry.toFxTools({
      baseContext: params.baseContext,
      onToolBefore: params.onToolBefore,
      onToolAfter: params.onToolAfter,
      onHumanInputRequested: (q) => {
        humanQuestion = q;
      },
    });
    const toolMap = new Map(fxTools.map((t) => [t.name, t]));
    const steerQueue: Array<{ text: string; id?: string }> = [];

    return {
      sessionId: safeSessionId,
      prompt: (input: string, signal: AbortSignal, turnId?: string) => {
        cancelled = false;
        humanQuestion = null;
        const steps = this.scriptFactory(safeSessionId, input);
        const encoder = new TextEncoder();
        let resolveOutcome!: (outcome: AgentTurnOutcome) => void;
        const result = new Promise<AgentTurnOutcome>((resolve) => {
          resolveOutcome = resolve;
        });

        const events: AsyncIterable<AgentStreamEvent> = {
          async *[Symbol.asyncIterator]() {
            let finalText = '';
            let stepIdx = 0;

            try {
              for (const step of steps) {
                stepIdx += 1;
                if (cancelled || signal.aborted) {
                  resolveOutcome({ stopReason: 'cancelled', finalText });
                  return;
                }

                while (steerQueue.length > 0) {
                  const s = steerQueue.shift()!;
                  yield { type: 'user_message', text: s.text, id: s.id };
                }

                const appendRes = await persistence.append({
                  expected: expectedCursor,
                  idempotencyKey: `${turnId || 'turn'}-step-${stepIdx}`,
                  data: encoder.encode(JSON.stringify({ stepIdx, step })),
                  barrier: Boolean(step.toolCall),
                });
                expectedCursor = appendRes.cursor;

                if (step.simulatedCostUsd && params.onUsageTick) {
                  params.onUsageTick(step.simulatedCostUsd);
                }

                if (step.thought) {
                  yield { type: 'text_delta', delta: step.thought };
                  finalText = step.thought;
                }

                if (step.toolCall) {
                  const tool = toolMap.get(step.toolCall.name);
                  const execId = `det-exec-${stepIdx}`;
                  yield {
                    type: 'tool_start',
                    id: execId,
                    name: step.toolCall.name,
                    inputPreview: JSON.stringify(step.toolCall.args),
                  };

                  if (!tool) {
                    yield {
                      type: 'tool_end',
                      id: execId,
                      name: step.toolCall.name,
                      ok: false,
                      outputPreview: `Unknown tool: ${step.toolCall.name}`,
                    };
                    continue;
                  }

                  const out = await tool.execute(step.toolCall.args, {
                    signal,
                    executionId: execId,
                    sessionId: safeSessionId,
                  });

                  const outStr = typeof out === 'string' ? out : JSON.stringify(out);
                  const isErr = typeof out === 'object' && out !== null && 'error' in out;
                  yield {
                    type: 'tool_end',
                    id: execId,
                    name: step.toolCall.name,
                    ok: !isErr,
                    outputPreview: outStr.slice(0, 600),
                  };

                  if (humanQuestion) {
                    resolveOutcome({
                      stopReason: 'human_input',
                      finalText,
                      humanQuestion,
                    });
                    return;
                  }
                }

                if (step.finalText) {
                  yield { type: 'text_delta', delta: step.finalText };
                  finalText = step.finalText;
                }
              }

              if (expectedCursor) {
                await persistence.saveCheckpoint({
                  through: expectedCursor,
                  data: encoder.encode(JSON.stringify({ sessionId: safeSessionId, through: expectedCursor })),
                });
              }

              resolveOutcome({ stopReason: 'end_turn', finalText });
            } catch (err) {
              if (err instanceof BudgetExceededError) {
                resolveOutcome({ stopReason: 'budget_exceeded', finalText: err.message });
                return;
              }
              if (err instanceof HumanInputRequestedSignal) {
                resolveOutcome({ stopReason: 'human_input', finalText, humanQuestion: err.question });
                return;
              }
              const msg = err instanceof Error ? err.message : String(err);
              resolveOutcome({ stopReason: 'error', finalText: msg });
            }
          },
        };

        return {
          events,
          result,
          steer: async (text: string, steerId?: string) => {
            steerQueue.push({ text, id: steerId });
          },
          cancel: () => {
            cancelled = true;
          },
        };
      },
      resume: () => null,
      close: async () => {},
    };
  }
}

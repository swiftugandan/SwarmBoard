import type { EventBus, SsePayloadInput } from '@swarm/ports';
import type { SsePayload } from '@swarm/types';

/**
 * Monotonic, replayable in-process EventBus powering `/api/stream` SSE clients.
 * Supports `Last-Event-ID` / `?lastEventSeq=N` catch-up so reconnecting tabs
 * never drop intermediate card updates or activity timeline events.
 */
export class ControlPlaneEventBus implements EventBus {
  private seq = 0;
  private readonly maxHistory: number;
  private readonly history: SsePayload[] = [];
  private readonly listeners = new Set<(payload: SsePayload) => void>();

  constructor(maxHistory = 250) {
    this.maxHistory = maxHistory;
  }

  get currentSeq(): number {
    return this.seq;
  }

  emit(payload: SsePayloadInput): SsePayload {
    this.seq += 1;
    const envelope = {
      ...payload,
      eventSeq: this.seq,
      timestamp: Date.now(),
    } as SsePayload;

    this.history.push(envelope);
    if (this.history.length > this.maxHistory) {
      this.history.shift();
    }

    for (const listener of this.listeners) {
      try {
        listener(envelope);
      } catch {
        // Isolate misbehaving stream listeners from the control plane
      }
    }

    return envelope;
  }

  subscribe(listener: (payload: SsePayload) => void, lastEventSeq?: number): () => void {
    if (typeof lastEventSeq === 'number' && Number.isFinite(lastEventSeq) && lastEventSeq >= 0) {
      for (const missed of this.getReplaySince(lastEventSeq)) {
        try {
          listener(missed);
        } catch {
          // ignore
        }
      }
    }

    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getReplaySince(lastEventSeq: number): SsePayload[] {
    return this.history.filter((evt) => evt.eventSeq > lastEventSeq);
  }
}

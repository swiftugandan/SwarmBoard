import crypto from 'node:crypto';

export interface TelemetrySpan {
  traceId: string;
  spanId: string;
  sessionId: string;
  rootWorkflowId: string;
  generation: number;
  skillSha: string;
  name: string;
  attributes: Record<string, string | number | boolean>;
  startedAt: number;
  endedAt: number;
  status: 'ok' | 'error';
}

export class ObservabilityHub {
  private spans: TelemetrySpan[] = [];

  createTraceId(): string {
    return crypto.randomBytes(12).toString('hex');
  }

  recordSpan(span: Omit<TelemetrySpan, 'spanId'>): TelemetrySpan {
    const full: TelemetrySpan = {
      ...span,
      spanId: crypto.randomBytes(6).toString('hex'),
    };
    this.spans.push(full);
    if (this.spans.length > 500) {
      this.spans.shift();
    }
    return full;
  }

  getRecentSpans(limit = 50): TelemetrySpan[] {
    return this.spans.slice(-limit).reverse();
  }
}

// When a stream started and first produced output: the timing part of every adapter's usage event.

export class StreamClock {
  readonly started = performance.now();
  private first: number | undefined;

  /** Output (text or thinking) arrived; only the first call counts. */
  mark(): void {
    this.first ??= performance.now();
  }

  get started_(): boolean {
    return this.first !== undefined;
  }

  /** Time to first token, total time and output speed (null-safe for streams that produced nothing). */
  stats(outputTokens: number): { ttftMs?: number; durationMs: number; outputTokensPerSec?: number } {
    const ended = performance.now();
    const genSec = this.first !== undefined ? (ended - this.first) / 1000 : 0;
    return {
      ttftMs: this.first !== undefined ? Math.round(this.first - this.started) : undefined,
      durationMs: Math.round(ended - this.started),
      outputTokensPerSec: genSec > 0.05 ? Math.round((outputTokens / genSec) * 10) / 10 : undefined,
    };
  }
}

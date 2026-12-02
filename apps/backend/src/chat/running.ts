// Answers that outlive the page (ROAD.md M33). An answer runs on the server on its own: the request
// that started it, and anyone who opens its chat later, follow it; closing the tab, switching chats or
// reloading only stops following. Stop (POST /api/nodes/:id/stop) ends it. Each running answer keeps
// its events (text and thinking deltas merged), so a follower who comes later sees it from the start.
import type { ServerChatEvent } from "@myllama/core";
import type { Context } from "hono";
import { streamSSE } from "hono/streaming";

type Listener = (e: ServerChatEvent) => Promise<void> | void;

export class RunningAnswer {
  readonly abort = new AbortController();
  private events: ServerChatEvent[] = [];
  private listeners = new Set<Listener>();
  private ended: Promise<void>;
  private end!: () => void;
  done = false;

  constructor(
    readonly conversationId: string,
    readonly nodeId: string,
  ) {
    this.ended = new Promise((r) => (this.end = r));
  }

  /** An event of the answer: kept for later followers, sent to the ones there now. */
  async emit(e: ServerChatEvent): Promise<void> {
    const last = this.events.at(-1);
    if (last && (e.type === "text_delta" || e.type === "thinking_delta") && last.type === e.type) this.events[this.events.length - 1] = { ...last, text: last.text + e.text };
    else if (last && e.type === "document_delta" && last.type === "document_delta" && last.documentId === e.documentId) this.events[this.events.length - 1] = { ...last, text: last.text + e.text };
    else this.events.push(e);
    await Promise.all([...this.listeners].map((l) => Promise.resolve(l(e)).catch(() => this.listeners.delete(l))));
  }

  finish(): void {
    this.done = true;
    this.end();
  }

  /** Follow it: what happened so far, then what happens, until it ends (or the follower leaves). */
  async follow(send: Listener, gone: AbortSignal): Promise<void> {
    for (const e of [...this.events]) await send(e);
    if (this.done) return;
    this.listeners.add(send);
    await Promise.race([this.ended, new Promise<void>((r) => gone.addEventListener("abort", () => r(), { once: true }))]);
    this.listeners.delete(send);
  }
}

const running = new Map<string, RunningAnswer>();
let onChange: () => void = () => undefined;

/** Called when answers start or end (the sidebar marks chats with a running answer). */
export function onRunningChange(f: () => void): void {
  onChange = f;
}

/** Answers running now, by chat. */
export function runningAnswers(): Array<{ conversationId: string; nodeId: string }> {
  return [...running.values()].filter((r) => !r.done).map((r) => ({ conversationId: r.conversationId, nodeId: r.nodeId }));
}

export const runningAnswer = (nodeId: string) => running.get(nodeId);
export const runningIn = (conversationId: string) => [...running.values()].find((r) => r.conversationId === conversationId && !r.done) ?? null;

/** Stop a running answer (its partial text is saved). */
export function stopAnswer(nodeId: string): boolean {
  const r = running.get(nodeId);
  if (!r || r.done) return false;
  r.abort.abort();
  return true;
}

/**
 * Start an answer apart from the request (`run` gets the answer's abort signal and where to send
 * events), and stream it to this request. The answer goes on when the request goes away.
 */
export function startAnswer(
  c: Context,
  ids: { conversationId: string; nodeId: string },
  run: (signal: AbortSignal, send: (e: ServerChatEvent) => Promise<void>) => Promise<void>,
): Response {
  const r = new RunningAnswer(ids.conversationId, ids.nodeId);
  running.set(ids.nodeId, r);
  onChange();
  void run(r.abort.signal, (e) => r.emit(e))
    .catch((err) => r.emit({ type: "done", stopReason: "error", error: (err as Error).message }))
    .finally(() => {
      r.finish();
      running.delete(ids.nodeId);
      onChange();
    });
  return followAnswer(c, r);
}

/** Stream a running answer to a request (SSE), from its start. */
export function followAnswer(c: Context, r: RunningAnswer): Response {
  return streamSSE(c, async (stream) => {
    const gone = new AbortController();
    stream.onAbort(() => gone.abort());
    await r.follow(async (e) => {
      if (stream.aborted) return gone.abort();
      try {
        await stream.writeSSE({ data: JSON.stringify(e) });
      } catch {
        gone.abort();
      }
    }, gone.signal);
  });
}

import { describe, expect, it } from "vitest";
import type { ChatEvent } from "@myllama/core";
import { OllamaProvider } from "./ollama.ts";
import { parseNdjson } from "./ndjson.ts";

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(c) {
      for (const s of chunks) c.enqueue(enc.encode(s));
      c.close();
    },
  });
}

describe("parseNdjson", () => {
  it("handles lines split across chunks and a trailing line without newline", async () => {
    const out: unknown[] = [];
    for await (const o of parseNdjson(streamOf(['{"a":', '1}\n{"b"', ":2}\n\n", '{"c":3}']))) out.push(o);
    expect(out).toEqual([{ a: 1 }, { b: 2 }, { c: 3 }]);
  });
});

describe("OllamaProvider.chat", () => {
  it("maps thinking, text, usage and done", async () => {
    const lines = [
      { message: { role: "assistant", content: "", thinking: "hmm" }, done: false },
      { message: { role: "assistant", content: "Hi" }, done: false },
      { message: { role: "assistant", content: " there" }, done: false },
      {
        message: { role: "assistant", content: "" },
        done: true,
        done_reason: "length",
        total_duration: 2_000_000_000,
        prompt_eval_count: 31,
        prompt_eval_cached_count: 10,
        eval_count: 50,
        eval_duration: 1_000_000_000,
      },
    ].map((l) => `${JSON.stringify(l)}\n`);

    let sentBody: Record<string, unknown> = {};
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      sentBody = JSON.parse(String(init.body));
      return new Response(streamOf(lines), { status: 200 });
    }) as unknown as typeof fetch;

    const p = new OllamaProvider({ baseUrl: "http://x", fetch: fakeFetch });
    const events: ChatEvent[] = [];
    for await (const e of p.chat(
      { model: "m", messages: [{ role: "user", content: "hello" }], effort: "high", options: { numCtx: 8192 } },
      new AbortController().signal,
    ))
      events.push(e);

    expect(sentBody).toMatchObject({ model: "m", stream: true, think: true, options: { num_ctx: 8192 } });
    expect(events.filter((e) => e.type === "thinking_delta")).toEqual([{ type: "thinking_delta", text: "hmm" }]);
    expect(
      events
        .filter((e) => e.type === "text_delta")
        .map((e) => (e as { text: string }).text)
        .join(""),
    ).toBe("Hi there");
    const usage = events.find((e) => e.type === "usage");
    expect(usage).toMatchObject({
      usage: { inputTokens: 31, outputTokens: 50, cacheReadTokens: 10, durationMs: 2000, outputTokensPerSec: 50 },
    });
    expect(events.at(-1)).toEqual({ type: "done", stopReason: "max_tokens" });
  });

  it("reports Ollama errors as a done event", async () => {
    const fakeFetch = (async () => new Response(JSON.stringify({ error: 'model "nope" not found' }), { status: 404 })) as unknown as typeof fetch;
    const p = new OllamaProvider({ baseUrl: "http://x", fetch: fakeFetch });
    const events: ChatEvent[] = [];
    for await (const e of p.chat({ model: "nope", messages: [] }, new AbortController().signal)) events.push(e);
    expect(events).toEqual([{ type: "done", stopReason: "error", error: 'model "nope" not found' }]);
  });
});

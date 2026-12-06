import { describe, expect, it } from "vitest";
import type { ChatEvent } from "@myllama/core";
import { MistralProvider } from "./mistral.ts";

function sse(frames: unknown[]): Response {
  const body = `${frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join("")}data: [DONE]\n\n`;
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

interface Captured {
  url: string;
  body: Record<string, unknown> | null;
  headers: Headers;
}

function fakeFetch(route: (req: Captured) => Response, log: Captured[]): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const req = input instanceof Request ? input : null;
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const raw = init?.body ?? (req ? await req.clone().text() : null);
    const c: Captured = { url, headers: new Headers(init?.headers ?? req?.headers), body: raw ? (JSON.parse(String(raw)) as Record<string, unknown>) : null };
    log.push(c);
    return route(c);
  }) as typeof fetch;
}

async function collect(gen: AsyncIterable<ChatEvent>): Promise<ChatEvent[]> {
  const out: ChatEvent[] = [];
  for await (const e of gen) out.push(e);
  return out;
}
const textOf = (evs: ChatEvent[], type: "text_delta" | "thinking_delta") =>
  evs
    .filter((e) => e.type === type)
    .map((e) => (e as { text: string }).text)
    .join("");

const card = (id: string, aliases: string[], caps: Record<string, boolean> = {}) => ({
  id,
  object: "model",
  created: 1_760_000_000,
  owned_by: "mistralai",
  type: "base",
  name: id,
  max_context_length: 131072,
  aliases,
  capabilities: {
    completion_chat: true,
    function_calling: true,
    reasoning: false,
    completion_fim: false,
    fine_tuning: false,
    vision: false,
    ocr: false,
    classification: false,
    moderation: false,
    audio: false,
    ...caps,
  },
});

const chunk = (delta: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  id: "c1",
  object: "chat.completion.chunk",
  created: 1,
  model: "magistral-medium-latest",
  choices: [{ index: 0, delta, finish_reason: null }],
  ...extra,
});

describe("Mistral API", () => {
  it("folds a model's aliases into one entry and keeps chat models only", async () => {
    const log: Captured[] = [];
    const p = new MistralProvider({
      apiKey: "k",
      fetch: fakeFetch(
        () =>
          Response.json({
            object: "list",
            data: [
              card("mistral-medium-2508", ["mistral-medium-latest"], { vision: true }),
              card("mistral-medium-latest", ["mistral-medium-2508"], { vision: true }),
              card("magistral-medium-2509", [], { reasoning: true }),
              card("mistral-embed", [], { completion_chat: false }),
            ],
          }),
        log,
      ),
    });
    const models = await p.listModels();
    expect(models.map((m) => m.model)).toEqual(["mistral-medium-latest", "magistral-medium-2509"]);
    expect(models[0]!.capabilities).toMatchObject({ vision: true, tools: true, thinking: false });
    expect(models[1]!.capabilities.effortLevels).toEqual(["low", "medium", "high"]);
    expect(models[0]!.contextWindow).toBe(131072);
    expect(log[0]!.headers.get("authorization")).toBe("Bearer k");
  });

  it("sends Mistral's request shape and streams thinking, text, tool calls and usage", async () => {
    const log: Captured[] = [];
    const p = new MistralProvider({
      apiKey: "k",
      fetch: fakeFetch(
        () =>
          sse([
            chunk({ role: "assistant", content: [{ type: "thinking", thinking: [{ type: "text", text: "Let me " }] }] }),
            chunk({ content: [{ type: "thinking", thinking: [{ type: "text", text: "think." }] }] }),
            chunk({ content: "Checking" }),
            chunk({ tool_calls: [{ id: "call_a", index: 0, function: { name: "calculator", arguments: '{"expr' } }] }),
            chunk({ tool_calls: [{ id: "null", index: 0, function: { name: "", arguments: '":"1+1"}' } }] }),
            {
              ...chunk({}),
              choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
              usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
            },
          ]),
        log,
      ),
    });
    const evs = await collect(
      p.chat(
        {
          model: "magistral-medium-latest",
          effort: "high",
          messages: [
            { role: "system", content: "Be brief." },
            { role: "user", content: "What is this?", images: [{ mime: "image/png", data: "AAAA" }] },
            { role: "assistant", content: "", toolCalls: [{ id: "call_0", name: "calculator", arguments: { expr: "2" } }] },
            { role: "tool", toolCallId: "call_0", content: "2" },
          ],
          tools: [{ name: "calculator", description: "math", parameters: { type: "object", properties: { expr: { type: "string" } } } }],
        },
        new AbortController().signal,
      ),
    );
    const body = log[0]!.body!;
    expect(log[0]!.url).toMatch(/\/v1\/chat\/completions$/);
    expect(body).toMatchObject({ model: "magistral-medium-latest", stream: true, reasoning_effort: "high", tool_choice: "auto" });
    const msgs = body.messages as Array<Record<string, unknown>>;
    expect(msgs[1]!.content).toEqual([
      { type: "text", text: "What is this?" },
      { type: "image_url", image_url: "data:image/png;base64,AAAA" },
    ]);
    expect(msgs[2]!.tool_calls).toMatchObject([{ id: "call_0", type: "function", function: { name: "calculator", arguments: '{"expr":"2"}' } }]);
    expect(msgs[3]).toMatchObject({ role: "tool", tool_call_id: "call_0", content: "2" });
    expect((body.tools as Array<{ function: { name: string } }>)[0]!.function.name).toBe("calculator");

    expect(textOf(evs, "thinking_delta")).toBe("Let me think.");
    expect(textOf(evs, "text_delta")).toBe("Checking");
    expect(evs.find((e) => e.type === "tool_call")).toEqual({ type: "tool_call", call: { id: "call_a", name: "calculator", arguments: { expr: "1+1" } } });
    expect(evs.find((e) => e.type === "usage")).toMatchObject({ usage: { inputTokens: 120, outputTokens: 30 } });
    expect(evs.at(-1)).toEqual({ type: "done", stopReason: "tool_use" });
  });

  it("asks again without reasoning_effort when a model rejects it, and remembers", async () => {
    const log: Captured[] = [];
    const p = new MistralProvider({
      apiKey: "k",
      fetch: fakeFetch(
        (r) =>
          r.body?.reasoning_effort
            ? Response.json({ object: "error", message: "reasoning_effort is not supported for this model", type: "invalid_request_error" }, { status: 400 })
            : sse([
                chunk({ content: "Hi" }),
                { ...chunk({}), choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 1 } },
              ]),
        log,
      ),
    });
    const req = { model: "mistral-small-latest", effort: "low" as const, messages: [{ role: "user" as const, content: "Hi" }] };
    const evs = await collect(p.chat(req, new AbortController().signal));
    expect(textOf(evs, "text_delta")).toBe("Hi");
    expect(log.map((l) => "reasoning_effort" in l.body!)).toEqual([true, false]);
    await collect(p.chat(req, new AbortController().signal));
    expect(log.length).toBe(3);
    expect("reasoning_effort" in log[2]!.body!).toBe(false);
  });

  it("reports a rejected key plainly", async () => {
    const p = new MistralProvider({ apiKey: "bad", fetch: fakeFetch(() => Response.json({ message: "Unauthorized" }, { status: 401 }), []) });
    expect(await p.status()).toEqual({ id: "mistral", available: false, error: "Invalid Mistral API key" });
    const evs = await collect(p.chat({ model: "m", messages: [{ role: "user", content: "x" }] }, new AbortController().signal));
    expect(evs.at(-1)).toEqual({ type: "done", stopReason: "error", error: "Invalid Mistral API key" });
  });
});

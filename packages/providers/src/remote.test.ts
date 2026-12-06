import { describe, expect, it } from "vitest";
import type { ChatEvent } from "@myllama/core";
import { AnthropicProvider } from "./anthropic.ts";
import { OpenAIProvider } from "./openai.ts";

function sse(frames: Array<{ event?: string; data: unknown }>, done = false): Response {
  const body =
    frames.map((f) => `${f.event ? `event: ${f.event}\n` : ""}data: ${typeof f.data === "string" ? f.data : JSON.stringify(f.data)}\n\n`).join("") +
    (done ? "data: [DONE]\n\n" : "");
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

interface Captured {
  url: string;
  method: string;
  headers: Headers;
  body: Record<string, unknown> | null;
}

function fakeFetch(route: (req: Captured) => Response, log: Captured[]): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const req: Captured = {
      url,
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
    };
    log.push(req);
    return route(req);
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

// ---------------------------------------------------------------- Anthropic

const supportedLeaf = { supported: true };
const unsupportedLeaf = { supported: false };
const anthropicModels = {
  data: [
    {
      type: "model",
      id: "claude-opus-5-5",
      display_name: "Claude Opus 5.5",
      created_at: "2026-10-01T00:00:00Z",
      max_input_tokens: 1_000_000,
      max_tokens: 128_000,
      capabilities: {
        image_input: supportedLeaf,
        thinking: { supported: true, types: { adaptive: supportedLeaf, enabled: unsupportedLeaf } },
        effort: { supported: true, low: supportedLeaf, medium: supportedLeaf, high: supportedLeaf, xhigh: supportedLeaf, max: supportedLeaf },
      },
    },
    {
      type: "model",
      id: "claude-haiku-4-5",
      display_name: "Claude Haiku 4.5",
      created_at: "2025-10-01T00:00:00Z",
      max_input_tokens: 200_000,
      max_tokens: 64_000,
      capabilities: {
        image_input: supportedLeaf,
        thinking: { supported: true, types: { adaptive: unsupportedLeaf, enabled: supportedLeaf } },
        effort: { supported: false },
      },
    },
  ],
  has_more: false,
  first_id: "claude-opus-5-5",
  last_id: "claude-haiku-4-5",
};

const anthropicStream = (model: string, stop = "end_turn") =>
  sse([
    {
      event: "message_start",
      data: {
        type: "message_start",
        message: {
          id: "msg_1",
          type: "message",
          role: "assistant",
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 90, cache_creation_input_tokens: 0 },
        },
      },
    },
    { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } } },
    { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Let me think." } } },
    { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
    { event: "content_block_start", data: { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } } },
    { event: "content_block_delta", data: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Hello " } } },
    { event: "content_block_delta", data: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "there" } } },
    { event: "content_block_stop", data: { type: "content_block_stop", index: 1 } },
    { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 42 } } },
    { event: "message_stop", data: { type: "message_stop" } },
  ]);

describe("AnthropicProvider", () => {
  const route = (r: Captured) => {
    if (r.url.includes("/v1/models")) return Response.json(anthropicModels);
    return anthropicStream(String(r.body?.model));
  };

  it("lists models with context window and effort levels from capabilities", async () => {
    const log: Captured[] = [];
    const p = new AnthropicProvider({ apiKey: "k", fetch: fakeFetch(route, log) });
    const models = await p.listModels();
    const opus = models.find((m) => m.model === "claude-opus-5-5")!;
    expect(opus).toMatchObject({ ref: "anthropic:claude-opus-5-5", displayName: "Claude Opus 5.5", contextWindow: 1_000_000, maxOutput: 128_000 });
    expect(opus.capabilities).toMatchObject({ chat: true, vision: true, thinking: true, effortLevels: ["low", "medium", "high", "max"] });
    // budget-based thinking model: on/off toggle
    expect(models.find((m) => m.model === "claude-haiku-4-5")!.capabilities.effortLevels).toEqual(["off", "high"]);
    // SDK 1.x sends the API key as a bearer token
    expect(log[0]!.headers.get("authorization")).toBe("Bearer k");
  });

  it("streams adaptive thinking + text, sends effort, caching and fallbacks, no sampling params", async () => {
    const log: Captured[] = [];
    const p = new AnthropicProvider({ apiKey: "k", fetch: fakeFetch(route, log) });
    const evs = await collect(
      p.chat(
        {
          model: "claude-opus-5-5",
          messages: [
            { role: "system", content: "Be brief." },
            { role: "user", content: "hi" },
          ],
          effort: "high",
          options: { temperature: 0.5 },
        },
        new AbortController().signal,
      ),
    );
    const req = log.find((r) => r.url.includes("/v1/messages"))!;
    expect(req.body).toMatchObject({
      model: "claude-opus-5-5",
      system: "Be brief.",
      messages: [{ role: "user", content: "hi" }],
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: "high" },
      cache_control: { type: "ephemeral" },
      fallbacks: "default",
      stream: true,
    });
    expect(req.body).not.toHaveProperty("temperature");
    expect(req.body!.max_tokens).toBe(64_000);
    expect(req.headers.get("anthropic-beta")).toContain("server-side-fallback-2026-07-01");

    expect(textOf(evs, "thinking_delta")).toBe("Let me think.");
    expect(textOf(evs, "text_delta")).toBe("Hello there");
    expect(evs.find((e) => e.type === "usage")).toMatchObject({
      usage: { inputTokens: 100, outputTokens: 42, cacheReadTokens: 90, cacheWriteTokens: 0 },
    });
    expect(evs.at(-1)).toEqual({ type: "done", stopReason: "end" });
  });

  it("uses a thinking budget only when on, for budget-based models, and no fallbacks", async () => {
    const log: Captured[] = [];
    const p = new AnthropicProvider({ apiKey: "k", fetch: fakeFetch(route, log) });
    await collect(p.chat({ model: "claude-haiku-4-5", messages: [{ role: "user", content: "hi" }], effort: "off" }, new AbortController().signal));
    await collect(p.chat({ model: "claude-haiku-4-5", messages: [{ role: "user", content: "hi" }], effort: "high" }, new AbortController().signal));
    const [off, on] = log.filter((r) => r.url.includes("/v1/messages"));
    expect(off!.body).not.toHaveProperty("thinking");
    expect(on!.body).toMatchObject({ thinking: { type: "enabled", budget_tokens: 16_000 } });
    expect(on!.body).not.toHaveProperty("fallbacks");
    expect(on!.body).not.toHaveProperty("output_config");
  });

  it("reports refusals and API errors as done events", async () => {
    const refusing = new AnthropicProvider({
      apiKey: "k",
      fetch: fakeFetch((r) => (r.url.includes("/v1/models") ? Response.json(anthropicModels) : anthropicStream("claude-opus-5-5", "refusal")), []),
    });
    const r = await collect(refusing.chat({ model: "claude-opus-5-5", messages: [{ role: "user", content: "x" }] }, new AbortController().signal));
    expect(r.at(-1)).toMatchObject({ type: "done", stopReason: "refusal" });

    const badKey = new AnthropicProvider({
      apiKey: "bad",
      fetch: fakeFetch(() => Response.json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, { status: 401 }), []),
    });
    expect(await badKey.status()).toMatchObject({ available: false, error: "Invalid Anthropic API key" });
    const e = await collect(badKey.chat({ model: "claude-opus-5-5", messages: [{ role: "user", content: "x" }] }, new AbortController().signal));
    expect(e.at(-1)).toMatchObject({ type: "done", stopReason: "error", error: "Invalid Anthropic API key" });
  });
});

// ---------------------------------------------------------------- OpenAI

const openaiModels = {
  object: "list",
  data: ["gpt-5.2", "gpt-4.1", "text-embedding-3-large", "whisper-1", "o4-mini", "gpt-image-1"].map((id) => ({
    id,
    object: "model",
    created: 1_700_000_000,
    owned_by: "openai",
  })),
};

const responsesStream = () =>
  sse([
    {
      event: "response.reasoning_summary_text.delta",
      data: { type: "response.reasoning_summary_text.delta", item_id: "rs", output_index: 0, summary_index: 0, delta: "Thinking it over.", sequence_number: 1 },
    },
    {
      event: "response.output_text.delta",
      data: { type: "response.output_text.delta", item_id: "m", output_index: 1, content_index: 0, delta: "Hi ", logprobs: [], sequence_number: 2 },
    },
    {
      event: "response.output_text.delta",
      data: { type: "response.output_text.delta", item_id: "m", output_index: 1, content_index: 0, delta: "you", logprobs: [], sequence_number: 3 },
    },
    {
      event: "response.completed",
      data: {
        type: "response.completed",
        sequence_number: 4,
        response: {
          id: "resp_1",
          object: "response",
          status: "completed",
          output: [],
          usage: {
            input_tokens: 12,
            output_tokens: 30,
            total_tokens: 42,
            input_tokens_details: { cached_tokens: 4 },
            output_tokens_details: { reasoning_tokens: 20 },
          },
        },
      },
    },
  ]);

describe("OpenAIProvider", () => {
  it("lists only chat models and marks reasoning models with effort levels", async () => {
    const p = new OpenAIProvider({ apiKey: "k", fetch: fakeFetch(() => Response.json(openaiModels), []) });
    const models = await p.listModels();
    expect(models.map((m) => m.model).sort()).toEqual(["gpt-4.1", "gpt-5.2", "o4-mini"]);
    expect(models.find((m) => m.model === "gpt-5.2")!.capabilities.effortLevels).toEqual(["low", "medium", "high"]);
    expect(models.find((m) => m.model === "gpt-4.1")!.capabilities.effortLevels).toEqual([]);
  });

  it("streams Responses API reasoning summary, text and usage", async () => {
    const log: Captured[] = [];
    const p = new OpenAIProvider({ apiKey: "k", fetch: fakeFetch(() => responsesStream(), log) });
    const evs = await collect(
      p.chat(
        {
          model: "gpt-5.2",
          messages: [
            { role: "system", content: "Be brief." },
            { role: "user", content: "hi" },
          ],
          effort: "medium",
          options: { temperature: 0.2 },
        },
        new AbortController().signal,
      ),
    );
    expect(log[0]!.url).toMatch(/\/responses$/);
    expect(log[0]!.body).toMatchObject({
      model: "gpt-5.2",
      instructions: "Be brief.",
      input: [{ role: "user", content: "hi" }],
      reasoning: { effort: "medium", summary: "auto" },
      stream: true,
      store: false,
    });
    expect(log[0]!.body).not.toHaveProperty("temperature");
    expect(textOf(evs, "thinking_delta")).toBe("Thinking it over.");
    expect(textOf(evs, "text_delta")).toBe("Hi you");
    expect(evs.find((e) => e.type === "usage")).toMatchObject({ usage: { inputTokens: 12, outputTokens: 30, reasoningTokens: 20, cacheReadTokens: 4 } });
    expect(evs.at(-1)).toEqual({ type: "done", stopReason: "end" });
  });

  it("retries once without reasoning summaries when the account can't use them", async () => {
    const log: Captured[] = [];
    let first = true;
    const p = new OpenAIProvider({
      apiKey: "k",
      fetch: fakeFetch(() => {
        if (first) {
          first = false;
          return Response.json(
            {
              error: {
                message: "Your organization must be verified to generate reasoning summaries.",
                type: "invalid_request_error",
                param: "reasoning.summary",
                code: "unsupported_value",
              },
            },
            { status: 400 },
          );
        }
        return responsesStream();
      }, log),
    });
    const evs = await collect(p.chat({ model: "o4-mini", messages: [{ role: "user", content: "hi" }], effort: "low" }, new AbortController().signal));
    expect(log).toHaveLength(2);
    expect((log[1]!.body!.reasoning as Record<string, unknown>).summary).toBeUndefined();
    expect(textOf(evs, "text_delta")).toBe("Hi you");
  });

  it("chat-completions mode for compatible servers, with reasoning_content", async () => {
    const log: Captured[] = [];
    const chunk = (delta: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
      data: { id: "c", object: "chat.completion.chunk", created: 0, model: "local", choices: [{ index: 0, delta, finish_reason: null }], ...extra },
    });
    const p = new OpenAIProvider({
      apiKey: "",
      baseUrl: "http://127.0.0.1:1234/v1",
      fetch: fakeFetch(
        () =>
          sse(
            [
              chunk({ reasoning_content: "hmm" }),
              chunk({ content: "Hel" }),
              chunk({ content: "lo" }),
              {
                data: {
                  id: "c",
                  object: "chat.completion.chunk",
                  created: 0,
                  model: "local",
                  choices: [],
                  usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 },
                },
              },
            ],
            true,
          ),
        log,
      ),
    });
    const evs = await collect(
      p.chat({ model: "local", messages: [{ role: "user", content: "hi" }], options: { temperature: 0.3 } }, new AbortController().signal),
    );
    expect(log[0]!.url).toBe("http://127.0.0.1:1234/v1/chat/completions");
    expect(log[0]!.body).toMatchObject({ model: "local", stream: true, stream_options: { include_usage: true }, temperature: 0.3 });
    expect(textOf(evs, "thinking_delta")).toBe("hmm");
    expect(textOf(evs, "text_delta")).toBe("Hello");
    expect(evs.find((e) => e.type === "usage")).toMatchObject({ usage: { inputTokens: 5, outputTokens: 7 } });
  });
});

// ---------------------------------------------------------------- native web search

describe("native web search", () => {
  it("Claude: sends the web_search tool, reports query and results, adds [n] markers for citations", async () => {
    const log: Captured[] = [];
    const modelsWithSearch = {
      ...anthropicModels,
      data: anthropicModels.data.map((m) => ({ ...m, capabilities: { ...m.capabilities, server_tools: { supported: true, web_search: supportedLeaf } } })),
    };
    const stream = sse([
      {
        event: "message_start",
        data: {
          type: "message_start",
          message: {
            id: "m",
            type: "message",
            role: "assistant",
            model: "claude-opus-5-5",
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 5, output_tokens: 1 },
          },
        },
      },
      {
        event: "content_block_start",
        data: { type: "content_block_start", index: 0, content_block: { type: "server_tool_use", id: "s1", name: "web_search", input: {} } },
      },
      { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"query":"ollama ' } } },
      { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: 'release"}' } } },
      { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
      {
        event: "content_block_start",
        data: {
          type: "content_block_start",
          index: 1,
          content_block: {
            type: "web_search_tool_result",
            tool_use_id: "s1",
            content: [
              { type: "web_search_result", url: "https://a.test", title: "A", encrypted_content: "x", page_age: "2 days ago" },
              { type: "web_search_result", url: "https://b.test", title: "B", encrypted_content: "y", page_age: null },
            ],
          },
        },
      },
      { event: "content_block_stop", data: { type: "content_block_stop", index: 1 } },
      { event: "content_block_start", data: { type: "content_block_start", index: 2, content_block: { type: "text", text: "", citations: [] } } },
      {
        event: "content_block_delta",
        data: {
          type: "content_block_delta",
          index: 2,
          delta: {
            type: "citations_delta",
            citation: { type: "web_search_result_location", url: "https://b.test", title: "B", cited_text: "b", encrypted_index: "e" },
          },
        },
      },
      { event: "content_block_delta", data: { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: "It is 1.0" } } },
      { event: "content_block_stop", data: { type: "content_block_stop", index: 2 } },
      { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 9 } } },
      { event: "message_stop", data: { type: "message_stop" } },
    ]);
    const p = new AnthropicProvider({
      apiKey: "k",
      refusalFallbacks: false,
      fetch: fakeFetch((r) => (r.url.includes("/v1/models") ? Response.json(modelsWithSearch) : stream), log),
    });
    expect((await p.listModels()).find((m) => m.model === "claude-opus-5-5")!.capabilities.nativeWebSearch).toBe(true);
    const evs = await collect(
      p.chat({ model: "claude-opus-5-5", messages: [{ role: "user", content: "latest?" }], nativeWebSearch: true }, new AbortController().signal),
    );
    const req = log.find((r) => r.url.includes("/v1/messages"))!;
    expect(req.body!.tools).toEqual([{ type: "web_search_20260209", name: "web_search", max_uses: 5 }]);
    const search = evs.filter((e) => e.type === "search");
    expect(search).toEqual([
      { type: "search", status: "searching", query: "ollama release" },
      {
        type: "search",
        status: "done",
        results: [
          { title: "A", url: "https://a.test", snippet: "(2 days ago)" },
          { title: "B", url: "https://b.test", snippet: "" },
        ],
      },
    ]);
    expect(textOf(evs, "text_delta")).toBe("It is 1.0 [2]");
  });

  it("OpenAI: sends the web_search tool and turns url citations into sources", async () => {
    const log: Captured[] = [];
    const stream = sse([
      { event: "response.web_search_call.searching", data: { type: "response.web_search_call.searching", item_id: "ws", output_index: 0, sequence_number: 1 } },
      {
        event: "response.output_item.done",
        data: {
          type: "response.output_item.done",
          output_index: 0,
          sequence_number: 2,
          item: { type: "web_search_call", id: "ws", status: "completed", action: { type: "search", query: "ollama release" } },
        },
      },
      {
        event: "response.output_text.delta",
        data: { type: "response.output_text.delta", item_id: "m", output_index: 1, content_index: 0, delta: "It is 1.0", logprobs: [], sequence_number: 3 },
      },
      {
        event: "response.output_text.annotation.added",
        data: {
          type: "response.output_text.annotation.added",
          item_id: "m",
          output_index: 1,
          content_index: 0,
          annotation_index: 0,
          sequence_number: 4,
          annotation: { type: "url_citation", url: "https://a.test", title: "A", start_index: 0, end_index: 9 },
        },
      },
      {
        event: "response.completed",
        data: {
          type: "response.completed",
          sequence_number: 5,
          response: { id: "r", object: "response", status: "completed", output: [], usage: { input_tokens: 3, output_tokens: 4, total_tokens: 7 } },
        },
      },
    ]);
    const p = new OpenAIProvider({ apiKey: "k", fetch: fakeFetch((r) => (r.url.endsWith("/models") ? Response.json(openaiModels) : stream), log) });
    const models = await p.listModels();
    expect(models.find((m) => m.model === "gpt-5.2")!.capabilities.nativeWebSearch).toBe(true);
    const evs = await collect(
      p.chat({ model: "gpt-5.2", messages: [{ role: "user", content: "latest?" }], nativeWebSearch: true }, new AbortController().signal),
    );
    expect(log.at(-1)!.body!.tools).toEqual([{ type: "web_search" }]);
    expect(evs.filter((e) => e.type === "search")).toEqual([
      { type: "search", status: "searching" },
      { type: "search", status: "searching", query: "ollama release" },
      { type: "search", status: "done", results: [{ title: "A", url: "https://a.test", snippet: "" }] },
    ]);
  });
});

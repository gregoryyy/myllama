import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { ChatEvent, ChatRequest, ModelInfo, Provider } from "@myllama/core";
import type { ExtensionContext } from "@myllama/extension-api/server";
import { Store } from "@myllama/store/db";
import openai from "./server/index.ts";
import { chunk, completion, modelList, OpenAiError, splitModel, toEffort, toMessages, toTools } from "./server/openai.ts";

const model = (ref: string, extra: Partial<ModelInfo["capabilities"]> = {}): ModelInfo =>
  ({
    ref,
    provider: ref.split(":")[0]!,
    model: ref.slice(ref.indexOf(":") + 1),
    displayName: ref,
    contextWindow: 8192,
    capabilities: { chat: true, vision: false, tools: true, nativeWebSearch: false, thinking: false, embedding: false, effortLevels: [], ...extra },
  }) as ModelInfo;

describe("OpenAI format (M26)", () => {
  it("reads a project from the model name, else the app's", () => {
    expect(splitModel("project/trip/claude-code:sonnet", null)).toEqual({ projectId: "trip", ref: "claude-code:sonnet" });
    expect(splitModel("ollama:llama3.2:3b", "work")).toEqual({ projectId: "work", ref: "ollama:llama3.2:3b" });
  });

  it("turns OpenAI messages into myllama's: system first (myllama's, then the app's), images, tool calls", () => {
    const msgs = toMessages(
      [
        { role: "system", content: "Be terse." },
        {
          role: "user",
          content: [
            { type: "text", text: "What's this?" },
            { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
            { type: "image_url", image_url: { url: "https://x/y.png" } },
          ],
        },
        { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "lookup", arguments: '{"q":"x"}' } }] },
        { role: "tool", tool_call_id: "c1", content: "found" },
      ],
      "AGENTS.md text",
    );
    expect(msgs[0]).toEqual({ role: "system", content: "AGENTS.md text\n\nBe terse." });
    expect(msgs[1]).toEqual({
      role: "user",
      content: "What's this?\n\n[1 image given by address, not included]",
      images: [{ mime: "image/png", data: "AAAA" }],
    });
    expect(msgs[2]).toEqual({ role: "assistant", content: "", toolCalls: [{ id: "c1", name: "lookup", arguments: { q: "x" } }] });
    expect(msgs[3]).toMatchObject({ role: "tool", content: "found", toolCallId: "c1" });
    expect(() => toMessages([], null)).toThrow(OpenAiError);
    expect(() => toMessages([{ role: "assistant", content: "hi" }], null)).toThrow(/user message/);
    expect(() => toMessages([{ role: "wizard", content: "x" }], null)).toThrow(/unknown message role/);
  });

  it("maps tools and reasoning effort", () => {
    expect(toTools([{ type: "function", function: { name: "f", description: "d", parameters: { type: "object" } } }, { type: "other" }])).toEqual([
      { name: "f", description: "d", parameters: { type: "object" } },
    ]);
    expect(toTools([])).toBeUndefined();
    expect(toEffort("high", model("a:b", { effortLevels: ["off", "low", "medium", "high"] }))).toBe("high");
    expect(toEffort("high", model("a:b"))).toBeUndefined();
  });

  it("answers in OpenAI's shapes", () => {
    const c = completion("id1", "m", 1, {
      text: "",
      reasoning: "",
      calls: [{ id: "t1", name: "f", arguments: { a: 1 } }],
      stop: "tool_use",
      usage: { inputTokens: 5, outputTokens: 2 },
    });
    expect(c.choices[0]).toEqual({
      index: 0,
      message: { role: "assistant", content: null, tool_calls: [{ index: 0, id: "t1", type: "function", function: { name: "f", arguments: '{"a":1}' } }] },
      finish_reason: "tool_calls",
    });
    expect(c.usage).toEqual({ prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 });
    expect(chunk("id1", "m", 1, { type: "text_delta", text: "Hi" }, () => 0)).toMatchObject({
      object: "chat.completion.chunk",
      choices: [{ delta: { content: "Hi" }, finish_reason: null }],
    });
    expect(chunk("id1", "m", 1, { type: "done", stopReason: "max_tokens" }, () => 0)).toMatchObject({ choices: [{ delta: {}, finish_reason: "length" }] });
    expect(chunk("id1", "m", 1, { type: "usage", usage: { inputTokens: 1, outputTokens: 1 } }, () => 0)).toBeNull();
    expect(modelList([model("ollama:x"), { ...model("ollama:embed"), capabilities: { ...model("x:y").capabilities, chat: false } }])).toEqual({
      object: "list",
      data: [{ id: "ollama:x", object: "model", created: 0, owned_by: "ollama" }],
    });
  });
});

describe("/v1 endpoint (M26)", () => {
  function setup(opts: { blocked?: string | null } = {}) {
    const store = new Store(join(mkdtempSync(join(tmpdir(), "myllama-oa-")), "t.db"));
    const seen: ChatRequest[] = [];
    const masked: Array<{ projectId: string | null; providerId: string }> = [];
    const provider: Provider = {
      id: "fake",
      status: async () => ({ id: "fake", available: true }),
      listModels: async () => [],
      async *chat(req: ChatRequest): AsyncGenerator<ChatEvent> {
        seen.push(req);
        yield { type: "text_delta", text: "Hello" };
        yield { type: "text_delta", text: " there" };
        yield { type: "usage", usage: { inputTokens: 12, outputTokens: 3 } };
        yield { type: "done", stopReason: "end" };
      },
    };
    const ctx = {
      id: "openai",
      db: store.db,
      chats: store,
      config: () => ({ port: 7331 }),
      projects: { exists: (id: string) => id === "trip" },
      models: {
        list: async () => [model("fake:m")],
        resolve: async (ref: string) => {
          if (ref !== "fake:m") throw new Error(`model "${ref}" not found`);
          return { provider, providerId: "fake", modelId: "m", model: model("fake:m"), ref };
        },
        billing: () => "local" as const,
        options: () => ({ numCtx: 4096 }),
      },
      budgets: { blocked: () => opts.blocked ?? null },
      privacy: { forRequest: (projectId: string | null, providerId: string) => (masked.push({ projectId, providerId }), null) },
      prompts: { system: (projectId: string | null) => (projectId ? `Prompt of ${projectId}` : null) },
    } as unknown as ExtensionContext;
    openai.init!(ctx);
    const app = new Hono();
    const settings = new Hono();
    openai.routes!(settings, ctx);
    app.route("/api/ext/openai", settings);
    const pub = new Hono();
    openai.publicRoutes!(pub, ctx);
    app.route(openai.publicPath!, pub);
    return { app, store, seen, masked };
  }
  const post = (app: Hono, path: string, body: unknown, key?: string) =>
    app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify(body),
    });

  it("adds apps with a key shown once, and answers only them", async () => {
    const t = setup();
    const made = (await (await post(t.app, "/api/ext/openai/clients", { name: "Zed", projectId: "trip" })).json()) as {
      key: string;
      client: { id: string; hint: string };
    };
    expect(made.key).toMatch(/^mlk-/);
    expect(made.key.endsWith(made.client.hint)).toBe(true);
    expect(JSON.stringify(await (await t.app.request("/api/ext/openai/clients")).json())).not.toContain(made.key);
    expect((await post(t.app, "/api/ext/openai/clients", { name: "zed" })).status).toBe(400);
    expect((await post(t.app, "/api/ext/openai/clients", { name: "X", projectId: "nope" })).status).toBe(404);
    expect(await (await t.app.request("/api/ext/openai/info")).json()).toEqual({ baseUrl: "http://localhost:7331/v1" });
    const none = await t.app.request("/v1/models");
    expect(none.status).toBe(401);
    expect(await none.json()).toMatchObject({ error: { code: "invalid_api_key" } });
    const models = await t.app.request("/v1/models", { headers: { authorization: `Bearer ${made.key}` } });
    expect(await models.json()).toEqual({ object: "list", data: [{ id: "fake:m", object: "model", created: 0, owned_by: "fake" }] });
    // removed: its key stops working
    await t.app.request(`/api/ext/openai/clients/${made.client.id}`, { method: "DELETE" });
    expect((await t.app.request("/v1/models", { headers: { authorization: `Bearer ${made.key}` } })).status).toBe(401);
  });

  it("answers a chat with the project's prompt and masking, and counts it for the app", async () => {
    const t = setup();
    const { key } = (await (await post(t.app, "/api/ext/openai/clients", { name: "Zed", projectId: "trip" })).json()) as { key: string };
    const res = await post(
      t.app,
      "/v1/chat/completions",
      { model: "fake:m", messages: [{ role: "user", content: "Hi" }], temperature: 0.2, max_tokens: 50 },
      key,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      object: "chat.completion",
      model: "fake:m",
      choices: [{ message: { role: "assistant", content: "Hello there" }, finish_reason: "stop" }],
      usage: { total_tokens: 15 },
    });
    expect(t.seen[0]).toMatchObject({
      model: "m",
      messages: [
        { role: "system", content: "Prompt of trip" },
        { role: "user", content: "Hi" },
      ],
      options: { numCtx: 4096, temperature: 0.2, maxOutputTokens: 50 },
    });
    expect(t.masked).toEqual([{ projectId: "trip", providerId: "fake" }]);
    const row = t.store.db.prepare("SELECT kind, client, project_id, input_tokens FROM usage_events").get() as Record<string, unknown>;
    expect(row).toEqual({ kind: "api", client: "Zed", project_id: "trip", input_tokens: 12 });
    const [app] = (await (await t.app.request("/api/ext/openai/clients")).json()) as Array<{ requests: number; inputTokens: number }>;
    expect(app).toMatchObject({ requests: 1, inputTokens: 12 });
    // another project for one request; an unknown model or project is a 404
    await post(t.app, "/v1/chat/completions", { model: "project/trip/fake:m", messages: [{ role: "user", content: "x" }] }, key);
    expect((await post(t.app, "/v1/chat/completions", { model: "project/nope/fake:m", messages: [{ role: "user", content: "x" }] }, key)).status).toBe(404);
    expect((await post(t.app, "/v1/chat/completions", { model: "other:m", messages: [{ role: "user", content: "x" }] }, key)).status).toBe(500);
  });

  it("streams OpenAI chunks ending in [DONE], with usage when asked", async () => {
    const t = setup();
    const { key } = (await (await post(t.app, "/api/ext/openai/clients", { name: "Script" })).json()) as { key: string };
    const res = await post(
      t.app,
      "/v1/chat/completions",
      { model: "fake:m", stream: true, stream_options: { include_usage: true }, messages: [{ role: "user", content: "Hi" }] },
      key,
    );
    const lines = (await res.text())
      .split("\n")
      .filter((l) => l.startsWith("data: "))
      .map((l) => l.slice(6));
    expect(lines.at(-1)).toBe("[DONE]");
    const chunks = lines
      .slice(0, -1)
      .map((l) => JSON.parse(l) as { choices: Array<{ delta: { content?: string; role?: string }; finish_reason: string | null }>; usage?: unknown });
    expect(chunks[0]!.choices[0]!.delta).toEqual({ role: "assistant", content: "" });
    expect(chunks.flatMap((c) => c.choices.map((x) => x.delta.content ?? "")).join("")).toBe("Hello there");
    expect(chunks.find((c) => c.choices[0]?.finish_reason)?.choices[0]?.finish_reason).toBe("stop");
    expect(chunks.at(-1)).toMatchObject({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 } });
  });

  it("refuses a request a budget stops", async () => {
    const t = setup({ blocked: "the daily budget ($1) is used up" });
    const { key } = (await (await post(t.app, "/api/ext/openai/clients", { name: "Script" })).json()) as { key: string };
    const res = await post(t.app, "/v1/chat/completions", { model: "fake:m", messages: [{ role: "user", content: "Hi" }] }, key);
    expect(res.status).toBe(429);
    expect(t.seen).toEqual([]);
  });
});

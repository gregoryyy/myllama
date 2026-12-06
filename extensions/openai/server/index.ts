// The OpenAI-compatible API (ROAD.md §3 M26): other apps on this computer (editors, scripts) use
// myllama's models at http://localhost:<port>/v1 with a key of their own. A request runs on the model it
// names, with its project's prompt and masking and the budgets, and its usage is counted for the app.
//   GET  /v1/models              the chat models (ids are myllama's model references)
//   POST /v1/chat/completions    OpenAI's chat format, streamed (SSE) or not
// Settings (under /api/ext/openai, for this browser):
//   GET    /clients               the apps and what they used
//   POST   /clients               {name, projectId?} → {client, key} (the key is shown only now)
//   PATCH  /clients/:id           {projectId}
//   DELETE /clients/:id
import { randomBytes } from "node:crypto";
import type { ChatEvent } from "@myllama/core";
import { HttpError, parse, withErrors } from "@myllama/extension-api/http";
import { defineExtension, type ExtensionContext } from "@myllama/extension-api/server";
import { privacyChat } from "@myllama/privacy/pseudonyms";
import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { Clients, type ApiClient } from "./clients.ts";
import {
  chunk,
  collect,
  completion,
  modelList,
  OpenAiError,
  splitModel,
  toEffort,
  toMessages,
  toTools,
  usageBody,
  type Collected,
  type OpenAiRequest,
} from "./openai.ts";

let clients: Clients;

/** The app a request's key belongs to (Authorization: Bearer mlk-…). */
function clientOf(c: Context): ApiClient {
  const auth = c.req.header("authorization") ?? "";
  const key = /^Bearer\s+(\S+)$/i.exec(auth)?.[1] ?? c.req.header("x-api-key");
  const client = clients.byKey(key);
  if (!client)
    throw new OpenAiError(401, "Invalid API key: add this app in myllama (Settings → Other apps) and use its key.", "invalid_request_error", "invalid_api_key");
  return client;
}

const answer = (c: Context, err: unknown) => {
  const e =
    err instanceof OpenAiError
      ? err
      : err instanceof HttpError
        ? new OpenAiError(err.status === 404 ? 404 : 400, err.message)
        : new OpenAiError(500, (err as Error).message);
  return c.json(e.body(), e.status);
};

/** Run one chat request from an app: the model, its project's prompt and masking, budgets, usage. */
async function chat(c: Context, ctx: ExtensionContext) {
  const client = clientOf(c);
  const body = ((await c.req.json().catch(() => null)) ?? {}) as OpenAiRequest;
  if (typeof body.model !== "string" || !body.model.trim()) throw new OpenAiError(400, "model is required (one of GET /v1/models)");
  const { projectId, ref } = splitModel(body.model, client.projectId);
  if (projectId && !ctx.projects.exists(projectId)) throw new OpenAiError(404, `project ${projectId} not found`);
  const rm = await ctx.models.resolve(ref);
  const blocked = ctx.budgets.blocked(rm.providerId, projectId);
  if (blocked) throw new OpenAiError(429, `Not sent: ${blocked} (Stats → Budgets).`);
  const messages = toMessages(body.messages, ctx.prompts.system(projectId, rm.ref));
  const opts = ctx.models.options(rm.ref);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  const req = {
    model: rm.modelId,
    messages,
    tools: toTools(body.tools),
    toolChoice: body.tool_choice === "none" ? ("none" as const) : undefined,
    effort: toEffort(body.reasoning_effort, rm.model),
    keepAlive: opts.keepAlive,
    options: {
      numCtx: opts.numCtx,
      temperature: num(body.temperature) ?? opts.temperature,
      maxOutputTokens: num(body.max_completion_tokens) ?? num(body.max_tokens) ?? opts.maxOutputTokens,
    },
  };
  // masking: the project's switches (or the defaults); local models get the real text
  const run = privacyChat(ctx.privacy.forRequest(projectId, rm.providerId), (r, signal) => rm.provider.chat(r, signal));
  const signal = c.req.raw.signal;
  const id = `chatcmpl-${randomBytes(12).toString("hex")}`;
  const created = Math.floor(Date.now() / 1000);
  const model = body.model;
  const record = (got: Collected) => {
    const u = got.usage;
    clients.used(client.id, u?.inputTokens ?? 0, u?.outputTokens ?? 0);
    if (!u) return;
    ctx.chats.insertUsage({
      provider: rm.providerId,
      modelRef: rm.ref,
      kind: "api",
      billing: ctx.models.billing(rm.providerId),
      projectId,
      client: client.name,
      inputTokens: u.inputTokens,
      outputTokens: u.outputTokens,
      reasoningTokens: u.reasoningTokens,
      cacheReadTokens: u.cacheReadTokens,
      cacheWriteTokens: u.cacheWriteTokens,
      ttftMs: u.ttftMs,
      durationMs: u.durationMs,
      outputTokensPerSec: u.outputTokensPerSec,
      estimated: u.estimated ?? false,
    });
  };
  const got: Collected = { text: "", reasoning: "", calls: [] };

  if (body.stream !== true) {
    for await (const ev of run(req, signal)) collect(got, ev);
    record(got);
    if (got.error && !got.text) throw new OpenAiError(502, `The model failed: ${got.error}`);
    return c.json(completion(id, model, created, got));
  }
  const includeUsage = body.stream_options?.include_usage === true;
  return streamSSE(c, async (s) => {
    let tools = 0;
    await s.writeSSE({
      data: JSON.stringify({
        id,
        object: "chat.completion.chunk",
        created,
        model,
        choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }],
      }),
    });
    try {
      for await (const ev of run(req, signal) as AsyncIterable<ChatEvent>) {
        collect(got, ev);
        const out = chunk(id, model, created, ev, () => tools++);
        if (out) await s.writeSSE({ data: JSON.stringify(out) });
      }
    } catch (err) {
      got.error = (err as Error).message;
    }
    record(got);
    if (got.error) await s.writeSSE({ data: JSON.stringify(new OpenAiError(502, `The model failed: ${got.error}`).body()) });
    if (includeUsage)
      await s.writeSSE({ data: JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [], usage: usageBody(got.usage) ?? null }) });
    await s.writeSSE({ data: "[DONE]" });
  });
}

const NewClient = z.object({ name: z.string().trim().min(1).max(60), projectId: z.string().nullable().optional() });

export default defineExtension({
  init(ctx) {
    clients = new Clients(ctx.db);
  },
  routes(app, ctx) {
    const projectOf = (id: string | null | undefined) => {
      if (!id) return null;
      if (!ctx.projects.exists(id)) throw new HttpError(404, "project not found");
      return id;
    };
    app.get("/clients", (c) => c.json(clients.list()));
    // where apps reach the API (the server's port, not the dev UI's)
    app.get("/info", (c) => c.json({ baseUrl: `http://localhost:${ctx.config().port}/v1` }));
    const add = withErrors<null>(async (c) => {
      const b = await parse(c, NewClient);
      try {
        return c.json(clients.add(b.name, projectOf(b.projectId)), 201);
      } catch (err) {
        if (err instanceof HttpError) throw err;
        throw new HttpError(400, (err as Error).message);
      }
    });
    app.post("/clients", (c) => add(c, null));
    const patch = withErrors<null>(async (c) => {
      const b = await parse(c, z.object({ projectId: z.string().nullable() }));
      const client = clients.setProject(c.req.param("id")!, projectOf(b.projectId));
      if (!client) throw new HttpError(404, "app not found");
      return c.json(client);
    });
    app.patch("/clients/:id", (c) => patch(c, null));
    app.delete("/clients/:id", (c) => (clients.remove(c.req.param("id")) ? c.body(null, 204) : c.json({ error: "app not found" }, 404)));
  },
  publicPath: "/v1",
  publicRoutes(app, ctx) {
    app.get("/models", async (c) => {
      try {
        clientOf(c);
        return c.json(modelList(await ctx.models.list()));
      } catch (err) {
        return answer(c, err);
      }
    });
    app.post("/chat/completions", async (c) => {
      try {
        return await chat(c, ctx);
      } catch (err) {
        return answer(c, err);
      }
    });
  },
});

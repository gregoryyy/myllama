// Ollama adapter over the native HTTP API (not the OpenAI shim). DESIGN.md §3.2.
import type {
  ChatEvent,
  ChatRequest,
  Effort,
  ModelInfo,
  Provider,
  ProviderStatus,
  StopReason,
} from "@myllama/core";
import { parseNdjson } from "./ndjson.ts";
import { StreamClock } from "./timing.ts";

interface TagsResponse {
  models: Array<{
    name: string;
    model: string;
    size: number;
    modified_at: string;
    capabilities?: string[];
    details?: { family?: string; parameter_size?: string; quantization_level?: string };
  }>;
}

interface ShowResponse {
  model_info?: Record<string, unknown>;
  /** "num_ctx 4096\nstop ..." */
  parameters?: string;
  capabilities?: string[];
}

interface ChatChunk {
  message?: { role: string; content?: string; thinking?: string; tool_calls?: Array<{ function?: { name?: string; arguments?: Record<string, unknown> | string } }> };
  done: boolean;
  done_reason?: string;
  error?: string;
  total_duration?: number; // ns
  load_duration?: number;
  prompt_eval_count?: number;
  prompt_eval_cached_count?: number;
  prompt_eval_duration?: number;
  eval_count?: number;
  eval_duration?: number;
}

export interface OllamaOptions {
  baseUrl: string;
  /** injectable for tests */
  fetch?: typeof fetch;
}

/** Ollama capability strings that mean the model can chat. */
const CHAT_CAPS = new Set(["completion"]);

/** Models whose `think` takes a level ("low" | "medium" | "high") instead of true/false: gpt-oss. */
export function takesThinkLevels(name: string, family?: string): boolean {
  return family === "gptoss" || /gpt-oss/i.test(name);
}

/** The level gpt-oss gets: it can't stop thinking, and High is its most. */
const thinkLevel = (e: Effort): "low" | "medium" | "high" => (e === "off" || e === "low" ? "low" : e === "medium" ? "medium" : "high");

export class OllamaProvider implements Provider {
  readonly id = "ollama";
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  /** context_length per model digest-less name; /api/show is slow-ish, so cache it */
  private readonly showCache = new Map<string, { modifiedAt: string; contextWindow?: number }>();
  /** models found to take think levels (also by family, so a renamed copy of gpt-oss keeps them) */
  private readonly levelled = new Set<string>();

  constructor(opts: OllamaOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.fetchImpl = opts.fetch ?? fetch;
  }

  /** context length each model last ran with (from /api/ps), so the meter knows it after the model unloads */
  private readonly runtimeCtx = new Map<string, number>();
  private psCache: { at: number; models: Array<{ name: string; model: string; context_length?: number }> } | null = null;

  /**
   * The context the model actually runs with. Ollama picks it at load time (OLLAMA_CONTEXT_LENGTH, or by
   * available memory), usually far below the trained window; prompts longer than it are truncated.
   */
  async runtimeContextWindow(model: string): Promise<number | undefined> {
    try {
      if (!this.psCache || Date.now() - this.psCache.at > 3000) {
        const res = await this.fetchImpl(`${this.baseUrl}/api/ps`, { signal: AbortSignal.timeout(1500) });
        if (res.ok) this.psCache = { at: Date.now(), models: ((await res.json()) as { models?: [] }).models ?? [] };
      }
      const hit = this.psCache?.models.find((m) => m.name === model || m.model === model);
      if (hit?.context_length) this.runtimeCtx.set(model, hit.context_length);
    } catch {
      /* fall back to the last value seen */
    }
    return this.runtimeCtx.get(model);
  }

  async status(): Promise<ProviderStatus> {
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/api/version`, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) return { id: this.id, available: false, error: `HTTP ${res.status}` };
      const { version } = (await res.json()) as { version: string };
      return { id: this.id, available: true, version };
    } catch (err) {
      return { id: this.id, available: false, error: `cannot reach Ollama at ${this.baseUrl}: ${errMessage(err)}` };
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/tags`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`Ollama /api/tags: HTTP ${res.status}`);
    const tags = (await res.json()) as TagsResponse;

    return Promise.all(
      tags.models.map(async (m): Promise<ModelInfo> => {
        const caps = new Set(m.capabilities ?? []);
        const contextWindow = await this.contextWindow(m.name, m.modified_at);
        const thinking = caps.has("thinking");
        // Ollama's think flag is on/off for most models: a toggle, not levels; gpt-oss takes a level
        // and can't turn thinking off (DESIGN.md §3.6)
        const levels = takesThinkLevels(m.name, m.details?.family);
        if (levels) this.levelled.add(m.name);
        const effortLevels: Effort[] = levels ? ["low", "medium", "high"] : thinking ? ["off", "high"] : [];
        return {
          ref: `ollama:${m.name}`,
          provider: this.id,
          model: m.name,
          displayName: m.name.replace(/:latest$/, ""),
          contextWindow,
          capabilities: {
            chat: [...caps].some((c) => CHAT_CAPS.has(c)),
            vision: caps.has("vision"),
            tools: caps.has("tools"),
            thinking: thinking || levels,
            embedding: caps.has("embedding"),
            effortLevels,
          },
          details: {
            family: m.details?.family || undefined,
            parameterSize: m.details?.parameter_size || undefined,
            quantization: m.details?.quantization_level || undefined,
            sizeBytes: m.size,
            modifiedAt: m.modified_at,
          },
        };
      }),
    );
  }

  private async contextWindow(name: string, modifiedAt: string): Promise<number | undefined> {
    const cached = this.showCache.get(name);
    if (cached && cached.modifiedAt === modifiedAt) return cached.contextWindow;
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/api/show`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: name }),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return undefined;
      const show = (await res.json()) as ShowResponse;
      const entry = Object.entries(show.model_info ?? {}).find(([k]) => k.endsWith(".context_length"));
      const trained = typeof entry?.[1] === "number" ? entry[1] : undefined;
      // a model built with PARAMETER num_ctx runs with that window
      const numCtx = Number(/(?:^|\n)\s*num_ctx\s+(\d+)/.exec(show.parameters ?? "")?.[1]) || undefined;
      const contextWindow = numCtx && trained ? Math.min(numCtx, trained) : (numCtx ?? trained);
      this.showCache.set(name, { modifiedAt, contextWindow });
      return contextWindow;
    } catch {
      return undefined;
    }
  }

  async *chat(req: ChatRequest, signal: AbortSignal): AsyncGenerator<ChatEvent> {
    const clock = new StreamClock();
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(chatBody(req, this.levelled.has(req.model) || takesThinkLevels(req.model))),
        signal,
      });
    } catch (err) {
      if (signal.aborted) return yield { type: "done", stopReason: "aborted" };
      return yield { type: "done", stopReason: "error", error: `cannot reach Ollama: ${errMessage(err)}` };
    }
    if (!res.ok || !res.body) return yield { type: "done", stopReason: "error", error: await httpError(res) };

    let calledTools = false;
    try {
      for await (const chunk of parseNdjson<ChatChunk>(res.body)) {
        if (chunk.error) return yield { type: "done", stopReason: "error", error: chunk.error };
        const { thinking, content } = chunk.message ?? {};
        if (thinking || content) clock.mark();
        if (thinking) yield { type: "thinking_delta", text: thinking };
        if (content) yield { type: "text_delta", text: content };
        for (const call of toolCalls(chunk)) {
          calledTools = true;
          yield { type: "tool_call", call };
        }
        if (chunk.done) {
          yield { type: "usage", usage: chunkUsage(chunk, clock) };
          return yield { type: "done", stopReason: calledTools ? "tool_use" : mapDoneReason(chunk.done_reason) };
        }
      }
      // stream ended without done:true
      yield { type: "done", stopReason: signal.aborted ? "aborted" : "error", error: signal.aborted ? undefined : "stream ended unexpectedly" };
    } catch (err) {
      if (signal.aborted) return yield { type: "done", stopReason: "aborted" };
      yield { type: "done", stopReason: "error", error: errMessage(err) };
    }
  }
}

/** The /api/chat body: messages (tool calls, images, thinking), think, tools, keep-alive and options. */
function chatBody(req: ChatRequest, levels: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: req.model,
    stream: true,
    messages: req.messages.map((m) => ({
      role: m.role,
      content: m.content,
      ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map((c) => ({ function: { name: c.name, arguments: c.arguments } })) } : {}),
      ...(m.role === "tool" ? { tool_name: m.toolName } : {}),
      ...(m.images?.length ? { images: m.images.map((i) => i.data) } : {}),
      ...(m.thinking ? { thinking: m.thinking } : {}),
    })),
  };
  if (req.effort !== undefined) body.think = levels ? thinkLevel(req.effort) : req.effort !== "off";
  if (req.tools?.length && req.toolChoice !== "none") body.tools = req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
  if (req.keepAlive) body.keep_alive = req.keepAlive;
  const options: Record<string, unknown> = {};
  if (req.options?.numCtx) options.num_ctx = req.options.numCtx;
  if (req.options?.temperature !== undefined) options.temperature = req.options.temperature;
  if (req.options?.maxOutputTokens) options.num_predict = req.options.maxOutputTokens;
  if (Object.keys(options).length) body.options = options;
  return body;
}

/** Ollama's error message from a failed response (JSON `error`, else the status and text). */
async function httpError(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  try {
    return (JSON.parse(text) as { error?: string }).error ?? `Ollama HTTP ${res.status}`;
  } catch {
    return `Ollama HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ""}`;
  }
}

/** A chunk's tool calls with ids of our own (Ollama gives none). */
function toolCalls(chunk: ChatChunk): Array<{ id: string; name: string; arguments: Record<string, unknown> }> {
  return (chunk.message?.tool_calls ?? []).flatMap((tc) =>
    tc.function?.name
      ? [{ id: `call_${Math.random().toString(36).slice(2, 10)}`, name: tc.function.name, arguments: typeof tc.function.arguments === "string" ? safeJson(tc.function.arguments) : (tc.function.arguments ?? {}) }]
      : [],
  );
}

/** Usage from the final chunk: Ollama measures generation itself, so its own timings are used. */
function chunkUsage(chunk: ChatChunk, clock: StreamClock) {
  const outputTokens = chunk.eval_count ?? 0;
  const evalSec = (chunk.eval_duration ?? 0) / 1e9;
  const { ttftMs, durationMs } = clock.stats(outputTokens);
  return {
    inputTokens: chunk.prompt_eval_count ?? 0,
    outputTokens,
    cacheReadTokens: chunk.prompt_eval_cached_count,
    ttftMs,
    durationMs: chunk.total_duration ? Math.round(chunk.total_duration / 1e6) : durationMs,
    outputTokensPerSec: evalSec > 0 ? Math.round((outputTokens / evalSec) * 10) / 10 : undefined,
  };
}

function safeJson(s: string): Record<string, unknown> {
  try {
    const v = JSON.parse(s) as unknown;
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function mapDoneReason(reason: string | undefined): StopReason {
  switch (reason) {
    case "length":
      return "max_tokens";
    case "stop":
    case undefined:
      return "end";
    default:
      return "end";
  }
}

function errMessage(err: unknown): string {
  if (err instanceof Error) return (err.cause instanceof Error ? `${err.message} (${err.cause.message})` : err.message);
  return String(err);
}

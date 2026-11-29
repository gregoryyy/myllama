// Anthropic Messages API adapter (official SDK, streaming). DESIGN.md §3.3.
//
// - Thinking: adaptive with display "summarized" (so reasoning streams visibly) on models that support
//   it; depth via output_config.effort. Current models can't turn thinking off, so they offer no "off"
//   level. Older budget-based models get an on/off toggle that maps to a thinking budget.
// - Sampling parameters are never sent (the current API version rejects them).
// - History is sent as plain text. Earlier thinking blocks are not replayed; dropping all of them is
//   allowed and avoids the history-editing check when a chat mixes models.
// - Refusal fallbacks (server-side, beta) for the models that support them, when enabled.
import Anthropic from "@anthropic-ai/sdk";
import { StreamClock } from "./timing.ts";
import { TextBreaks } from "./textBreaks.ts";
import type {
  ChatMessage, ChatEvent, ChatRequest, Effort, ModelInfo, Provider, ProviderStatus, StopReason, WebSource } from "@myllama/core";

export interface AnthropicOptions {
  id?: string;
  apiKey: string;
  baseUrl?: string;
  /** server-side refusal fallbacks (beta) on models that support them */
  refusalFallbacks?: boolean;
  /** top-level automatic prompt caching */
  promptCaching?: boolean;
  fetch?: typeof fetch;
}

/** Models that accept server-side `fallbacks: "default"`. */
const FALLBACK_MODELS = /^claude-(fable-5-[12]|opus-5|opus-5-5|sonnet-5-5)$/;
const FALLBACK_BETA = "server-side-fallback-2026-07-01";
/** Models that take the dynamic-filtering web search tool; others get the basic variant. */
const WEB_SEARCH_2026 = /^claude-(fable|mythos|opus-(5|4-[678])|sonnet-(5|4-6))/;
/** A paused server-tool turn is continued at most this many times. */
const MAX_CONTINUATIONS = 3;

interface ModelTraits {
  adaptive: boolean;
  budgetThinking: boolean;
  effortLevels: Effort[];
  maxOutput: number;
  webSearch: boolean;
}

const EFFORT_KEYS = ["low", "medium", "high", "max"] as const;

/** Read a `supported` leaf from the untyped-ish capability tree without trusting its shape. */
function supported(node: unknown): boolean {
  return typeof node === "object" && node !== null && (node as { supported?: unknown }).supported === true;
}

export class AnthropicProvider implements Provider {
  readonly id: string;
  private readonly client: Anthropic;
  private readonly opts: AnthropicOptions;
  private traits = new Map<string, ModelTraits>();

  constructor(opts: AnthropicOptions) {
    this.id = opts.id ?? "anthropic";
    this.opts = opts;
    this.client = new Anthropic({ apiKey: opts.apiKey, baseURL: opts.baseUrl, fetch: opts.fetch, maxRetries: 2 });
  }

  async status(): Promise<ProviderStatus> {
    try {
      await this.client.models.list({ limit: 1 });
      return { id: this.id, available: true };
    } catch (err) {
      return { id: this.id, available: false, error: describeError(err) };
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    const out: ModelInfo[] = [];
    for await (const m of this.client.models.list({ limit: 100 })) {
      const caps = (m.capabilities ?? null) as Record<string, unknown> | null;
      const thinking = (caps?.thinking ?? {}) as { supported?: boolean; types?: Record<string, unknown> };
      const effort = (caps?.effort ?? {}) as Record<string, unknown>;
      const adaptive = supported(thinking.types?.adaptive);
      const budgetThinking = !adaptive && supported(thinking.types?.enabled);
      const effortLevels: Effort[] = supported(effort)
        ? EFFORT_KEYS.filter((k) => supported(effort[k]))
        : budgetThinking
          ? ["off", "high"]
          : [];
      const maxOutput = m.max_tokens ?? 64_000;
      const webSearch = supported((caps?.server_tools as Record<string, unknown> | undefined)?.web_search);
      this.traits.set(m.id, { adaptive, budgetThinking, effortLevels, maxOutput, webSearch });
      out.push({
        ref: `${this.id}:${m.id}`,
        provider: this.id,
        model: m.id,
        displayName: m.display_name || m.id,
        contextWindow: m.max_input_tokens ?? undefined,
        maxOutput,
        capabilities: {
          chat: true,
          vision: supported(caps?.image_input),
          tools: true,
          thinking: adaptive || budgetThinking || supported(thinking),
          embedding: false,
          effortLevels,
          nativeWebSearch: webSearch,
        },
        details: { modifiedAt: m.created_at },
      });
    }
    return out;
  }

  private async traitsFor(model: string): Promise<ModelTraits> {
    if (!this.traits.has(model)) await this.listModels().catch(() => undefined);
    return this.traits.get(model) ?? { adaptive: true, budgetThinking: false, effortLevels: [], maxOutput: 64_000, webSearch: false };
  }

  /** Exact input tokens via the free count_tokens endpoint (system + messages; no tools). */
  async countTokens(req: ChatRequest, signal?: AbortSignal): Promise<number> {
    const system = req.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const messages = req.messages
      .filter((m) => m.role !== "system")
      .reduce<Anthropic.MessageParam[]>(toAnthropicMessages, []);
    const r = await this.client.messages.countTokens({ model: req.model, messages, ...(system ? { system } : {}) }, { signal });
    return r.input_tokens;
  }

  async *chat(req: ChatRequest, signal: AbortSignal): AsyncGenerator<ChatEvent> {
    const clock = new StreamClock();
    const { params, messages } = buildParams(req, await this.traitsFor(req.model), this.opts.promptCaching !== false);
    const useFallbacks = this.opts.refusalFallbacks !== false && FALLBACK_MODELS.test(req.model);
    const state = new StreamState(clock);
    try {
      let turn = messages;
      for (let round = 0; ; round++) {
        const stream = useFallbacks
          ? this.client.beta.messages.stream(
              { ...(params as Anthropic.Beta.MessageCreateParamsNonStreaming), messages: turn, betas: [FALLBACK_BETA], fallbacks: "default" },
              { signal },
            )
          : this.client.messages.stream({ ...params, messages: turn }, { signal });
        state.newRound();
        for await (const ev of stream as AsyncIterable<Anthropic.RawMessageStreamEvent>) yield* state.handle(ev);
        const final = await stream.finalMessage();
        if (final.stop_reason === "tool_use") yield { type: "turn_raw", raw: final.content };
        // A long server-tool turn can pause; continue it by sending the partial assistant turn back.
        if (final.stop_reason === "pause_turn" && round < MAX_CONTINUATIONS) {
          turn = [...turn, { role: "assistant", content: final.content as Anthropic.ContentBlockParam[] }];
          continue;
        }
        break;
      }
    } catch (err) {
      if (signal.aborted) return yield { type: "done", stopReason: "aborted" };
      return yield { type: "done", stopReason: "error", error: describeError(err) };
    }
    yield { type: "usage", usage: state.usage() };
    yield { type: "done", stopReason: state.stopReason, ...(state.refusal ? { error: state.refusal } : {}) };
  }
}

/** The request: system prompt apart, thinking by the model's traits, web search and client tools. */
function buildParams(req: ChatRequest, t: ModelTraits, caching: boolean): { params: Anthropic.MessageCreateParamsNonStreaming; messages: Anthropic.MessageParam[] } {
  const system = req.messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");
  const messages = req.messages.filter((m) => m.role !== "system").reduce<Anthropic.MessageParam[]>(toAnthropicMessages, []);
  const maxTokens = Math.min(req.options?.maxOutputTokens ?? 64_000, t.maxOutput);
  const params: Anthropic.MessageCreateParamsNonStreaming = {
    model: req.model,
    max_tokens: maxTokens,
    messages,
    ...(system ? { system } : {}),
    ...(caching ? { cache_control: { type: "ephemeral" as const } } : {}),
  };
  const effortOn = !!req.effort && req.effort !== "off";
  if (t.adaptive) {
    params.thinking = { type: "adaptive", display: "summarized" };
    if (effortOn) params.output_config = { effort: req.effort as Exclude<Effort, "off"> };
  } else if (t.budgetThinking && effortOn) {
    params.thinking = { type: "enabled", budget_tokens: Math.max(1024, Math.min(16_000, maxTokens - 1024)) };
  }
  const tools: Anthropic.ToolUnion[] = [];
  if (req.nativeWebSearch)
    tools.push(WEB_SEARCH_2026.test(req.model) ? { type: "web_search_20260209", name: "web_search", max_uses: 5 } : { type: "web_search_20250305", name: "web_search", max_uses: 5 });
  for (const tool of req.tools ?? []) {
    if (req.nativeWebSearch && tool.name === "web_search") continue;
    tools.push({ name: tool.name, description: tool.description, input_schema: tool.parameters as Anthropic.Tool.InputSchema });
  }
  if (tools.length) params.tools = tools;
  if (req.tools?.length && req.toolChoice === "none") params.tool_choice = { type: "none" };
  return { params, messages };
}

const parseJson = <T>(json: string, fallback: T): T => {
  try {
    return (JSON.parse(json || "{}") as T) ?? fallback;
  } catch {
    return fallback; // malformed or partial input
  }
};

/**
 * One answer's stream, across paused-turn continuations: usage, the stop reason, client tool calls and
 * web search inputs being assembled, search results numbered in order, and citations per text block
 * (turned into [n] markers when the block ends). `handle` maps one SDK event to ours.
 */
class StreamState {
  inputTokens = 0;
  cacheRead = 0;
  cacheWrite = 0;
  outputTokens = 0;
  stopReason: StopReason = "end";
  refusal: string | undefined;
  private readonly sources: WebSource[] = [];
  /** block index → client tool call being streamed */
  private readonly clientTools = new Map<number, { id: string; name: string; json: string }>();
  /** block index → web search input being streamed */
  private readonly searchInput = new Map<number, string>();
  /** block index → urls cited by that text block */
  private readonly citations = new Map<number, Set<string>>();
  private breaks = new TextBreaks();

  constructor(private readonly clock: StreamClock) {}

  newRound(): void {
    this.breaks = new TextBreaks();
  }

  *handle(ev: Anthropic.RawMessageStreamEvent): Generator<ChatEvent> {
    switch (ev.type) {
      case "message_start": {
        const u = ev.message.usage;
        this.inputTokens = u.input_tokens ?? 0;
        this.cacheRead = u.cache_read_input_tokens ?? 0;
        this.cacheWrite = u.cache_creation_input_tokens ?? 0;
        return;
      }
      case "content_block_start":
        return yield* this.blockStart(ev.index, ev.content_block as { type: string; name?: string; content?: unknown; id?: string });
      case "content_block_delta":
        return yield* this.delta(ev.index, ev.delta);
      case "content_block_stop":
        return yield* this.blockStop(ev.index);
      case "message_delta":
        return this.messageDelta(ev);
      default:
        return;
    }
  }

  private *blockStart(index: number, b: { type: string; name?: string; content?: unknown; id?: string }): Generator<ChatEvent> {
    if (b.type !== "text" && b.type !== "thinking" && b.type !== "redacted_thinking") this.breaks.interrupt();
    if (b.type === "tool_use" && b.name) this.clientTools.set(index, { id: b.id ?? "", name: b.name, json: "" });
    else if (b.type === "server_tool_use" && b.name === "web_search") this.searchInput.set(index, "");
    else if (b.type === "web_search_tool_result" && Array.isArray(b.content)) yield { type: "search", status: "done", results: this.addResults(b.content) };
  }

  /** New search results, numbered after the ones seen before (duplicates skipped). */
  private addResults(content: Array<{ type: string; url: string; title: string; page_age?: string | null }>): WebSource[] {
    const found: WebSource[] = [];
    for (const r of content) {
      if (r.type !== "web_search_result" || this.sources.some((x) => x.url === r.url)) continue;
      const src = { title: r.title, url: r.url, snippet: r.page_age ? `(${r.page_age})` : "" };
      this.sources.push(src);
      found.push(src);
    }
    return found;
  }

  private *delta(index: number, d: Anthropic.RawContentBlockDeltaEvent["delta"]): Generator<ChatEvent> {
    if (d.type === "text_delta" && d.text) {
      this.clock.mark();
      yield { type: "text_delta", text: this.breaks.text(d.text) };
    } else if (d.type === "thinking_delta" && d.thinking) {
      this.clock.mark();
      yield { type: "thinking_delta", text: d.thinking };
    } else if (d.type === "input_json_delta") {
      const tool = this.clientTools.get(index);
      if (tool) tool.json += d.partial_json;
      else if (this.searchInput.has(index)) this.searchInput.set(index, this.searchInput.get(index)! + d.partial_json);
    } else if (d.type === "citations_delta" && d.citation.type === "web_search_result_location") {
      const set = this.citations.get(index) ?? new Set<string>();
      set.add(d.citation.url);
      this.citations.set(index, set);
    }
  }

  private *blockStop(index: number): Generator<ChatEvent> {
    const tool = this.clientTools.get(index);
    if (tool) {
      this.clientTools.delete(index);
      yield { type: "tool_call", call: { id: tool.id, name: tool.name, arguments: parseJson<Record<string, unknown>>(tool.json, {}) } };
    }
    if (this.searchInput.has(index)) {
      const query = String(parseJson<{ query?: unknown }>(this.searchInput.get(index)!, {}).query ?? "");
      this.searchInput.delete(index);
      yield { type: "search", status: "searching", query };
    }
    // Claude's citations are structured, not inline; add [n] markers matching the sources list
    const marks = this.markers(index);
    if (marks) yield { type: "text_delta", text: marks };
  }

  /** " [1][3]" for the sources a text block cited, or "" */
  private markers(index: number): string {
    const cited = this.citations.get(index);
    this.citations.delete(index);
    if (!cited?.size) return "";
    const nums = [...cited]
      .map((url) => this.sources.findIndex((x) => x.url === url) + 1)
      .filter((n) => n > 0)
      .sort((a, b) => a - b);
    return nums.length ? ` ${nums.map((n) => `[${n}]`).join("")}` : "";
  }

  private messageDelta(ev: Anthropic.RawMessageDeltaEvent): void {
    const u = ev.usage as { output_tokens?: number | null; input_tokens?: number | null; cache_read_input_tokens?: number | null };
    if (u.output_tokens != null) this.outputTokens += u.output_tokens;
    if (u.input_tokens != null) this.inputTokens = u.input_tokens;
    if (u.cache_read_input_tokens != null) this.cacheRead = u.cache_read_input_tokens;
    this.stopReason = mapStopReason(ev.delta.stop_reason);
    if (ev.delta.stop_reason === "refusal") {
      const details = (ev.delta as { stop_details?: { category?: string | null; explanation?: string | null } | null }).stop_details;
      this.refusal = `The model declined to answer${details?.category ? ` (${details.category})` : ""}.${details?.explanation ? ` ${details.explanation}` : ""}`;
    }
  }

  usage() {
    return {
      inputTokens: this.inputTokens + this.cacheRead + this.cacheWrite,
      outputTokens: this.outputTokens,
      cacheReadTokens: this.cacheRead,
      cacheWriteTokens: this.cacheWrite,
      ...this.clock.stats(this.outputTokens),
    };
  }
}

/**
 * Our messages → Anthropic's: images as image blocks; an assistant turn from the tool loop as its raw
 * blocks (thinking signatures must go back unchanged) or as text + tool_use; consecutive tool results
 * as one user message of tool_result blocks.
 */
function toAnthropicMessages(out: Anthropic.MessageParam[], m: ChatMessage): Anthropic.MessageParam[] {
  if (m.role === "tool") {
    const block: Anthropic.ToolResultBlockParam = { type: "tool_result", tool_use_id: m.toolCallId ?? "", content: m.content };
    const last = out.at(-1);
    if (last?.role === "user" && Array.isArray(last.content) && last.content.every((b) => (b as { type: string }).type === "tool_result")) {
      (last.content as Anthropic.ContentBlockParam[]).push(block);
    } else out.push({ role: "user", content: [block] });
    return out;
  }
  if (m.role === "assistant" && Array.isArray(m.raw)) {
    out.push({ role: "assistant", content: m.raw as Anthropic.ContentBlockParam[] });
    return out;
  }
  if (m.role === "assistant" && m.toolCalls?.length) {
    out.push({
      role: "assistant",
      content: [
        ...(m.content ? [{ type: "text" as const, text: m.content }] : []),
        ...m.toolCalls.map((c) => ({ type: "tool_use" as const, id: c.id, name: c.name, input: c.arguments })),
      ],
    });
    return out;
  }
  out.push({
    role: m.role as "user" | "assistant",
    content: m.images?.length
      ? [
          ...m.images.map((i) => ({ type: "image" as const, source: { type: "base64" as const, media_type: i.mime as "image/png", data: i.data } })),
          { type: "text" as const, text: m.content },
        ]
      : m.content,
  });
  return out;
}

function mapStopReason(r: string | null | undefined): StopReason {
  switch (r) {
    case "max_tokens":
    case "model_context_window_exceeded":
      return "max_tokens";
    case "refusal":
      return "refusal";
    case "tool_use":
      return "tool_use";
    default:
      return "end";
  }
}

export function describeError(err: unknown): string {
  if (err instanceof Anthropic.AuthenticationError) return "Invalid Anthropic API key";
  if (err instanceof Anthropic.PermissionDeniedError) return `Permission denied: ${err.message}`;
  if (err instanceof Anthropic.NotFoundError) return `Not found: ${err.message}`;
  if (err instanceof Anthropic.RateLimitError) return "Rate limited by Anthropic; try again shortly";
  if (err instanceof Anthropic.APIConnectionError) return `Cannot reach Anthropic: ${err.message}`;
  if (err instanceof Anthropic.APIError) return `Anthropic API error${err.status ? ` ${err.status}` : ""}: ${err.message}`;
  return err instanceof Error ? err.message : String(err);
}

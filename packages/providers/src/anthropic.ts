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
    const started = performance.now();
    let firstTokenAt: number | undefined;
    const t = await this.traitsFor(req.model);

    const system = req.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const messages: Anthropic.MessageParam[] = req.messages
      .filter((m) => m.role !== "system")
      .reduce<Anthropic.MessageParam[]>(toAnthropicMessages, []);

    const maxTokens = Math.min(req.options?.maxOutputTokens ?? 64_000, t.maxOutput);
    const params: Anthropic.MessageCreateParamsNonStreaming = {
      model: req.model,
      max_tokens: maxTokens,
      messages,
      ...(system ? { system } : {}),
      ...(this.opts.promptCaching !== false ? { cache_control: { type: "ephemeral" as const } } : {}),
    };
    if (t.adaptive) {
      params.thinking = { type: "adaptive", display: "summarized" };
      if (req.effort && req.effort !== "off") params.output_config = { effort: req.effort };
    } else if (t.budgetThinking && req.effort && req.effort !== "off") {
      params.thinking = { type: "enabled", budget_tokens: Math.max(1024, Math.min(16_000, maxTokens - 1024)) };
    }
    if (req.nativeWebSearch) {
      params.tools = [
        WEB_SEARCH_2026.test(req.model)
          ? { type: "web_search_20260209", name: "web_search", max_uses: 5 }
          : { type: "web_search_20250305", name: "web_search", max_uses: 5 },
      ];
    }
    if (req.tools?.length) {
      params.tools = [
        ...(params.tools ?? []),
        ...req.tools.filter((t) => !(req.nativeWebSearch && t.name === "web_search")).map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters as Anthropic.Tool.InputSchema })),
      ];
    }
    if (req.tools?.length && req.toolChoice === "none") params.tool_choice = { type: "none" };
    // client tool calls being streamed: block index → id, name, partial JSON
    const clientTools = new Map<number, { id: string; name: string; json: string }>();

    const useFallbacks = this.opts.refusalFallbacks !== false && FALLBACK_MODELS.test(req.model);

    let inputTokens = 0;
    let cacheRead = 0;
    let cacheWrite = 0;
    let outputTokens = 0;
    let stopReason: StopReason = "end";
    let refusal: string | undefined;

    // web search state: results seen (numbered in order), tool inputs being streamed, citations per text block
    const sources: WebSource[] = [];
    const toolInput = new Map<number, string>();
    const blockCitations = new Map<number, Set<string>>();

    try {
      let turn = messages;
      for (let round = 0; ; round++) {
        const stream = useFallbacks
          ? this.client.beta.messages.stream(
              { ...(params as Anthropic.Beta.MessageCreateParamsNonStreaming), messages: turn, betas: [FALLBACK_BETA], fallbacks: "default" },
              { signal },
            )
          : this.client.messages.stream({ ...params, messages: turn }, { signal });

        const breaks = new TextBreaks();
        for await (const ev of stream as AsyncIterable<Anthropic.RawMessageStreamEvent>) {
          switch (ev.type) {
            case "message_start": {
              const u = ev.message.usage;
              inputTokens = u.input_tokens ?? 0;
              cacheRead = u.cache_read_input_tokens ?? 0;
              cacheWrite = u.cache_creation_input_tokens ?? 0;
              break;
            }
            case "content_block_start": {
              const b = ev.content_block as { type: string; name?: string; content?: unknown; id?: string };
              if (b.type !== "text" && b.type !== "thinking" && b.type !== "redacted_thinking") breaks.interrupt();
              if (b.type === "tool_use" && b.name) clientTools.set(ev.index, { id: b.id ?? "", name: b.name, json: "" });
              else if (b.type === "server_tool_use" && b.name === "web_search") toolInput.set(ev.index, "");
              else if (b.type === "web_search_tool_result" && Array.isArray(b.content)) {
                const found: WebSource[] = [];
                for (const r of b.content as Array<{ type: string; url: string; title: string; page_age?: string | null }>) {
                  if (r.type !== "web_search_result" || sources.some((x) => x.url === r.url)) continue;
                  const src = { title: r.title, url: r.url, snippet: r.page_age ? `(${r.page_age})` : "" };
                  sources.push(src);
                  found.push(src);
                }
                yield { type: "search", status: "done", results: found };
              }
              break;
            }
            case "content_block_delta":
              if (ev.delta.type === "text_delta" && ev.delta.text) {
                firstTokenAt ??= performance.now();
                yield { type: "text_delta", text: breaks.text(ev.delta.text) };
              } else if (ev.delta.type === "thinking_delta" && ev.delta.thinking) {
                firstTokenAt ??= performance.now();
                yield { type: "thinking_delta", text: ev.delta.thinking };
              } else if (ev.delta.type === "input_json_delta" && clientTools.has(ev.index)) {
                clientTools.get(ev.index)!.json += ev.delta.partial_json;
              } else if (ev.delta.type === "input_json_delta" && toolInput.has(ev.index)) {
                toolInput.set(ev.index, toolInput.get(ev.index)! + ev.delta.partial_json);
              } else if (ev.delta.type === "citations_delta" && ev.delta.citation.type === "web_search_result_location") {
                const set = blockCitations.get(ev.index) ?? new Set<string>();
                set.add(ev.delta.citation.url);
                blockCitations.set(ev.index, set);
              }
              break;
            case "content_block_stop": {
              const ct = clientTools.get(ev.index);
              if (ct) {
                let args: Record<string, unknown> = {};
                try {
                  args = (JSON.parse(ct.json || "{}") as Record<string, unknown>) ?? {};
                } catch {
                  /* malformed: the tool reports missing arguments */
                }
                clientTools.delete(ev.index);
                yield { type: "tool_call", call: { id: ct.id, name: ct.name, arguments: args } };
              }
              if (toolInput.has(ev.index)) {
                let query = "";
                try {
                  query = String((JSON.parse(toolInput.get(ev.index) || "{}") as { query?: unknown }).query ?? "");
                } catch {
                  /* partial input */
                }
                toolInput.delete(ev.index);
                yield { type: "search", status: "searching", query };
              }
              // Claude's citations are structured, not inline; add [n] markers matching the sources list
              const cited = blockCitations.get(ev.index);
              if (cited?.size) {
                const marks = [...cited]
                  .map((url) => sources.findIndex((x) => x.url === url) + 1)
                  .filter((n) => n > 0)
                  .sort((a, b) => a - b);
                if (marks.length) yield { type: "text_delta", text: ` ${marks.map((n) => `[${n}]`).join("")}` };
                blockCitations.delete(ev.index);
              }
              break;
            }
            case "message_delta": {
              const u = ev.usage as { output_tokens?: number | null; input_tokens?: number | null; cache_read_input_tokens?: number | null };
              if (u.output_tokens != null) outputTokens += u.output_tokens;
              if (u.input_tokens != null) inputTokens = u.input_tokens;
              if (u.cache_read_input_tokens != null) cacheRead = u.cache_read_input_tokens;
              stopReason = mapStopReason(ev.delta.stop_reason);
              if (ev.delta.stop_reason === "refusal") {
                const details = (ev.delta as { stop_details?: { category?: string | null; explanation?: string | null } | null }).stop_details;
                refusal = `The model declined to answer${details?.category ? ` (${details.category})` : ""}.${details?.explanation ? ` ${details.explanation}` : ""}`;
              }
              break;
            }
            default:
              break;
          }
        }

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

    const ended = performance.now();
    const genSec = firstTokenAt !== undefined ? (ended - firstTokenAt) / 1000 : 0;
    yield {
      type: "usage",
      usage: {
        inputTokens: inputTokens + cacheRead + cacheWrite,
        outputTokens,
        cacheReadTokens: cacheRead,
        cacheWriteTokens: cacheWrite,
        ttftMs: firstTokenAt !== undefined ? Math.round(firstTokenAt - started) : undefined,
        durationMs: Math.round(ended - started),
        outputTokensPerSec: genSec > 0.05 ? Math.round((outputTokens / genSec) * 10) / 10 : undefined,
      },
    };
    yield { type: "done", stopReason, ...(refusal ? { error: refusal } : {}) };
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

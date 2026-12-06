// Mistral API adapter (La Plateforme, api.mistral.ai; official SDK). DESIGN.md §1.4.
// Chat Completions with tools, images and reasoning. The models endpoint reports what each model
// can do (chat, tools, vision, reasoning) and its context length; it lists every alias of a model
// as its own entry, so aliases are folded into one model, named by its "-latest" alias when it has one.
// Reasoning models stream their thinking as "thinking" content chunks; `reasoning_effort` sets how
// much, and a model that rejects it is asked again without.
import { HTTPClient, Mistral } from "@mistralai/mistralai";
import type {
  BaseModelCard,
  ChatCompletionStreamRequest,
  CompletionEvent,
  ContentChunk,
  FTModelCard,
  ReasoningEffort,
} from "@mistralai/mistralai/models/components";
import { MistralError } from "@mistralai/mistralai/models/errors";
import type { ChatEvent, ChatRequest, Effort, ModelInfo, Provider, ProviderStatus, StopReason, Usage } from "@myllama/core";
import { StreamClock } from "./timing.ts";
import { ToolCallParts } from "./toolCallParts.ts";

export interface MistralOptions {
  id?: string;
  apiKey: string;
  /** e.g. https://api.eu.mistral.ai for the EU endpoint; defaults to api.mistral.ai */
  baseUrl?: string;
  fetch?: typeof fetch;
}

const EFFORT_MAP: Record<Effort, ReasoningEffort> = { off: "none", low: "low", medium: "medium", high: "high", max: "high" };

type Card = BaseModelCard | FTModelCard;

/** One model per set of aliases, named by its "-latest" alias when it has one. Chat models only, no deprecated ones. */
export function foldMistralModels(cards: Card[]): Card[] {
  const groups = new Map<string, Card[]>();
  for (const c of cards) {
    if (!c.capabilities.completionChat || ("archived" in c && c.archived)) continue;
    if (c.deprecation && new Date(c.deprecation).getTime() < Date.now()) continue;
    const key = [c.id, ...(c.aliases ?? [])].sort().join("|");
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  return [...groups.values()].map((g) => g.find((c) => c.id.endsWith("-latest")) ?? g.sort((a, b) => a.id.length - b.id.length)[0]!);
}

export class MistralProvider implements Provider {
  readonly id: string;
  private readonly client: Mistral;
  /** models that refused reasoning_effort: ask them without it */
  private readonly noEffort = new Set<string>();

  constructor(opts: MistralOptions) {
    this.id = opts.id ?? "mistral";
    const httpClient = opts.fetch ? new HTTPClient({ fetcher: (input, init) => opts.fetch!(input, init) }) : undefined;
    this.client = new Mistral({ apiKey: opts.apiKey, serverURL: opts.baseUrl, ...(httpClient ? { httpClient } : {}), retryConfig: { strategy: "none" } });
  }

  async status(): Promise<ProviderStatus> {
    try {
      await this.client.models.list();
      return { id: this.id, available: true };
    } catch (err) {
      return { id: this.id, available: false, error: describeError(err) };
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    const list = await this.client.models.list();
    const cards = (list.data ?? []).filter((c): c is Card => "capabilities" in c && "id" in c);
    return foldMistralModels(cards).map((c) => {
      const reasoning = c.capabilities.reasoning;
      return {
        ref: `${this.id}:${c.id}`,
        provider: this.id,
        model: c.id,
        displayName: c.name && c.name !== c.id ? `${c.name} (${c.id})` : c.id,
        contextWindow: c.maxContextLength || undefined,
        capabilities: {
          chat: true,
          vision: c.capabilities.vision,
          tools: c.capabilities.functionCalling,
          thinking: reasoning,
          embedding: false,
          effortLevels: reasoning ? ["low", "medium", "high"] : [],
          nativeWebSearch: false,
        },
        details: { modifiedAt: c.created ? new Date(c.created * 1000).toISOString() : undefined },
      };
    });
  }

  /** The request in Mistral's shape. */
  request(req: ChatRequest, withEffort: boolean): ChatCompletionStreamRequest {
    const messages: ChatCompletionStreamRequest["messages"] = req.messages.map((m) => {
      if (m.role === "system") return { role: "system", content: m.content };
      if (m.role === "tool") return { role: "tool", toolCallId: m.toolCallId ?? "", content: m.content };
      if (m.role === "assistant") {
        return {
          role: "assistant",
          content: m.content || null,
          ...(m.toolCalls?.length
            ? { toolCalls: m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.arguments) } })) }
            : {}),
        };
      }
      return m.images?.length
        ? {
            role: "user",
            content: [{ type: "text", text: m.content }, ...m.images.map((i) => ({ type: "image_url" as const, imageUrl: `data:${i.mime};base64,${i.data}` }))],
          }
        : { role: "user", content: m.content };
    });
    return {
      model: req.model,
      messages,
      stream: true,
      ...(req.tools?.length
        ? {
            tools: req.tools.map((t) => ({ type: "function" as const, function: { name: t.name, description: t.description, parameters: t.parameters } })),
            toolChoice: req.toolChoice === "none" ? "none" : "auto",
          }
        : {}),
      ...(req.options?.maxOutputTokens ? { maxTokens: req.options.maxOutputTokens } : {}),
      ...(req.effort && withEffort ? { reasoningEffort: EFFORT_MAP[req.effort] } : {}),
      ...(req.options?.temperature !== undefined && !req.effort ? { temperature: req.options.temperature } : {}),
    };
  }

  async *chat(req: ChatRequest, signal: AbortSignal): AsyncGenerator<ChatEvent> {
    const clock = new StreamClock();
    let stream: AsyncIterable<CompletionEvent>;
    try {
      stream = await this.open(req, signal);
    } catch (err) {
      if (signal.aborted) return yield { type: "done", stopReason: "aborted" };
      return yield { type: "done", stopReason: "error", error: describeError(err) };
    }
    let usage: Usage | undefined;
    let stopReason: StopReason = "end";
    const calls = new ToolCallParts();
    try {
      for await (const ev of stream) {
        const choice = ev.data.choices[0];
        for (const piece of pieces(choice?.delta.content)) {
          clock.mark();
          yield piece.thinking ? { type: "thinking_delta", text: piece.text } : { type: "text_delta", text: piece.text };
        }
        for (const [n, tc] of (choice?.delta.toolCalls ?? []).entries()) {
          const a = tc.function.arguments;
          calls.add(tc.index ?? n, { id: tc.id, name: tc.function.name, args: typeof a === "string" ? a : a ? JSON.stringify(a) : "" });
        }
        if (choice?.finishReason === "length" || choice?.finishReason === "model_length") stopReason = "max_tokens";
        if (ev.data.usage) usage = usageOf(ev.data.usage);
      }
    } catch (err) {
      if (signal.aborted) return yield { type: "done", stopReason: "aborted" };
      return yield { type: "done", stopReason: "error", error: describeError(err) };
    }
    for (const call of calls.done()) yield { type: "tool_call", call };
    if (calls.size) stopReason = "tool_use";
    if (usage) yield { type: "usage", usage: { ...usage, ...clock.stats(usage.outputTokens) } };
    yield { type: "done", stopReason };
  }

  /** Open the stream; models that don't take reasoning_effort (or this level) are asked again without it. */
  private async open(req: ChatRequest, signal: AbortSignal): Promise<AsyncIterable<CompletionEvent>> {
    const open = (withEffort: boolean) => this.client.chat.stream(this.request(req, withEffort), { fetchOptions: { signal } });
    const withEffort = !!req.effort && !this.noEffort.has(req.model);
    try {
      return await open(withEffort);
    } catch (err) {
      if (!(withEffort && err instanceof MistralError && [400, 422].includes(err.statusCode) && /reasoning/i.test(err.body || err.message))) throw err;
      this.noEffort.add(req.model);
      return await open(false);
    }
  }
}

/** A delta's content as text and thinking pieces (a string, or a list of chunks). */
function pieces(content: unknown): Array<{ text: string; thinking: boolean }> {
  const parts = typeof content === "string" ? [{ type: "text" as const, text: content }] : ((content as ContentChunk[] | null | undefined) ?? []);
  return parts.map((p) => textOf(p as ContentChunk)).filter((p) => p.text);
}

/** Mistral's usage (camelCase from the SDK; some servers send snake_case details). */
function usageOf(raw: { promptTokens?: number; completionTokens?: number }): Usage {
  const u = raw as typeof raw & { promptTokensDetails?: { cachedTokens?: number }; prompt_tokens_details?: { cached_tokens?: number } };
  return {
    inputTokens: u.promptTokens ?? 0,
    outputTokens: u.completionTokens ?? 0,
    cacheReadTokens: u.promptTokensDetails?.cachedTokens ?? u.prompt_tokens_details?.cached_tokens,
  };
}

/** The text of a streamed content chunk; thinking chunks carry theirs in a list. */
function textOf(part: ContentChunk): { text: string; thinking: boolean } {
  if (part.type === "text") return { text: (part as { text: string }).text, thinking: false };
  if (part.type === "thinking") {
    const inner = (part as { thinking: Array<{ type?: string; text?: string }> }).thinking;
    return { text: inner.map((t) => t.text ?? "").join(""), thinking: true };
  }
  return { text: "", thinking: false };
}

function describeError(err: unknown): string {
  if (err instanceof MistralError) {
    if (err.statusCode === 401) return "Invalid Mistral API key";
    if (err.statusCode === 429) return "Rate limited by Mistral; try again shortly";
    if (err.statusCode === 404) return `Not found: ${err.message}`;
    return `Mistral API error ${err.statusCode}: ${detail(err.body) ?? err.message}`;
  }
  if (err instanceof Error && /Connection|Timeout/.test(err.name)) return `Cannot reach Mistral: ${err.message}`;
  return err instanceof Error ? err.message : String(err);
}

/** The message in an error body ({"message": …} or {"detail": [{"msg": …}]}). */
function detail(body: string): string | undefined {
  try {
    const b = JSON.parse(body) as { message?: unknown; detail?: unknown };
    if (typeof b.message === "string") return b.message;
    if (Array.isArray(b.detail))
      return b.detail
        .map((d: { msg?: string }) => d.msg)
        .filter(Boolean)
        .join("; ");
    if (typeof b.detail === "string") return b.detail;
  } catch {
    /* not JSON */
  }
  return body ? body.slice(0, 300) : undefined;
}

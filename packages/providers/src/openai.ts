// OpenAI adapter (official SDK). DESIGN.md §3.4.
// - api "responses" (default for api.openai.com): Responses API, reasoning.effort + reasoning summaries.
// - api "chat": Chat Completions, for OpenAI-compatible servers (LM Studio, vLLM, llama.cpp, OpenRouter…).
// The models endpoint reports no context window or reasoning support, so those come from heuristics
// here and can be overridden per model in models.yaml (contextWindow, effortLevels).
import OpenAI from "openai";
import type { ChatEvent, ChatRequest, Effort, ModelInfo, Provider, ProviderStatus, StopReason, Usage, WebSource } from "@myllama/core";

export interface OpenAIOptions {
  id?: string;
  apiKey: string;
  baseUrl?: string;
  api?: "responses" | "chat";
  fetch?: typeof fetch;
}

/** Ids on api.openai.com that are not chat models. */
const NON_CHAT = /(embedding|tts|whisper|dall-e|gpt-image|image|audio|realtime|transcribe|moderation|search|computer-use|babbage|davinci|sora)/i;
const OFFICIAL_CHAT = /^(gpt-|o\d|chatgpt-)/i;
const REASONING = /^(o\d|gpt-5)/i;
/** Models that can use the Responses API web_search tool. */
const WEB_SEARCH = /^(gpt-4o|gpt-4\.1|gpt-5|o3|o4)/i;

const EFFORT_MAP: Record<Effort, OpenAI.ReasoningEffort> = {
  off: "none",
  low: "low",
  medium: "medium",
  high: "high",
  max: "xhigh",
};

export class OpenAIProvider implements Provider {
  readonly id: string;
  private readonly client: OpenAI;
  private readonly api: "responses" | "chat";
  private readonly official: boolean;
  /** reasoning summaries need org verification on some accounts; stop asking after a rejection */
  private summariesRejected = false;

  constructor(opts: OpenAIOptions) {
    this.id = opts.id ?? "openai";
    this.official = !opts.baseUrl || /(^|\.)api\.openai\.com/.test(new URL(opts.baseUrl).host);
    this.api = opts.api ?? (this.official ? "responses" : "chat");
    this.client = new OpenAI({ apiKey: opts.apiKey || "not-needed", baseURL: opts.baseUrl, fetch: opts.fetch, maxRetries: 2 });
  }

  async status(): Promise<ProviderStatus> {
    try {
      await this.client.models.list();
      return { id: this.id, available: true };
    } catch (err) {
      return { id: this.id, available: false, error: describeError(err, this.official) };
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    const out: ModelInfo[] = [];
    for await (const m of this.client.models.list()) {
      const chat = this.official ? OFFICIAL_CHAT.test(m.id) && !NON_CHAT.test(m.id) : !/embed/i.test(m.id);
      if (!chat) continue;
      const reasoning = this.official && REASONING.test(m.id);
      out.push({
        ref: `${this.id}:${m.id}`,
        provider: this.id,
        model: m.id,
        displayName: m.id,
        capabilities: {
          chat: true,
          vision: this.official && /^(gpt-4o|gpt-4\.1|gpt-5|o\d)/i.test(m.id),
          tools: true,
          thinking: reasoning,
          embedding: false,
          effortLevels: reasoning ? ["low", "medium", "high"] : [],
          // the web_search tool is a Responses API feature of api.openai.com
          nativeWebSearch: this.official && this.api === "responses" && WEB_SEARCH.test(m.id),
        },
        details: { modifiedAt: m.created ? new Date(m.created * 1000).toISOString() : undefined },
      });
    }
    return out;
  }

  chat(req: ChatRequest, signal: AbortSignal): AsyncGenerator<ChatEvent> {
    return this.api === "responses" ? this.chatResponses(req, signal) : this.chatCompletions(req, signal);
  }

  private async *chatResponses(req: ChatRequest, signal: AbortSignal): AsyncGenerator<ChatEvent> {
    const started = performance.now();
    let firstTokenAt: number | undefined;
    const instructions = req.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const input: OpenAI.Responses.ResponseInputItem[] = req.messages
      .filter((m) => m.role !== "system")
      .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));

    const build = (withSummary: boolean): OpenAI.Responses.ResponseCreateParamsStreaming => ({
      model: req.model,
      input,
      stream: true,
      store: false,
      ...(instructions ? { instructions } : {}),
      ...(req.nativeWebSearch ? { tools: [{ type: "web_search" as const }] } : {}),
      ...(req.options?.maxOutputTokens ? { max_output_tokens: req.options.maxOutputTokens } : {}),
      ...(req.effort
        ? { reasoning: { effort: EFFORT_MAP[req.effort], ...(withSummary ? { summary: "auto" as const } : {}) } }
        : req.options?.temperature !== undefined
          ? { temperature: req.options.temperature }
          : {}),
    });

    let stream: AsyncIterable<OpenAI.Responses.ResponseStreamEvent>;
    try {
      try {
        stream = await this.client.responses.create(build(!!req.effort && !this.summariesRejected), { signal });
      } catch (err) {
        // Reasoning summaries can require organization verification; retry once without them.
        if (req.effort && err instanceof OpenAI.APIError && err.status === 400 && /summar/i.test(err.message)) {
          this.summariesRejected = true;
          stream = await this.client.responses.create(build(false), { signal });
        } else throw err;
      }
    } catch (err) {
      if (signal.aborted) return yield { type: "done", stopReason: "aborted" };
      return yield { type: "done", stopReason: "error", error: describeError(err, this.official) };
    }

    let usage: OpenAI.Responses.ResponseUsage | undefined;
    let stopReason: StopReason = "end";
    let error: string | undefined;
    const sources: WebSource[] = [];
    try {
      for await (const ev of stream) {
        switch (ev.type) {
          case "response.web_search_call.searching":
            yield { type: "search", status: "searching" };
            break;
          case "response.output_item.done":
            if (ev.item.type === "web_search_call") {
              const action = (ev.item as { action?: { type?: string; query?: string; queries?: string[] } }).action;
              const query = action?.query ?? action?.queries?.join("; ");
              if (query) yield { type: "search", status: "searching", query };
            }
            break;
          case "response.output_text.annotation.added": {
            const a = ev.annotation as { type?: string; url?: string; title?: string };
            if (a.type === "url_citation" && a.url && !sources.some((x) => x.url === a.url)) {
              const src = { title: a.title || a.url, url: a.url, snippet: "" };
              sources.push(src);
              yield { type: "search", status: "done", results: [src] };
            }
            break;
          }
          case "response.output_text.delta":
            firstTokenAt ??= performance.now();
            yield { type: "text_delta", text: ev.delta };
            break;
          case "response.reasoning_summary_text.delta":
            firstTokenAt ??= performance.now();
            yield { type: "thinking_delta", text: ev.delta };
            break;
          case "response.reasoning_summary_part.done":
            yield { type: "thinking_delta", text: "\n\n" };
            break;
          case "response.completed":
            usage = ev.response.usage ?? undefined;
            break;
          case "response.incomplete":
            usage = ev.response.usage ?? undefined;
            stopReason = ev.response.incomplete_details?.reason === "max_output_tokens" ? "max_tokens" : "end";
            if (ev.response.incomplete_details?.reason === "content_filter") {
              stopReason = "refusal";
              error = "The response was stopped by OpenAI's content filter.";
            }
            break;
          case "response.failed":
            stopReason = "error";
            error = ev.response.error?.message ?? "OpenAI reported a failed response";
            break;
          case "error":
            stopReason = "error";
            error = ev.message;
            break;
          default:
            break;
        }
      }
    } catch (err) {
      if (signal.aborted) return yield { type: "done", stopReason: "aborted" };
      return yield { type: "done", stopReason: "error", error: describeError(err, this.official) };
    }

    if (usage) {
      yield {
        type: "usage",
        usage: timing(
          {
            inputTokens: usage.input_tokens,
            outputTokens: usage.output_tokens,
            reasoningTokens: usage.output_tokens_details?.reasoning_tokens,
            cacheReadTokens: usage.input_tokens_details?.cached_tokens,
          },
          started,
          firstTokenAt,
        ),
      };
    }
    yield { type: "done", stopReason, ...(error ? { error } : {}) };
  }

  private async *chatCompletions(req: ChatRequest, signal: AbortSignal): AsyncGenerator<ChatEvent> {
    const started = performance.now();
    let firstTokenAt: number | undefined;
    let stream: AsyncIterable<OpenAI.Chat.ChatCompletionChunk>;
    try {
      stream = await this.client.chat.completions.create(
        {
          model: req.model,
          messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
          stream: true,
          stream_options: { include_usage: true },
          ...(req.options?.maxOutputTokens ? { max_completion_tokens: req.options.maxOutputTokens } : {}),
          ...(req.effort ? { reasoning_effort: EFFORT_MAP[req.effort] } : {}),
          ...(req.options?.temperature !== undefined && !req.effort ? { temperature: req.options.temperature } : {}),
        },
        { signal },
      );
    } catch (err) {
      if (signal.aborted) return yield { type: "done", stopReason: "aborted" };
      return yield { type: "done", stopReason: "error", error: describeError(err, this.official) };
    }

    let usage: OpenAI.CompletionUsage | undefined;
    let stopReason: StopReason = "end";
    try {
      for await (const chunk of stream) {
        const choice = chunk.choices[0];
        const delta = choice?.delta as (OpenAI.Chat.ChatCompletionChunk.Choice.Delta & { reasoning_content?: string; reasoning?: string }) | undefined;
        const reasoning = delta?.reasoning_content ?? delta?.reasoning;
        if (reasoning) {
          firstTokenAt ??= performance.now();
          yield { type: "thinking_delta", text: reasoning };
        }
        if (delta?.content) {
          firstTokenAt ??= performance.now();
          yield { type: "text_delta", text: delta.content };
        }
        if (choice?.finish_reason === "length") stopReason = "max_tokens";
        else if (choice?.finish_reason === "content_filter") stopReason = "refusal";
        if (chunk.usage) usage = chunk.usage;
      }
    } catch (err) {
      if (signal.aborted) return yield { type: "done", stopReason: "aborted" };
      return yield { type: "done", stopReason: "error", error: describeError(err, this.official) };
    }
    if (usage) {
      yield {
        type: "usage",
        usage: timing(
          {
            inputTokens: usage.prompt_tokens,
            outputTokens: usage.completion_tokens,
            reasoningTokens: usage.completion_tokens_details?.reasoning_tokens,
            cacheReadTokens: usage.prompt_tokens_details?.cached_tokens,
          },
          started,
          firstTokenAt,
        ),
      };
    }
    yield { type: "done", stopReason };
  }
}

function timing(u: Usage, started: number, firstTokenAt: number | undefined): Usage {
  const ended = performance.now();
  const genSec = firstTokenAt !== undefined ? (ended - firstTokenAt) / 1000 : 0;
  return {
    ...u,
    ttftMs: firstTokenAt !== undefined ? Math.round(firstTokenAt - started) : undefined,
    durationMs: Math.round(ended - started),
    outputTokensPerSec: genSec > 0.05 ? Math.round((u.outputTokens / genSec) * 10) / 10 : undefined,
  };
}

function describeError(err: unknown, official: boolean): string {
  const who = official ? "OpenAI" : "the server";
  if (err instanceof OpenAI.AuthenticationError) return official ? "Invalid OpenAI API key" : "The server rejected the API key";
  if (err instanceof OpenAI.RateLimitError) return `Rate limited by ${who}; try again shortly`;
  if (err instanceof OpenAI.NotFoundError) return `Not found: ${err.message}`;
  if (err instanceof OpenAI.APIConnectionError) return `Cannot reach ${who}: ${err.message}`;
  if (err instanceof OpenAI.APIError) return `${official ? "OpenAI" : "Server"} API error${err.status ? ` ${err.status}` : ""}: ${err.message}`;
  return err instanceof Error ? err.message : String(err);
}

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
import type { ChatEvent, ChatRequest, Effort, ModelInfo, Provider, ProviderStatus, StopReason } from "@myllama/core";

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

interface ModelTraits {
  adaptive: boolean;
  budgetThinking: boolean;
  effortLevels: Effort[];
  maxOutput: number;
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
      this.traits.set(m.id, { adaptive, budgetThinking, effortLevels, maxOutput });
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
        },
        details: { modifiedAt: m.created_at },
      });
    }
    return out;
  }

  private async traitsFor(model: string): Promise<ModelTraits> {
    if (!this.traits.has(model)) await this.listModels().catch(() => undefined);
    return this.traits.get(model) ?? { adaptive: true, budgetThinking: false, effortLevels: [], maxOutput: 64_000 };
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
      .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));

    const maxTokens = Math.min(req.options?.maxOutputTokens ?? 64_000, t.maxOutput);
    const params: Anthropic.MessageCreateParamsStreaming = {
      model: req.model,
      max_tokens: maxTokens,
      messages,
      stream: true,
      ...(system ? { system } : {}),
      ...(this.opts.promptCaching !== false ? { cache_control: { type: "ephemeral" as const } } : {}),
    };
    if (t.adaptive) {
      params.thinking = { type: "adaptive", display: "summarized" };
      if (req.effort && req.effort !== "off") params.output_config = { effort: req.effort };
    } else if (t.budgetThinking && req.effort && req.effort !== "off") {
      params.thinking = { type: "enabled", budget_tokens: Math.max(1024, Math.min(16_000, maxTokens - 1024)) };
    }

    const useFallbacks = this.opts.refusalFallbacks !== false && FALLBACK_MODELS.test(req.model);

    let inputTokens = 0;
    let cacheRead = 0;
    let cacheWrite = 0;
    let outputTokens = 0;
    let stopReason: StopReason = "end";
    let refusal: string | undefined;

    try {
      const stream = useFallbacks
        ? await this.client.beta.messages.create(
            { ...(params as Anthropic.Beta.MessageCreateParamsStreaming), betas: [FALLBACK_BETA], fallbacks: "default" },
            { signal },
          )
        : await this.client.messages.create(params, { signal });

      for await (const ev of stream as AsyncIterable<Anthropic.RawMessageStreamEvent>) {
        switch (ev.type) {
          case "message_start": {
            const u = ev.message.usage;
            inputTokens = u.input_tokens ?? 0;
            cacheRead = u.cache_read_input_tokens ?? 0;
            cacheWrite = u.cache_creation_input_tokens ?? 0;
            outputTokens = u.output_tokens ?? 0;
            break;
          }
          case "content_block_delta":
            if (ev.delta.type === "text_delta" && ev.delta.text) {
              firstTokenAt ??= performance.now();
              yield { type: "text_delta", text: ev.delta.text };
            } else if (ev.delta.type === "thinking_delta" && ev.delta.thinking) {
              firstTokenAt ??= performance.now();
              yield { type: "thinking_delta", text: ev.delta.thinking };
            }
            break;
          case "message_delta": {
            const u = ev.usage as { output_tokens?: number | null; input_tokens?: number | null; cache_read_input_tokens?: number | null };
            if (u.output_tokens != null) outputTokens = u.output_tokens;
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

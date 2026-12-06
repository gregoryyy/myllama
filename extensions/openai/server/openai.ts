// OpenAI's chat format and myllama's (M26): requests to /v1/chat/completions become a ChatRequest for
// the chosen provider; its events become an OpenAI response, or SSE chunks when streaming. Pure
// functions, so they can be tested without a model.
import {
  clampEffort,
  type ChatEvent,
  type ChatMessage,
  type Effort,
  type ModelInfo,
  type StopReason,
  type ToolCall,
  type ToolDef,
  type Usage,
} from "@myllama/core";

/** An error in OpenAI's shape, with its HTTP status. */
export class OpenAiError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 429 | 500 | 502,
    message: string,
    readonly type = status === 401 ? "invalid_request_error" : status === 429 ? "insufficient_quota" : status >= 500 ? "api_error" : "invalid_request_error",
    readonly code: string | null = null,
  ) {
    super(message);
  }
  body() {
    return { error: { message: this.message, type: this.type, param: null, code: this.code } };
  }
}

type Part = { type?: string; text?: string; image_url?: { url?: string } | string };
export interface OpenAiMessage {
  role?: string;
  content?: string | Part[] | null;
  name?: string;
  tool_calls?: Array<{ id?: string; type?: string; function?: { name?: string; arguments?: string } }>;
  tool_call_id?: string;
}
export interface OpenAiRequest {
  model?: unknown;
  messages?: unknown;
  stream?: unknown;
  stream_options?: { include_usage?: unknown };
  temperature?: unknown;
  max_tokens?: unknown;
  max_completion_tokens?: unknown;
  reasoning_effort?: unknown;
  tools?: unknown;
  tool_choice?: unknown;
}

/** "project/<id>/<ref>" picks a project; otherwise the client's own project applies. */
export function splitModel(model: string, clientProject: string | null): { projectId: string | null; ref: string } {
  const m = /^project\/([a-z0-9][a-z0-9-]*)\/(.+)$/.exec(model.trim());
  return m ? { projectId: m[1]!, ref: m[2]! } : { projectId: clientProject, ref: model.trim() };
}

const textOf = (content: OpenAiMessage["content"]): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((p) => (p?.type === "text" || typeof p?.text === "string" ? (p.text ?? "") : "")).join("")
      : "";

/** Images given as data URLs (other URLs aren't fetched: the model gets a note instead). */
function imagesOf(content: OpenAiMessage["content"]): { images: NonNullable<ChatMessage["images"]>; skipped: number } {
  const images: NonNullable<ChatMessage["images"]> = [];
  let skipped = 0;
  if (!Array.isArray(content)) return { images, skipped };
  for (const p of content) {
    if (p?.type !== "image_url") continue;
    const url = typeof p.image_url === "string" ? p.image_url : (p.image_url?.url ?? "");
    const m = /^data:(image\/[\w.+-]+);base64,(.+)$/s.exec(url);
    if (m) images.push({ mime: m[1]!, data: m[2]! });
    else skipped++;
  }
  return { images, skipped };
}

function parseArgs(s: string | undefined): Record<string, unknown> {
  try {
    const v = JSON.parse(s || "{}") as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : { value: v };
  } catch {
    return { raw: s ?? "" };
  }
}

/** The request's messages for a provider, the client's system text first-merged after myllama's own. */
export function toMessages(raw: unknown, system: string | null): ChatMessage[] {
  if (!Array.isArray(raw) || !raw.length) throw new OpenAiError(400, "messages must be a non-empty array");
  const sys: string[] = system ? [system] : [];
  const out: ChatMessage[] = [];
  for (const m of raw as OpenAiMessage[]) {
    const role = m?.role;
    if (role === "system" || role === "developer") {
      const t = textOf(m.content).trim();
      if (t) sys.push(t);
    } else if (role === "user") {
      const { images, skipped } = imagesOf(m.content);
      const text = textOf(m.content) + (skipped ? `\n\n[${skipped} image${skipped === 1 ? "" : "s"} given by address, not included]` : "");
      out.push({ role: "user", content: text, ...(images.length ? { images } : {}) });
    } else if (role === "assistant") {
      const calls: ToolCall[] = (m.tool_calls ?? []).map((t, i) => ({
        id: t.id ?? `call_${i}`,
        name: t.function?.name ?? "",
        arguments: parseArgs(t.function?.arguments),
      }));
      out.push({ role: "assistant", content: textOf(m.content), ...(calls.length ? { toolCalls: calls } : {}) });
    } else if (role === "tool") {
      out.push({ role: "tool", content: textOf(m.content), toolCallId: m.tool_call_id ?? "", toolName: m.name });
    } else throw new OpenAiError(400, `unknown message role "${String(role)}"`);
  }
  if (!out.some((m) => m.role === "user")) throw new OpenAiError(400, "messages need at least one user message");
  return sys.length ? [{ role: "system", content: sys.join("\n\n") }, ...out] : out;
}

export function toTools(raw: unknown): ToolDef[] | undefined {
  if (!Array.isArray(raw) || !raw.length) return undefined;
  return raw.flatMap((t: { type?: string; function?: { name?: unknown; description?: unknown; parameters?: unknown } }) =>
    t?.type === "function" && typeof t.function?.name === "string"
      ? [
          {
            name: t.function.name,
            description: typeof t.function.description === "string" ? t.function.description : "",
            parameters: (t.function.parameters as Record<string, unknown>) ?? { type: "object", properties: {} },
          },
        ]
      : [],
  );
}

/** reasoning_effort ("low" | "medium" | "high", or "none") snapped to what the model can do. */
export function toEffort(raw: unknown, model: ModelInfo): Effort | undefined {
  const asked = raw === "none" || raw === "minimal" ? "off" : raw === "low" || raw === "medium" || raw === "high" ? raw : undefined;
  return asked ? clampEffort(model.capabilities.effortLevels ?? [], asked) : undefined;
}

export function finishReason(stop: StopReason | undefined): "stop" | "length" | "tool_calls" | "content_filter" {
  return stop === "max_tokens" ? "length" : stop === "tool_use" ? "tool_calls" : stop === "refusal" ? "content_filter" : "stop";
}

export const usageBody = (u: Usage | undefined) =>
  u ? { prompt_tokens: u.inputTokens, completion_tokens: u.outputTokens, total_tokens: u.inputTokens + u.outputTokens } : undefined;

/** What a run of the provider gave, collected (for a response that isn't streamed). */
export interface Collected {
  text: string;
  reasoning: string;
  calls: ToolCall[];
  usage?: Usage;
  stop?: StopReason;
  error?: string;
}

export function collect(c: Collected, ev: ChatEvent): void {
  if (ev.type === "text_delta") c.text += ev.text;
  else if (ev.type === "thinking_delta") c.reasoning += ev.text;
  else if (ev.type === "tool_call") c.calls.push(ev.call);
  else if (ev.type === "usage") c.usage = ev.usage;
  else if (ev.type === "done") {
    c.stop = ev.stopReason;
    if (ev.stopReason === "error") c.error = ev.error ?? "the model failed";
  }
}

const toolCallsBody = (calls: ToolCall[]) =>
  calls.map((t, index) => ({ index, id: t.id, type: "function" as const, function: { name: t.name, arguments: JSON.stringify(t.arguments) } }));

export function completion(id: string, model: string, created: number, c: Collected) {
  return {
    id,
    object: "chat.completion",
    created,
    model,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: c.text || (c.calls.length ? null : ""),
          ...(c.reasoning ? { reasoning_content: c.reasoning } : {}),
          ...(c.calls.length ? { tool_calls: toolCallsBody(c.calls) } : {}),
        },
        finish_reason: finishReason(c.stop),
      },
    ],
    usage: usageBody(c.usage) ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  };
}

/** The SSE chunk for one event while streaming (null: nothing to send). */
export function chunk(id: string, model: string, created: number, ev: ChatEvent, toolIndex: () => number): object | null {
  const base = { id, object: "chat.completion.chunk", created, model };
  const choice = (delta: object, finish: string | null = null) => ({ ...base, choices: [{ index: 0, delta, finish_reason: finish }] });
  if (ev.type === "text_delta") return choice({ content: ev.text });
  if (ev.type === "thinking_delta") return choice({ reasoning_content: ev.text });
  if (ev.type === "tool_call") {
    const [call] = toolCallsBody([ev.call]);
    return choice({ tool_calls: [{ ...call!, index: toolIndex() }] });
  }
  if (ev.type === "done") return choice({}, finishReason(ev.stopReason));
  return null;
}

/** /v1/models: the chat models, as OpenAI lists them. */
export function modelList(models: ModelInfo[]) {
  return {
    object: "list",
    data: models.filter((m) => m.capabilities.chat).map((m) => ({ id: m.ref, object: "model", created: 0, owned_by: m.provider })),
  };
}

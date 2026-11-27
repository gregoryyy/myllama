// Claude subscription provider: runs Claude through the Claude Agent SDK, which uses the local Claude Code
// login (claude.ai subscription) instead of an API key. DESIGN.md §3.5, chat mode only.
//
// Chat mode: no built-in tools, no MCP servers, no user/project settings or CLAUDE.md, and myllama's own
// system prompt instead of Claude Code's. API-key variables are removed from the environment so it can't
// silently fall back to API billing.
//
// History: every answer gets its own session, forked from the previous answer's session, so a later
// turn resumes exactly the path it continues (edit, retry and branch included) and keeps Claude's
// earlier reasoning and prompt cache. When there is no session to resume (first turn, or the previous
// answer came from another model), the history is sent as a transcript instead.
import { mkdirSync } from "node:fs";
import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import type { AccountInfo, ModelInfo as SdkModelInfo, Options, Query, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ChatEvent, ChatMessage, ChatRequest, Effort, ModelInfo, Provider, ProviderStatus, StopReason } from "@myllama/core";

export type QueryFn = (params: { prompt: string | AsyncIterable<SDKUserMessage>; options?: Options }) => Query;

export interface ClaudeCodeOptions {
  id?: string;
  /** working folder for the sessions (kept apart from real Claude Code projects) */
  cwd: string;
  /** use this `claude` binary instead of the SDK's bundled one */
  executable?: string;
  /** injectable for tests */
  query?: QueryFn;
  /** probe timeout (ms) */
  probeTimeoutMs?: number;
}

const DEFAULT_SYSTEM =
  "You are Claude, an AI assistant made by Anthropic, chatting with the user in myllama, a local chat app. " +
  "Answer helpfully and directly. Format answers in Markdown; use fenced code blocks for code and $…$ / $$…$$ for math.";

/** Variables that would make Claude Code bill an API key instead of the subscription. */
const API_ENV = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"];

const PROBE_TTL_MS = 10 * 60_000;
const OUR_LEVELS: Effort[] = ["low", "medium", "high", "max"];

const ERROR_TEXT: Record<string, string> = {
  authentication_failed: "Claude Code isn't logged in. Run `claude` in a terminal and log in with your Claude account.",
  oauth_org_not_allowed: "This Claude account's organization doesn't allow this use.",
  account_on_hold: "This Claude account is on hold.",
  verification_required: "Claude needs you to verify your account; open Claude Code in a terminal.",
  billing_error: "Claude reported a billing problem with this account.",
  rate_limit: "You've reached your Claude usage limit for now. Try again later or pick another model.",
  overloaded: "Claude is overloaded right now; try again shortly.",
  model_not_found: "That model isn't available on this Claude plan.",
  max_output_tokens: "The answer hit the output limit.",
};

function cleanEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: "myllama/0.1" };
  for (const k of API_ENV) delete env[k];
  return env;
}

/** Earlier turns as a transcript, for when there is no session to resume. */
export function transcriptPrompt(messages: ChatMessage[]): string {
  const turns = messages.filter((m) => m.role !== "system");
  const last = turns.at(-1);
  const earlier = turns.slice(0, -1);
  if (!earlier.length) return last?.content ?? "";
  const body = earlier.map((m) => `<${m.role}>\n${m.content}\n</${m.role}>`).join("\n\n");
  return (
    "Our conversation so far (earlier replies may have come from other AI models):\n\n" +
    `<conversation>\n${body}\n</conversation>\n\n` +
    `Now reply to my latest message:\n\n${last?.content ?? ""}`
  );
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} timed out`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

export class ClaudeCodeProvider implements Provider {
  readonly id: string;
  private readonly opts: ClaudeCodeOptions;
  private readonly query: QueryFn;
  private probeCache: { at: number; models: SdkModelInfo[]; account: AccountInfo } | null = null;
  private probing: Promise<{ models: SdkModelInfo[]; account: AccountInfo }> | null = null;

  constructor(opts: ClaudeCodeOptions) {
    this.id = opts.id ?? "claude-code";
    this.opts = opts;
    this.query = opts.query ?? (sdkQuery as QueryFn);
  }

  private baseOptions(): Options {
    mkdirSync(this.opts.cwd, { recursive: true });
    return {
      cwd: this.opts.cwd,
      tools: [],
      settingSources: [],
      mcpServers: {},
      strictMcpConfig: true,
      env: cleanEnv(),
      canUseTool: async () => ({ behavior: "deny", message: "Tools are disabled in myllama chat mode." }),
      ...(this.opts.executable ? { pathToClaudeCodeExecutable: this.opts.executable } : {}),
    };
  }

  /** Start Claude Code without sending a message to read the account and model list. */
  private async probe(force = false): Promise<{ models: SdkModelInfo[]; account: AccountInfo }> {
    if (!force && this.probeCache && Date.now() - this.probeCache.at < PROBE_TTL_MS) return this.probeCache;
    if (this.probing) return this.probing;
    this.probing = (async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      // streaming-input mode with no messages: lets us call control methods without a prompt
      async function* idle(): AsyncGenerator<SDKUserMessage> {
        await gate;
      }
      const q = this.query({ prompt: idle(), options: this.baseOptions() });
      try {
        const [models, account] = await withTimeout(
          Promise.all([q.supportedModels(), q.accountInfo()]),
          this.opts.probeTimeoutMs ?? 30_000,
          "Starting Claude Code",
        );
        this.probeCache = { at: Date.now(), models, account };
        return this.probeCache;
      } finally {
        release();
        q.close();
      }
    })();
    try {
      return await this.probing;
    } finally {
      this.probing = null;
    }
  }

  async status(): Promise<ProviderStatus> {
    try {
      const { account } = await this.probe();
      if (account.apiKeySource && account.apiKeySource !== "none")
        return { id: this.id, available: false, error: `Claude Code is using an API key (${account.apiKeySource}), not your subscription` };
      if (!account.subscriptionType && !account.email && !account.tokenSource)
        return { id: this.id, available: false, error: "Claude Code isn't logged in — run `claude` and log in" };
      return { id: this.id, available: true, version: account.subscriptionType ? `${account.subscriptionType} plan` : "logged in" };
    } catch (err) {
      return { id: this.id, available: false, error: (err as Error).message };
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    const { models } = await this.probe();
    return models.map((m) => {
      const supported = new Set<string>(m.supportedEffortLevels ?? []);
      const levels = m.supportsEffort === false ? [] : OUR_LEVELS.filter((l) => supported.has(l));
      return {
        ref: `${this.id}:${m.value}`,
        provider: this.id,
        model: m.value,
        displayName: m.displayName || m.value,
        capabilities: {
          chat: true,
          vision: false, // attachments arrive with M8
          tools: false, // chat mode
          thinking: m.supportsAdaptiveThinking !== false,
          embedding: false,
          effortLevels: levels,
        },
        details: { family: m.resolvedModel ?? undefined },
      };
    });
  }

  async *chat(req: ChatRequest, signal: AbortSignal): AsyncGenerator<ChatEvent> {
    const sessionId = typeof req.resume?.sessionId === "string" && req.resume.model === req.model ? req.resume.sessionId : undefined;
    let produced = false;
    for (const attempt of sessionId ? ["resume", "transcript"] : ["transcript"]) {
      const resume = attempt === "resume" ? sessionId : undefined;
      let failedBeforeOutput = false;
      for await (const ev of this.run(req, signal, resume)) {
        if (ev.type === "text_delta" || ev.type === "thinking_delta") produced = true;
        // a session that can't be resumed (e.g. deleted) fails before any output: retry with the transcript
        if (ev.type === "done" && ev.stopReason === "error" && resume && !produced && !signal.aborted) {
          failedBeforeOutput = true;
          break;
        }
        yield ev;
      }
      if (!failedBeforeOutput) return;
    }
  }

  private async *run(req: ChatRequest, signal: AbortSignal, resume: string | undefined): AsyncGenerator<ChatEvent> {
    const started = performance.now();
    let firstTokenAt: number | undefined;
    const system = req.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const lastUser = [...req.messages].reverse().find((m) => m.role === "user");
    const prompt = resume ? (lastUser?.content ?? "") : transcriptPrompt(req.messages);

    const ac = new AbortController();
    const onAbort = () => ac.abort();
    signal.addEventListener("abort", onAbort);
    const stderr: string[] = [];

    const options: Options = {
      ...this.baseOptions(),
      abortController: ac,
      model: req.model,
      systemPrompt: system ? `${DEFAULT_SYSTEM}\n\n${system}` : DEFAULT_SYSTEM,
      includePartialMessages: true,
      persistSession: true,
      maxTurns: 1,
      thinking: { type: "adaptive", display: "summarized" },
      ...(req.effort && req.effort !== "off" ? { effort: req.effort } : {}),
      ...(resume ? { resume, forkSession: true } : {}),
      stderr: (d: string) => {
        stderr.push(d);
        if (stderr.length > 20) stderr.shift();
      },
    };

    let streamedText = false;
    let finalText = "";
    let error: string | undefined;
    let stopReason: StopReason = "end";
    let newSession: string | undefined;
    let usage: { input: number; output: number; cacheRead: number; cacheWrite: number } | undefined;
    let resultAt: number | undefined;

    try {
      const q = this.query({ prompt, options });
      for await (const msg of q as AsyncIterable<SDKMessage>) {
        switch (msg.type) {
          case "stream_event": {
            const ev = msg.event;
            if (ev.type === "content_block_delta") {
              if (ev.delta.type === "text_delta" && ev.delta.text) {
                firstTokenAt ??= performance.now();
                streamedText = true;
                yield { type: "text_delta", text: ev.delta.text };
              } else if (ev.delta.type === "thinking_delta" && ev.delta.thinking) {
                firstTokenAt ??= performance.now();
                yield { type: "thinking_delta", text: ev.delta.thinking };
              }
            }
            break;
          }
          case "assistant":
            if (msg.error) error = ERROR_TEXT[msg.error] ?? `Claude Code error: ${msg.error}`;
            for (const block of msg.message.content) if (block.type === "text") finalText += block.text;
            newSession = msg.session_id;
            break;
          case "result": {
            resultAt = performance.now();
            newSession = msg.session_id;
            const u = msg.usage;
            usage = {
              input: u.input_tokens ?? 0,
              output: u.output_tokens ?? 0,
              cacheRead: u.cache_read_input_tokens ?? 0,
              cacheWrite: u.cache_creation_input_tokens ?? 0,
            };
            if (msg.stop_reason === "max_tokens") stopReason = "max_tokens";
            else if (msg.stop_reason === "refusal") {
              stopReason = "refusal";
              error ??= "Claude declined to answer this.";
            }
            if (msg.is_error) {
              stopReason = "error";
              error ??= msg.subtype === "success" ? msg.result || "Claude Code reported an error" : `Claude Code stopped: ${msg.subtype.replaceAll("_", " ")}`;
            }
            break;
          }
          default:
            break;
        }
      }
    } catch (err) {
      signal.removeEventListener("abort", onAbort);
      if (signal.aborted) return yield { type: "done", stopReason: "aborted" };
      const detail = stderr.join("").trim().split("\n").slice(-3).join(" ");
      return yield { type: "done", stopReason: "error", error: `${(err as Error).message}${detail ? ` — ${detail}` : ""}` };
    }
    signal.removeEventListener("abort", onAbort);

    // without partial messages streamed, fall back to the complete text
    if (!streamedText && finalText && !error) {
      firstTokenAt ??= performance.now();
      yield { type: "text_delta", text: finalText };
    }
    // the CLI keeps running briefly after the answer; time the answer, not the shutdown
    const ended = resultAt ?? performance.now();
    if (usage) {
      const genSec = firstTokenAt !== undefined ? (ended - firstTokenAt) / 1000 : 0;
      yield {
        type: "usage",
        usage: {
          inputTokens: usage.input + usage.cacheRead + usage.cacheWrite,
          outputTokens: usage.output,
          cacheReadTokens: usage.cacheRead,
          cacheWriteTokens: usage.cacheWrite,
          ttftMs: firstTokenAt !== undefined ? Math.round(firstTokenAt - started) : undefined,
          durationMs: Math.round(ended - started),
          outputTokensPerSec: genSec > 0.05 ? Math.round((usage.output / genSec) * 10) / 10 : undefined,
        },
      };
    }
    if (newSession && !error) yield { type: "provider_state", state: { sessionId: newSession, model: req.model } };
    yield { type: "done", stopReason: error && stopReason === "end" ? "error" : stopReason, ...(error ? { error } : {}) };
  }
}

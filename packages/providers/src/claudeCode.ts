// Claude subscription provider: runs Claude through the Claude Agent SDK, which uses the local Claude Code
// login (claude.ai subscription) instead of an API key. DESIGN.md §3.5.
//
// Chat mode: no built-in tools, no MCP servers of the user's, no user/project settings or CLAUDE.md, and
// myllama's own system prompt instead of Claude Code's. myllama's tools (library, skills, MCP servers…)
// are offered as an in-process MCP server and run by the host. API-key variables are removed from the
// environment so it can't silently fall back to API billing.
//
// Agent mode (a working folder chosen per chat): Claude Code's own tools and system prompt, the folder's
// CLAUDE.md and project settings; reads in the folder run, edits and commands are approved in myllama
// (or edits accepted, per chat).
//
// History: every answer gets its own session, forked from the previous answer's session, so a later
// turn resumes exactly the path it continues (edit, retry and branch included) and keeps Claude's
// earlier reasoning and prompt cache. When there is no session to resume (first turn, or the previous
// answer came from another model), the history is sent as a transcript instead.
import { mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import { TextBreaks } from "./textBreaks.ts";
import type { AccountInfo, HookJSONOutput, ModelInfo as SdkModelInfo, Options, Query, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ChatEvent, ChatMessage, ChatRequest, Effort, ModelInfo, Provider, ProviderStatus, StopReason, ToolCallRecord, WebSource } from "@myllama/core";
import { HOST_SERVER, hostMcpServer } from "./hostMcp.ts";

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

/**
 * The only Claude Code tools myllama ever enables: web search and page fetching, when the user turns on
 * web search with "native" search. They read from the web and never touch files or run commands.
 */
const WEB_TOOLS = ["WebSearch", "WebFetch"];
const WEB_PROMPT =
  "You can search the web with WebSearch and read pages with WebFetch. Use them when the question needs current or " +
  "specific information. Cite the pages you used as numbered markers like [1], in the order you first used them.";
/** Turns allowed when tools are on (each tool call is a turn). */
const WEB_MAX_TURNS = 16;
const AGENT_MAX_TURNS = 200;
/**
 * Agent mode's tools: reading, editing and running commands. Claude Code's full set (subagents,
 * notebooks, to-do lists, plan mode…) costs ~35k tokens per call in tool definitions; these ~9k.
 */
export const AGENT_TOOLS = ["Read", "Edit", "Write", "Bash", "Glob", "Grep"];
const AGENT_PROMPT =
  "You are working in the user's folder from myllama, a local chat app. The user sees your tool calls and approves edits " +
  "and commands. Format replies in Markdown.";

/** The text of a tool result block. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .map((c: { type?: string; text?: string }) => (c.type === "text" ? (c.text ?? "") : c.type === "image" ? "[image]" : ""))
      .filter(Boolean)
      .join("\n");
  return "";
}

/** One line for the UI about one of Claude Code's own tool calls. */
export function agentToolSummary(name: string, input: Record<string, unknown>): string {
  const s = (k: string) => (typeof input[k] === "string" ? (input[k] as string) : "");
  const file = (s("file_path") || s("notebook_path") || s("path")).split("/").slice(-2).join("/");
  switch (name) {
    case "Read":
      return `Read ${file}`;
    case "Write":
      return `Write ${file}`;
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return `Edit ${file}`;
    case "Bash":
      return `Run: ${s("description") || s("command").slice(0, 80)}`;
    case "Glob":
      return `List files matching ${s("pattern")}`;
    case "Grep":
      return `Search for “${s("pattern")}”`;
    case "WebSearch":
      return `Search the web for “${s("query")}”`;
    case "WebFetch":
      return `Read ${s("url")}`;
    case "TodoWrite":
      return "Update its to-do list";
    case "Task":
    case "Agent":
      return `Start a subagent: ${s("description")}`;
    default:
      return name;
  }
}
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

  private baseOptions(webTools = false): Options {
    mkdirSync(this.opts.cwd, { recursive: true });
    return {
      cwd: this.opts.cwd,
      tools: webTools ? WEB_TOOLS : [],
      settingSources: [],
      mcpServers: {},
      strictMcpConfig: true,
      env: cleanEnv(),
      // belt and braces: even if another tool slipped through, only the web tools are ever allowed
      canUseTool: async (name, input) =>
        webTools && WEB_TOOLS.includes(name)
          ? { behavior: "allow", updatedInput: input }
          : { behavior: "deny", message: "Only web search is enabled in myllama chat mode." },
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
        // Claude's standard window; "[1m]" variants run with 1M (overridable in models.yaml)
        contextWindow: /\[1m\]/i.test(m.value) ? 1_000_000 : 200_000,
        capabilities: {
          chat: true,
          vision: true,
          tools: true, // myllama's tools, as an in-process MCP server
          nativeWebSearch: true, // WebSearch/WebFetch on the subscription
          thinking: m.supportsAdaptiveThinking !== false,
          embedding: false,
          effortLevels: levels,
        },
        details: { family: m.resolvedModel ?? undefined },
      };
    });
  }

  async *chat(req: ChatRequest, signal: AbortSignal): AsyncGenerator<ChatEvent> {
    // sessions live per folder: resume only in the same mode and folder
    const sameFolder = (req.resume?.cwd ?? null) === (req.agent?.cwd ?? null);
    const sessionId = typeof req.resume?.sessionId === "string" && req.resume.model === req.model && sameFolder ? req.resume.sessionId : undefined;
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
    const text = resume ? (lastUser?.content ?? "") : transcriptPrompt(req.messages);
    // images of the latest message go along as image blocks (streaming-input mode)
    const images = lastUser?.images ?? [];
    const prompt: string | AsyncIterable<SDKUserMessage> = images.length
      ? (async function* () {
          yield {
            type: "user",
            parent_tool_use_id: null,
            message: {
              role: "user",
              content: [
                ...images.map((i) => ({ type: "image" as const, source: { type: "base64" as const, media_type: i.mime as "image/png", data: i.data } })),
                { type: "text" as const, text },
              ],
            },
          } as SDKUserMessage;
        })()
      : text;

    const ac = new AbortController();
    const onAbort = () => ac.abort();
    signal.addEventListener("abort", onAbort);
    const stderr: string[] = [];

    const web = !!req.nativeWebSearch;
    const agent = req.agent;
    const host = req.hostTools?.defs.length ? req.hostTools : undefined;
    const hostPrefix = `mcp__${HOST_SERVER}__`;
    const base = this.baseOptions(web);
    const options: Options = {
      ...base,
      ...(host ? { mcpServers: { [HOST_SERVER]: { type: "sdk", name: HOST_SERVER, instance: hostMcpServer(host, randomUUID) } } } : {}),
      ...(agent
        ? {
            cwd: agent.cwd,
            tools: web ? [...AGENT_TOOLS, ...WEB_TOOLS] : AGENT_TOOLS,
            settingSources: ["project"],
            permissionMode: agent.approvals === "edits" ? "acceptEdits" : "default",
            systemPrompt: { type: "preset", preset: "claude_code", append: [AGENT_PROMPT, system || null].filter(Boolean).join("\n\n") },
          }
        : { systemPrompt: [DEFAULT_SYSTEM, web ? WEB_PROMPT : null, system || null].filter(Boolean).join("\n\n") }),
      // host tools approve themselves (chat.ts); the agent's own tools ask the user; chat mode allows web only
      canUseTool: async (name, input, o) => {
        if (name.startsWith(hostPrefix)) return { behavior: "allow", updatedInput: input };
        if (agent) {
          const ok = await agent.approve({ id: o.toolUseID, name, arguments: input }, { title: o.title, description: o.description });
          return ok ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: "The user declined this. Ask them how to proceed if you need it." };
        }
        return base.canUseTool!(name, input, o);
      },
      // steering: messages sent while Claude works reach it after a tool call, or when it would stop;
      // guardrails (myllama's): every one of the agent's own tool calls is checked before it runs
      ...(req.steer || agent?.guard
        ? {
            hooks: {
              ...(req.steer
                ? {
                    PostToolUse: [{ hooks: [async () => steerHook(req.steer!, "PostToolUse")] }],
                    Stop: [{ hooks: [async () => steerHook(req.steer!, "Stop")] }],
                  }
                : {}),
              ...(agent?.guard
                ? {
                    PreToolUse: [
                      {
                        hooks: [
                          async (input: unknown): Promise<HookJSONOutput> => {
                            const i = input as { tool_name?: string; tool_input?: Record<string, unknown>; tool_use_id?: string };
                            if (!i.tool_name || i.tool_name.startsWith(hostPrefix)) return {};
                            const why = await agent.guard!({ id: i.tool_use_id ?? "", name: i.tool_name, arguments: i.tool_input ?? {} });
                            return why ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } } : {};
                          },
                        ],
                      },
                    ],
                  }
                : {}),
            },
          }
        : {}),
      abortController: ac,
      model: req.model,
      includePartialMessages: true,
      persistSession: true,
      // a steering message can make a chat answer go on after it would have stopped
      maxTurns: agent ? AGENT_MAX_TURNS : web || host || req.steer ? WEB_MAX_TURNS : 1,
      thinking: { type: "adaptive", display: "summarized" },
      ...(req.effort && req.effort !== "off" ? { effort: req.effort } : {}),
      ...(resume ? { resume, forkSession: true } : {}),
      stderr: (d: string) => {
        stderr.push(d);
        if (stderr.length > 20) stderr.shift();
      },
    };

    let streamedText = false;
    const breaks = new TextBreaks();
    let finalText = "";
    let error: string | undefined;
    let stopReason: StopReason = "end";
    let newSession: string | undefined;
    let usage: { input: number; output: number; cacheRead: number; cacheWrite: number } | undefined;
    let resultAt: number | undefined;
    // the first model call's input (usage.input sums every call of a multi-turn run)
    let firstContext: number | undefined;
    let turns = 1;
    // tool inputs being streamed (by block index), the agent's own calls (by id), sources found so far
    const toolInput = new Map<number, { id: string; name: string; json: string }>();
    const agentCalls = new Map<string, ToolCallRecord>();
    const sources: WebSource[] = [];
    const addSources = (list: WebSource[]): WebSource[] => {
      const added = list.filter((r) => r.url && !sources.some((x) => x.url === r.url));
      sources.push(...added);
      return added;
    };

    try {
      const q = this.query({ prompt, options });
      for await (const msg of q as AsyncIterable<SDKMessage>) {
        switch (msg.type) {
          case "stream_event": {
            const ev = msg.event;
            if (ev.type === "message_start" && firstContext === undefined) {
              const u = ev.message.usage as { input_tokens?: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null };
              firstContext = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) || undefined;
            }
            if (ev.type === "content_block_start" && ev.content_block.type !== "text" && ev.content_block.type !== "thinking") breaks.interrupt();
            if (ev.type === "content_block_start" && ev.content_block.type === "tool_use" && !ev.content_block.name.startsWith(hostPrefix)) {
              toolInput.set(ev.index, { id: ev.content_block.id, name: ev.content_block.name, json: "" });
            } else if (ev.type === "content_block_delta" && ev.delta.type === "input_json_delta" && toolInput.has(ev.index)) {
              toolInput.get(ev.index)!.json += ev.delta.partial_json;
            } else if (ev.type === "content_block_stop" && toolInput.has(ev.index)) {
              const t = toolInput.get(ev.index)!;
              toolInput.delete(ev.index);
              let input: { query?: string; url?: string } & Record<string, unknown> = {};
              try {
                input = JSON.parse(t.json || "{}");
              } catch {
                /* partial */
              }
              if (!WEB_TOOLS.includes(t.name)) {
                // one of Claude Code's own tools (agent mode)
                const rec: ToolCallRecord = { id: t.id, name: t.name, arguments: input, status: "running", summary: agentToolSummary(t.name, input) };
                agentCalls.set(t.id, rec);
                yield { type: "agent_tool", call: { ...rec } };
              } else if (t.name === "WebSearch") yield { type: "search", status: "searching", query: input.query ?? "" };
              else if (input.url) {
                const added = addSources([{ title: input.url, url: input.url, snippet: "fetched" }]);
                if (added.length) yield { type: "search", status: "done", results: added };
              }
            } else if (ev.type === "content_block_delta") {
              if (ev.delta.type === "text_delta" && ev.delta.text) {
                firstTokenAt ??= performance.now();
                streamedText = true;
                yield { type: "text_delta", text: breaks.text(ev.delta.text) };
              } else if (ev.delta.type === "thinking_delta" && ev.delta.thinking) {
                firstTokenAt ??= performance.now();
                yield { type: "thinking_delta", text: ev.delta.thinking };
              }
            }
            break;
          }
          case "user": {
            // results of the agent's own tool calls
            const content = (msg as { message?: { content?: unknown } }).message?.content;
            if (Array.isArray(content))
              for (const b of content as Array<{ type?: string; tool_use_id?: string; content?: unknown; is_error?: boolean }>) {
                const rec = b.type === "tool_result" && b.tool_use_id ? agentCalls.get(b.tool_use_id) : undefined;
                if (!rec) continue;
                const text = resultText(b.content);
                rec.status = b.is_error ? (/declined|denied|rejected/i.test(text) ? "denied" : "error") : "done";
                rec.result = text.length > 4000 ? `${text.slice(0, 4000)}…` : text;
                if (b.is_error) rec.error = text.slice(0, 300);
                yield { type: "agent_tool", call: { ...rec } };
              }
            // structured WebSearch result: { query, results: [{ content: [{ title, url, snippet? }] } | string] }
            const r = (msg as { tool_use_result?: unknown }).tool_use_result as
              | { results?: Array<string | { content?: Array<{ title?: string; url?: string; snippet?: string }> }> }
              | undefined;
            if (r && Array.isArray(r.results)) {
              const found: WebSource[] = [];
              for (const entry of r.results)
                if (typeof entry === "object" && entry && Array.isArray(entry.content))
                  for (const c of entry.content) if (c.url) found.push({ title: c.title || c.url, url: c.url, snippet: c.snippet ?? "" });
              const added = addSources(found);
              if (added.length) yield { type: "search", status: "done", results: added };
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
            turns = (msg as { num_turns?: number }).num_turns ?? 1;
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
          contextTokens: firstContext ?? (turns > 1 ? null : undefined),
          ttftMs: firstTokenAt !== undefined ? Math.round(firstTokenAt - started) : undefined,
          durationMs: Math.round(ended - started),
          outputTokensPerSec: genSec > 0.05 ? Math.round((usage.output / genSec) * 10) / 10 : undefined,
        },
      };
    }
    if (newSession && !error) yield { type: "provider_state", state: { sessionId: newSession, model: req.model, ...(agent ? { cwd: agent.cwd } : {}) } };
    yield { type: "done", stopReason: error && stopReason === "end" ? "error" : stopReason, ...(error ? { error } : {}) };
  }
}

/** A hook's answer that hands waiting steering messages to Claude (nothing when there are none). */
function steerHook(steer: { take(): string[] }, event: "PostToolUse" | "Stop"): HookJSONOutput {
  const notes = steer.take();
  return notes.length ? { hookSpecificOutput: { hookEventName: event, additionalContext: notes.join("\n\n") } } : {};
}

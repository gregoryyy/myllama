// Codex subscription provider (DESIGN.md §1.5): runs OpenAI's Codex through @openai/codex-sdk, which
// drives the local `codex` binary with its ChatGPT login. API-key variables are removed so it can't
// fall back to API billing.
//
// Chat mode: a read-only sandbox in an empty folder, myllama's system prompt as developer instructions.
// Agent mode: the chat's folder with the workspace-write sandbox (edits only inside the folder, no
// network). `codex exec` has no per-call approval hook, so the sandbox is the boundary and myllama shows
// its commands and file changes as they happen.
//
// History: a Codex thread per path. A turn resumes the previous answer's thread when that answer is
// still the thread's latest turn; otherwise (retry, edit, branch, another model) the history goes as a
// transcript into a new thread.
import { execFile } from "node:child_process";
import { StreamClock } from "@myllama/providers/timing";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Codex, type CodexOptions as SdkOptions, type ModelReasoningEffort, type ThreadEvent, type ThreadItem, type ThreadOptions } from "@openai/codex-sdk";
import type { ChatEvent, ChatRequest, Effort, ModelInfo, Provider, ProviderStatus, ToolCallRecord } from "@myllama/core";
import { randomUUID } from "node:crypto";
import { transcriptPrompt } from "@myllama/providers/transcript";
import { HOST_SERVER, serveHostTools } from "@myllama/providers/hostMcp";

export interface CodexProviderOptions {
  id?: string;
  /** empty folder for chat-mode threads */
  cwd: string;
  /** the `codex` binary (default: the one on PATH, else the SDK's bundled one) */
  executable?: string;
  /** injectable for tests */
  codex?: (opts: SdkOptions) => Pick<Codex, "startThread" | "resumeThread">;
  /** injectable for tests: run the codex binary with args */
  exec?: (args: string[]) => Promise<string>;
}

const DEFAULT_SYSTEM =
  "You are chatting with the user in myllama, a local chat app. Answer helpfully and directly. Format answers in Markdown; " +
  "use fenced code blocks for code and $…$ / $$…$$ for math.";
const CHAT_MODE = "This is a chat, not a coding task: don't run commands or look at files unless the user asks you to.";
const AGENT_PROMPT =
  "You are working in the user's folder from myllama, a local chat app. The user sees your commands and file changes. " + "Format replies in Markdown.";

/** Variables that would make Codex bill an API key instead of the ChatGPT plan. */
const API_ENV = ["OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL"];
const MODELS_TTL_MS = 10 * 60_000;
const OUR_LEVELS: Effort[] = ["low", "medium", "high", "max"];

interface CatalogModel {
  slug: string;
  display_name?: string;
  visibility?: string;
  supported_reasoning_levels?: Array<{ effort: string }>;
  context_window?: number;
  input_modalities?: string[];
  supports_search_tool?: boolean;
}

function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !API_ENV.includes(k)) env[k] = v;
  return env;
}

/** myllama's effort → Codex's reasoning effort, within what the model supports. */
export function codexEffort(effort: Effort | undefined, supported: string[]): ModelReasoningEffort | undefined {
  if (!effort) return undefined;
  const want = effort === "off" ? ["minimal", "low"] : effort === "max" ? ["max", "xhigh", "high"] : [effort];
  const hit = want.find((w) => !supported.length || supported.includes(w));
  return hit as ModelReasoningEffort | undefined;
}

/** The command inside Codex's `/bin/zsh -lc '…'` wrapper. */
export function shellCommand(cmd: string): string {
  const m = /^\/bin\/(?:ba|z)?sh -lc (["'])([\s\S]*)\1$/.exec(cmd.trim());
  return m ? m[2]!.replace(/\\(["\\])/g, "$1") : cmd;
}

/** One line about one of Codex's own actions. */
function itemRecord(item: ThreadItem, done: boolean): ToolCallRecord | null {
  switch (item.type) {
    case "command_execution":
      return {
        id: item.id,
        name: "Bash",
        arguments: { command: shellCommand(item.command) },
        status: item.status === "in_progress" && !done ? "running" : item.status === "failed" || (item.exit_code ?? 0) !== 0 ? "error" : "done",
        summary: `Run: ${shellCommand(item.command).slice(0, 100)}`,
        result: item.aggregated_output ? item.aggregated_output.slice(-4000) : undefined,
        error: item.status === "failed" || (item.exit_code ?? 0) !== 0 ? `exit code ${item.exit_code ?? "?"}` : undefined,
      };
    case "file_change": {
      const names = item.changes.map((c) => `${c.kind === "add" ? "+" : c.kind === "delete" ? "−" : ""}${c.path.split("/").slice(-2).join("/")}`);
      return {
        id: item.id,
        name: "Patch",
        arguments: { changes: item.changes },
        status: item.status === "failed" ? "error" : "done",
        summary: `Edit ${names.join(", ")}`,
        result: item.changes.map((c) => `${c.kind}: ${c.path}`).join("\n"),
      };
    }
    case "mcp_tool_call":
      return {
        id: item.id,
        name: `${item.server} · ${item.tool}`,
        arguments: (item.arguments ?? {}) as Record<string, unknown>,
        status: item.status === "in_progress" && !done ? "running" : item.status === "failed" ? "error" : "done",
        summary: `${item.server} · ${item.tool}`,
        result: item.result ? JSON.stringify(item.result.content).slice(0, 4000) : item.error?.message,
        error: item.error?.message,
      };
    default:
      return null;
  }
}

export class CodexProvider implements Provider {
  readonly id: string;
  private readonly opts: CodexProviderOptions;
  private models: { at: number; list: CatalogModel[] } | null = null;
  private bin: Promise<string | null> | null = null;

  constructor(opts: CodexProviderOptions) {
    this.id = opts.id ?? "codex";
    this.opts = opts;
  }

  /** The codex binary: configured, on PATH, or null (the SDK's bundled one). */
  private binary(): Promise<string | null> {
    this.bin ??= this.opts.executable
      ? Promise.resolve(this.opts.executable)
      : new Promise((resolve) => execFile("/usr/bin/env", ["which", "codex"], { env: process.env }, (err, out) => resolve(err ? null : out.trim() || null)));
    return this.bin;
  }

  private async run(args: string[]): Promise<string> {
    if (this.opts.exec) return this.opts.exec(args);
    const bin = await this.binary();
    if (!bin) throw new Error("Codex isn't installed — run `npm install -g @openai/codex`, then `codex login`");
    return new Promise((resolve, reject) =>
      execFile(bin, args, { env: cleanEnv(), timeout: 30_000, maxBuffer: 20 * 1024 * 1024 }, (err, out, errOut) =>
        err ? reject(new Error((errOut || err.message).trim().split("\n").at(-1) ?? err.message)) : resolve(`${out}${errOut}`),
      ),
    );
  }

  private async catalog(force = false): Promise<CatalogModel[]> {
    if (!force && this.models && Date.now() - this.models.at < MODELS_TTL_MS) return this.models.list;
    const out = await this.run(["debug", "models"]);
    const json = JSON.parse(out.slice(out.indexOf("{"))) as { models: CatalogModel[] };
    const list = json.models.filter((m) => m.visibility !== "hide");
    this.models = { at: Date.now(), list };
    return list;
  }

  async status(): Promise<ProviderStatus> {
    try {
      const out = await this.run(["login", "status"]);
      if (!/logged in/i.test(out) || /not logged in/i.test(out)) return { id: this.id, available: false, error: "Codex isn't logged in — run `codex login`" };
      if (/api key/i.test(out))
        return { id: this.id, available: false, error: "Codex is logged in with an API key, not your ChatGPT plan — run `codex login`" };
      const version = (await this.run(["--version"]).catch(() => "")).trim().replace(/^codex-cli\s*/, "");
      return { id: this.id, available: true, version: version ? `ChatGPT login · ${version}` : "ChatGPT login" };
    } catch (err) {
      return { id: this.id, available: false, error: (err as Error).message };
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    const list = await this.catalog();
    return list.map((m) => {
      const supported = new Set((m.supported_reasoning_levels ?? []).map((l) => l.effort));
      return {
        ref: `${this.id}:${m.slug}`,
        provider: this.id,
        model: m.slug,
        displayName: m.display_name || m.slug,
        contextWindow: m.context_window ?? 272_000,
        capabilities: {
          chat: true,
          vision: (m.input_modalities ?? []).includes("image"),
          tools: true, // myllama's tools, over a loopback MCP endpoint per answer
          nativeWebSearch: m.supports_search_tool !== false,
          thinking: true,
          embedding: false,
          effortLevels: OUR_LEVELS.filter((l) => supported.has(l) || (l === "max" && supported.has("xhigh"))),
        },
      };
    });
  }

  async *chat(req: ChatRequest, signal: AbortSignal): AsyncGenerator<ChatEvent> {
    const agent = req.agent;
    const sameFolder = (req.resume?.cwd ?? null) === (agent?.cwd ?? null);
    const resumeId = typeof req.resume?.threadId === "string" && req.resume.model === req.model && sameFolder ? req.resume.threadId : undefined;
    const system = req.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const lastUser = [...req.messages].reverse().find((m) => m.role === "user");

    let supported: string[] = [];
    try {
      supported = ((await this.catalog()).find((m) => m.slug === req.model)?.supported_reasoning_levels ?? []).map((l) => l.effort);
    } catch {
      /* effort as asked */
    }
    const bin = await this.binary();
    // myllama's tools (library, skills, MCP servers…): Codex only takes MCP servers by URL, so they're
    // served for this answer on a private loopback endpoint; the host runs and approves each call
    const host = req.hostTools?.defs.length ? await serveHostTools(req.hostTools, randomUUID) : null;
    const sdkOpts: SdkOptions = {
      ...(bin ? { codexPathOverride: bin } : {}),
      env: cleanEnv(),
      config: {
        developer_instructions: [agent ? AGENT_PROMPT : `${DEFAULT_SYSTEM} ${CHAT_MODE}`, system || null].filter(Boolean).join("\n\n"),
        // Codex asks for MCP tools by default (refused with approvalPolicy "never"); myllama approves each
        // call itself, by the tool's own policy
        ...(host ? { mcp_servers: { [HOST_SERVER]: { url: host.url, tool_timeout_sec: 900, default_tools_approval_mode: "approve" } } } : {}),
      },
    };
    const codex = this.opts.codex ? this.opts.codex(sdkOpts) : new Codex(sdkOpts);
    mkdirSync(this.opts.cwd, { recursive: true });
    const threadOpts: ThreadOptions = {
      model: req.model,
      sandboxMode: agent ? "workspace-write" : "read-only",
      workingDirectory: agent?.cwd ?? this.opts.cwd,
      skipGitRepoCheck: true,
      approvalPolicy: "never",
      networkAccessEnabled: false,
      webSearchMode: req.nativeWebSearch ? "live" : "disabled",
      ...(codexEffort(req.effort, supported) ? { modelReasoningEffort: codexEffort(req.effort, supported) } : {}),
    };

    // images go as files
    const images = lastUser?.images ?? [];
    let imageDir: string | null = null;
    const imageInputs = images.map((img, i) => {
      imageDir ??= mkdtempSync(join(tmpdir(), "myllama-codex-"));
      const path = join(imageDir, `${i}.${img.mime.split("/")[1] ?? "png"}`);
      writeFileSync(path, Buffer.from(img.data, "base64"));
      return { type: "local_image" as const, path };
    });

    const turn = new CodexTurn(new StreamClock());
    const turnsBefore = typeof req.resume?.turns === "number" && resumeId ? req.resume.turns : 0;

    /** One try on a thread (resumed or new); false when a resumed thread failed before any output. */
    const attempt = async function* (resume: string | undefined): AsyncGenerator<ChatEvent, boolean> {
      const text = resume ? (lastUser?.content ?? "") : transcriptPrompt(req.messages);
      const thread = resume ? codex.resumeThread(resume, threadOpts) : codex.startThread(threadOpts);
      const input = imageInputs.length ? [{ type: "text" as const, text }, ...imageInputs] : text;
      turn.begin(resume);
      try {
        const { events } = await thread.runStreamed(input, { signal });
        for await (const ev of events as AsyncIterable<ThreadEvent>) yield* turn.handle(ev);
      } catch (err) {
        if (signal.aborted) return true;
        turn.error = (err as Error).message;
      }
      // a thread that can't be resumed fails before any output: retry with the transcript
      return !(resume && turn.error && !turn.produced);
    };

    let ok = false;
    for (const resume of resumeId ? [resumeId, undefined] : [undefined]) {
      const gen = attempt(resume);
      let r = await gen.next();
      while (!r.done) {
        yield r.value;
        r = await gen.next();
      }
      ok = r.value;
      if (ok) break;
    }
    if (imageDir) rmSync(imageDir, { recursive: true, force: true });
    await host?.close();
    if (signal.aborted) return yield { type: "done", stopReason: "aborted" };
    yield* turn.finish(req, ok && turn.threadId === resumeId ? turnsBefore : 0);
  }
}

/**
 * A Codex answer's thread events: messages and reasoning (sent as they grow), web searches, the agent's
 * own commands and edits as rows, the thread id, errors and usage.
 */
class CodexTurn {
  threadId: string | undefined;
  error: string | undefined;
  produced = false;
  private usage: { input: number; cached: number; output: number; reasoning: number } | undefined;
  /** item id → characters already sent; "msg:<id>" marks agent messages seen */
  private readonly emitted = new Map<string, number>();
  /** Codex ran commands, tools or searches: several model calls, so usage is a sum */
  private multi = false;

  constructor(private readonly clock: StreamClock) {}

  begin(resume: string | undefined): void {
    this.error = undefined;
    this.threadId = resume;
    this.produced = false;
  }

  *handle(ev: ThreadEvent): Generator<ChatEvent> {
    switch (ev.type) {
      case "thread.started":
        this.threadId = ev.thread_id;
        return;
      case "turn.completed":
        this.usage = {
          input: ev.usage.input_tokens,
          cached: ev.usage.cached_input_tokens,
          output: ev.usage.output_tokens,
          reasoning: ev.usage.reasoning_output_tokens,
        };
        return;
      case "turn.failed":
        this.error = ev.error.message;
        return;
      case "error":
        this.error = ev.message;
        return;
      case "item.started":
      case "item.updated":
      case "item.completed":
        return yield* this.item(ev.item, ev.type);
      default:
        return;
    }
  }

  private *item(item: Extract<ThreadEvent, { type: "item.started" }>["item"], phase: "item.started" | "item.updated" | "item.completed"): Generator<ChatEvent> {
    if (item.type === "agent_message" || item.type === "reasoning") return yield* this.text(item.id, item.type, item.text);
    if (item.type === "error") return; // non-fatal notices
    if (item.type === "web_search") {
      this.multi = true;
      if (phase === "item.started") yield { type: "search", status: "searching", query: item.query };
      return;
    }
    // myllama's own tool: the host shows and records the call
    if (item.type === "mcp_tool_call" && item.server === HOST_SERVER) {
      this.multi = true;
      return;
    }
    const rec = itemRecord(item, phase === "item.completed");
    if (!rec) return;
    this.multi = true;
    this.produced = true;
    yield { type: "agent_tool", call: rec };
  }

  /** The part of a message or reasoning item not sent yet; consecutive messages are separated. */
  private *text(id: string, kind: "agent_message" | "reasoning", full: string): Generator<ChatEvent> {
    const seen = this.emitted.get(id) ?? 0;
    const add = full.slice(seen);
    if (!add) return;
    const sep = kind === "agent_message" && seen === 0 && [...this.emitted.keys()].some((k) => k !== id && k.startsWith("msg:")) ? "\n\n" : "";
    this.emitted.set(id, full.length);
    if (kind === "agent_message") this.emitted.set(`msg:${id}`, 1);
    this.clock.mark();
    this.produced = true;
    yield kind === "agent_message" ? { type: "text_delta", text: sep + add } : { type: "thinking_delta", text: add };
  }

  *finish(req: ChatRequest, turnsBefore: number): Generator<ChatEvent> {
    const u = this.usage;
    if (u)
      yield {
        type: "usage",
        usage: {
          inputTokens: u.input,
          outputTokens: u.output,
          reasoningTokens: u.reasoning || undefined,
          cacheReadTokens: u.cached || undefined,
          contextTokens: this.multi ? null : u.input,
          ...this.clock.stats(u.output),
        },
      };
    if (this.threadId && !this.error)
      yield {
        type: "provider_state",
        state: { threadId: this.threadId, model: req.model, turns: turnsBefore + 1, ...(req.agent ? { cwd: req.agent.cwd } : {}) },
      };
    yield { type: "done", stopReason: this.error ? "error" : "end", ...(this.error ? { error: friendly(this.error) } : {}) };
  }
}

function friendly(msg: string): string {
  if (/not logged in|unauthorized|401/i.test(msg)) return "Codex isn't logged in. Run `codex login` in a terminal.";
  if (/usage limit|rate limit|429/i.test(msg)) return "You've reached your Codex usage limit for now. Try again later or pick another model.";
  return `Codex: ${msg}`;
}

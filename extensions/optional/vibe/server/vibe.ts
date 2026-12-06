// Mistral Vibe subscription provider (DESIGN.md §1.5): runs the local `vibe` CLI in programmatic mode
// (`vibe --prompt-file …`) with the Mistral account it is signed in with, so Le Chat Pro/Team limits
// apply. MISTRAL_API_KEY is removed from its environment so it can't fall back to API billing; the
// key Vibe saved at sign-in ($VIBE_HOME/.env or the keyring) is its own.
//
// One answer is one run. The reply is the run's text output; the run's export (`--output-dir`) gives
// the session id, token usage, cost and outcome. Vibe prints the reply when the run ends, so the
// answer arrives in one piece rather than streamed.
//
// Chat mode: an empty folder, Vibe's own tools off, myllama's system prompt in place of Vibe's.
// Agent mode: the chat's folder. A headless run can't ask, so a call that needs approval is denied
// and myllama says which ones were; "edits" lets file edits through (`accept-edits`).
//
// myllama's tools (library, skills, MCP servers…) go through Vibe's agent socket (experimental): a
// Unix socket myllama serves for the run, declaring the tools; each call comes back to the host.
//
// History: a Vibe session per path, continued with `--resume` while the previous answer is still its
// latest turn; otherwise (retry, edit, branch, another model) the history goes as a transcript into a
// new session.
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { ChatEvent, ChatRequest, Effort, HostTools, ModelInfo, Provider, ProviderStatus } from "@myllama/core";
import { transcriptPrompt } from "@myllama/providers/transcript";

export interface VibeProviderOptions {
  id?: string;
  /** empty folder for chat-mode sessions */
  cwd: string;
  /** the `vibe` binary (default: the one on PATH) */
  executable?: string;
  /** model aliases to offer besides Vibe's default (providers.yaml `models:`) */
  models?: string[];
  /** context window to assume (Vibe doesn't report it headless) */
  contextWindow?: number;
  /** injectable for tests: run vibe with args in a folder */
  run?: (bin: string, args: string[], opts: { cwd: string; env: Record<string, string>; signal: AbortSignal }) => Promise<VibeRun>;
}

export interface VibeRun {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** What `--output-dir` writes as export.json (the fields myllama reads). */
interface VibeExport {
  session_id?: string | null;
  outcome?: string;
  error?: { message?: string } | null;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number; cached_tokens?: number } | null;
  cost_usd?: number | null;
  steps?: number | null;
  warnings?: Array<{ message: string; source?: string | null }> | null;
}

export const VIBE_DEFAULT_MODEL = "default";
const SOCKET_NAMESPACE = "myllama";
const API_ENV = ["MISTRAL_API_KEY"];

const DEFAULT_SYSTEM =
  "You are chatting with the user in myllama, a local chat app. Answer helpfully and directly. Format answers in Markdown; " +
  "use fenced code blocks for code and $…$ / $$…$$ for math.";
const CHAT_MODE = "This is a chat, not a coding task.";
const AGENT_PROMPT =
  "You are working in the user's folder from myllama, a local chat app. You run without anyone to approve a tool call: " +
  "a call that needs approval is denied, so say what you would have done instead. Format replies in Markdown.";

/** myllama's effort → Vibe's `--thinking` level. */
export function vibeThinking(effort: Effort | undefined): string | undefined {
  if (!effort) return undefined;
  return effort === "max" ? "max" : effort;
}

function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !API_ENV.includes(k)) env[k] = v;
  return env;
}

function defaultRun(bin: string, args: string[], opts: { cwd: string; env: Record<string, string>; signal: AbortSignal }): Promise<VibeRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd: opts.cwd, env: opts.env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr = (stderr + d.toString()).slice(-20_000)));
    // SIGTERM stops a run the way --time-limit does: the session stays resumable
    const stop = () => child.kill("SIGTERM");
    opts.signal.addEventListener("abort", stop, { once: true });
    child.on("error", (err) => reject(err));
    child.on("close", (code) => {
      opts.signal.removeEventListener("abort", stop);
      resolve({ code, stdout, stderr });
    });
  });
}

/**
 * Serve myllama's tools on Vibe's agent socket for one run: a Unix socket in a private folder, one
 * JSON-RPC line per connection (protocol version 2). Tools are declared for the model to call directly.
 */
export async function serveAgentSocket(tools: HostTools, newId: () => string): Promise<{ path: string; close: () => Promise<void> }> {
  // macOS caps a socket path at 104 bytes; tmpdir() there is long, so use /tmp when it's shorter
  const base = process.platform === "darwin" && existsSync("/tmp") ? "/tmp" : tmpdir();
  const dir = mkdtempSync(join(base, "myllama-vibe-"));
  const path = join(dir, "s");
  const answer = async (msg: { id?: unknown; method?: string; params?: Record<string, unknown> }): Promise<unknown> => {
    if (msg.method === "agent/initialize") {
      return {
        protocolVersion: 2,
        toolTimeoutSeconds: 900,
        tools: tools.defs.map((d) => ({
          namespace: SOCKET_NAMESPACE,
          name: d.name,
          description: d.description,
          inputSchema: { type: "object", ...(d.parameters as Record<string, unknown>) },
          modelAccess: "direct",
        })),
      };
    }
    if (msg.method === "tools/call") {
      const full = String(msg.params?.name ?? "");
      const name = full.startsWith(`${SOCKET_NAMESPACE}.`) ? full.slice(SOCKET_NAMESPACE.length + 1) : full;
      if (!tools.defs.some((d) => d.name === name)) return { error: { message: `There is no tool named ${name}.` } };
      const input = msg.params?.input;
      const out = await tools.run({ id: newId(), name, arguments: input && typeof input === "object" ? (input as Record<string, unknown>) : {} });
      return out.isError ? { error: { message: out.content } } : { output: out.content };
    }
    throw Object.assign(new Error(`method not found: ${msg.method}`), { code: -32601 });
  };
  const server: Server = createServer((sock) => {
    let buf = "";
    sock.on("data", (d: Buffer) => {
      buf += d.toString();
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      const line = buf.slice(0, nl);
      buf = "";
      let msg: { id?: unknown; method?: string; params?: Record<string, unknown> };
      try {
        msg = JSON.parse(line) as typeof msg;
      } catch {
        sock.end(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } })}\n`);
        return;
      }
      answer(msg).then(
        (result) => sock.end(`${JSON.stringify({ jsonrpc: "2.0", id: msg.id ?? null, result })}\n`),
        (err: Error & { code?: number }) =>
          sock.end(`${JSON.stringify({ jsonrpc: "2.0", id: msg.id ?? null, error: { code: err.code ?? -32603, message: err.message } })}\n`),
      );
    });
    sock.on("error", () => {});
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => resolve());
  });
  return {
    path,
    close: () =>
      new Promise<void>((resolve) =>
        server.close(() => {
          rmSync(dir, { recursive: true, force: true });
          resolve();
        }),
      ),
  };
}

export class VibeProvider implements Provider {
  readonly id: string;
  private readonly opts: VibeProviderOptions;
  private bin: Promise<string | null> | null = null;

  constructor(opts: VibeProviderOptions) {
    this.id = opts.id ?? "vibe";
    this.opts = opts;
  }

  /** The vibe binary: configured, or on PATH. */
  private binary(): Promise<string | null> {
    this.bin ??= this.opts.executable
      ? Promise.resolve(this.opts.executable)
      : new Promise((resolve) => execFile("/usr/bin/env", ["which", "vibe"], { env: process.env }, (err, out) => resolve(err ? null : out.trim() || null)));
    return this.bin;
  }

  private exec(bin: string, args: string[], cwd: string, signal: AbortSignal): Promise<VibeRun> {
    return (this.opts.run ?? defaultRun)(bin, args, { cwd, env: cleanEnv(), signal });
  }

  async status(): Promise<ProviderStatus> {
    const bin = await this.binary();
    if (!bin)
      return {
        id: this.id,
        available: false,
        error: "Mistral Vibe isn't installed — run `uv tool install --python 3.14 mistral-vibe`, then `vibe` once to sign in",
      };
    try {
      const out = await this.exec(bin, ["--version"], this.opts.cwd, AbortSignal.timeout(15_000));
      if (out.code !== 0) return { id: this.id, available: false, error: lastLine(out.stderr || out.stdout) || `vibe --version exited with ${out.code}` };
      const version = out.stdout.trim().replace(/^vibe\s*/i, "");
      return { id: this.id, available: true, version: version ? `Mistral login · ${version}` : "Mistral login" };
    } catch (err) {
      return { id: this.id, available: false, error: (err as Error).message };
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    if (!(await this.binary())) return [];
    const aliases = [VIBE_DEFAULT_MODEL, ...(this.opts.models ?? []).filter((m) => m && m !== VIBE_DEFAULT_MODEL)];
    return aliases.map((alias) => ({
      ref: `${this.id}:${alias}`,
      provider: this.id,
      model: alias,
      displayName: alias === VIBE_DEFAULT_MODEL ? "Vibe (its default model)" : `Vibe · ${alias}`,
      contextWindow: this.opts.contextWindow ?? 128_000,
      capabilities: {
        chat: true,
        vision: false,
        tools: true, // myllama's tools, over the agent socket
        nativeWebSearch: false,
        thinking: true,
        embedding: false,
        effortLevels: ["off", "low", "medium", "high", "max"],
      },
    }));
  }

  async *chat(req: ChatRequest, signal: AbortSignal): AsyncGenerator<ChatEvent> {
    const started = performance.now();
    const bin = await this.binary();
    if (!bin)
      return yield {
        type: "done",
        stopReason: "error",
        error: "Mistral Vibe isn't installed. Run `uv tool install --python 3.14 mistral-vibe`, then `vibe` once to sign in.",
      };
    const agent = req.agent;
    const sameFolder = (req.resume?.cwd ?? null) === (agent?.cwd ?? null);
    const resumeId = typeof req.resume?.sessionId === "string" && req.resume.model === req.model && sameFolder ? req.resume.sessionId : undefined;
    const system = req.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const lastUser = [...req.messages].reverse().find((m) => m.role === "user");

    const work = mkdtempSync(join(tmpdir(), "myllama-vibe-run-"));
    const systemFile = join(work, "system.md");
    writeFileSync(systemFile, [agent ? AGENT_PROMPT : `${DEFAULT_SYSTEM} ${CHAT_MODE}`, system || null].filter(Boolean).join("\n\n"));
    const cwd = agent?.cwd ?? this.opts.cwd;
    mkdirSync(this.opts.cwd, { recursive: true });
    const socket = req.hostTools?.defs.length && process.platform !== "win32" ? await serveAgentSocket(req.hostTools, randomUUID) : null;

    const runOnce = async (resume: string | undefined, n: number): Promise<{ run: VibeRun; exp: VibeExport | null }> => {
      const promptFile = join(work, `prompt-${n}.md`);
      writeFileSync(promptFile, resume ? (lastUser?.content ?? "") : transcriptPrompt(req.messages));
      const outDir = join(work, `out-${n}`);
      const run = await this.exec(bin, vibeArgs(req, { promptFile, outDir, systemFile, resume, socket: socket?.path }), cwd, signal);
      return { run, exp: readExport(outDir) };
    };

    let result: { run: VibeRun; exp: VibeExport | null } | null = null;
    let error: string | undefined;
    try {
      result = await runOnce(resumeId, 0);
      // a session that can't be continued fails before answering: start over with the transcript
      if (resumeId && result.run.code === 1 && !result.run.stdout.trim() && !signal.aborted) result = await runOnce(undefined, 1);
    } catch (err) {
      error = (err as Error).message;
    } finally {
      await socket?.close();
    }
    rmSync(work, { recursive: true, force: true });
    if (signal.aborted) return yield { type: "done", stopReason: "aborted" };
    if (!result) return yield { type: "done", stopReason: "error", error: friendly(error ?? "vibe didn't run") };

    yield* vibeResult(req, result, resumeId, started);
  }
}

/** The command line for one run: new session (model, thinking) or resumed, chat or agent mode, host tools. */
function vibeArgs(req: ChatRequest, f: { promptFile: string; outDir: string; systemFile: string; resume?: string; socket?: string }): string[] {
  const args = ["--prompt-file", f.promptFile, "--output", "text", "--output-dir", f.outDir, "--system-prompt-file", f.systemFile];
  if (f.resume) args.push("--resume", f.resume);
  else {
    // model and thinking level are set when a session starts
    if (req.model !== VIBE_DEFAULT_MODEL) args.push("--model", req.model);
    const thinking = vibeThinking(req.effort);
    if (thinking) args.push("--thinking", thinking);
  }
  if (req.agent) args.push("--approval-policy", req.agent.approvals === "edits" ? "accept-edits" : "ask");
  // chat mode, or a chat that masks (M30): Vibe's own tools are off; the folder through the host's, which mask
  if (!req.agent || req.agent.ownTools === false) args.push("--disabled-tools", "*");
  if (f.socket) args.push("--agent-socket", f.socket);
  return args;
}

function readExport(outDir: string): VibeExport | null {
  try {
    return JSON.parse(readFileSync(join(outDir, "export.json"), "utf8")) as VibeExport;
  } catch {
    return null; // no export: an argument the parser rejected, or the run was killed
  }
}

/** A finished run as events: the answer (and calls the user denied), usage, the session to resume, done. */
function* vibeResult(
  req: ChatRequest,
  { run, exp }: { run: VibeRun; exp: VibeExport | null },
  resumeId: string | undefined,
  started: number,
): Generator<ChatEvent> {
  const text = run.stdout.trim();
  const ended = performance.now();
  if (text) yield { type: "text_delta", text };
  const denied = (exp?.warnings ?? []).filter((w) => /^Tool call denied/.test(w.message)).map((w) => w.message);
  if (denied.length) yield { type: "text_delta", text: `${text ? "\n\n" : ""}> ${denied.join("  \n> ")}` };
  const u = exp?.usage;
  if (u)
    yield {
      type: "usage",
      usage: {
        inputTokens: u.prompt_tokens ?? 0,
        outputTokens: u.completion_tokens ?? 0,
        cacheReadTokens: u.cached_tokens || undefined,
        contextTokens: (exp?.steps ?? 1) > 1 ? null : (u.prompt_tokens ?? null),
        durationMs: Math.round(ended - started),
      },
    };
  const outcome = exp?.outcome ?? (run.code === 0 ? "finished" : undefined);
  const failed = outcome !== "finished" && !(outcome && ["turn_limit", "token_limit", "price_limit", "length"].includes(outcome) && text);
  if (exp?.session_id && !failed) {
    const resumed = !!resumeId && exp.session_id === resumeId;
    const turnsBefore = typeof req.resume?.turns === "number" && resumed ? req.resume.turns : 0;
    yield {
      type: "provider_state",
      state: { sessionId: exp.session_id, model: req.model, turns: turnsBefore + 1, ...(req.agent ? { cwd: req.agent.cwd } : {}) },
    };
  }
  if (!failed) return yield { type: "done", stopReason: outcome === "length" ? "max_tokens" : "end" };
  if (outcome === "refusal") return yield { type: "done", stopReason: "refusal", error: "Mistral declined to answer." };
  const why = exp?.error?.message || lastLine(run.stderr) || `vibe exited with code ${run.code}${outcome ? ` (${outcome})` : ""}`;
  yield { type: "done", stopReason: "error", error: friendly(why) };
}

function lastLine(s: string): string {
  return s.trim().split("\n").filter(Boolean).at(-1)?.trim() ?? "";
}

function friendly(msg: string): string {
  if (/sign in|signed in|not logged|unauthori[sz]ed|401|api key/i.test(msg))
    return "Mistral Vibe isn't signed in. Run `vibe` in a terminal once and sign in with your Mistral account.";
  if (/usage limit|rate limit|429|quota/i.test(msg)) return "You've reached your Mistral plan's limit for now. Try again later or pick another model.";
  if (/ENOENT/.test(msg)) return "Mistral Vibe isn't installed. Run `uv tool install --python 3.14 mistral-vibe`, then `vibe` once to sign in.";
  return `Vibe: ${msg}`;
}

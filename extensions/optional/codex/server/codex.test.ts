import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CodexOptions, ThreadEvent, ThreadOptions } from "@openai/codex-sdk";
import { describe, expect, it } from "vitest";
import type { ChatEvent } from "@myllama/core";
import { transcriptPrompt } from "@myllama/providers/transcript";
import { codexEffort, CodexProvider, shellCommand } from "./codex.ts";

const cwd = mkdtempSync(join(tmpdir(), "myllama-codex-"));
const CATALOG = JSON.stringify({
  models: [
    {
      slug: "gpt-6.2-sol",
      display_name: "GPT-6.2-Sol",
      visibility: "list",
      supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }, { effort: "high" }, { effort: "xhigh" }, { effort: "max" }],
      context_window: 500000,
      input_modalities: ["text", "image"],
    },
    {
      slug: "gpt-5.5",
      display_name: "GPT-5.5",
      visibility: "list",
      supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }, { effort: "high" }, { effort: "xhigh" }],
      context_window: 272000,
      input_modalities: ["text"],
    },
    { slug: "hidden", visibility: "hide" },
  ],
});

interface Run {
  sdk: CodexOptions;
  thread: ThreadOptions;
  resumed: string | null;
  input: unknown;
}

function fake(script: (run: Run) => ThreadEvent[] | Error, runs: Run[], login = "Logged in using ChatGPT") {
  return new CodexProvider({
    cwd,
    executable: "/bin/codex",
    exec: async (args) => (args[0] === "debug" ? CATALOG : args[0] === "login" ? login : "codex-cli 0.172.0"),
    codex: (sdk) => {
      const thread = (resumed: string | null, opts: ThreadOptions) => ({
        async runStreamed(input: unknown) {
          const run = { sdk, thread: opts, resumed, input };
          runs.push(run);
          const evs = script(run);
          return {
            events: (async function* () {
              if (evs instanceof Error) throw evs;
              for (const e of evs) yield e;
            })(),
          };
        },
      });
      return { startThread: (o?: ThreadOptions) => thread(null, o ?? {}), resumeThread: (id: string, o?: ThreadOptions) => thread(id, o ?? {}) } as never;
    },
  });
}

async function collect(gen: AsyncIterable<ChatEvent>) {
  const out: ChatEvent[] = [];
  for await (const e of gen) out.push(e);
  return out;
}
const text = (evs: ChatEvent[]) => evs.flatMap((e) => (e.type === "text_delta" ? [e.text] : [])).join("");
const history = [
  { role: "system" as const, content: "Be brief." },
  { role: "user" as const, content: "My name is Ada." },
  { role: "assistant" as const, content: "Hi Ada!" },
  { role: "user" as const, content: "What's my name?" },
];
const done = (id: string, text: string): ThreadEvent => ({ type: "item.completed", item: { id, type: "agent_message", text } });
const usage: ThreadEvent = {
  type: "turn.completed",
  usage: { input_tokens: 1200, cached_input_tokens: 1000, cache_write_input_tokens: 0, output_tokens: 30, reasoning_output_tokens: 10 },
};

describe("CodexProvider", () => {
  it("lists the catalog's visible models with their effort levels", async () => {
    const p = fake(() => [], []);
    const models = await p.listModels();
    expect(models.map((m) => [m.ref, m.capabilities.effortLevels, m.contextWindow, m.capabilities.vision])).toEqual([
      ["codex:gpt-6.2-sol", ["low", "medium", "high", "max"], 500000, true],
      ["codex:gpt-5.5", ["low", "medium", "high", "max"], 272000, false],
    ]);
    expect(await p.status()).toMatchObject({ available: true, version: "ChatGPT login · 0.172.0" });
    expect(await fake(() => [], [], "Not logged in").status()).toMatchObject({ available: false, error: expect.stringContaining("codex login") });
    expect(await fake(() => [], [], "Logged in using an API key - sk-***").status()).toMatchObject({ available: false });
  });

  it("chats in a read-only sandbox with a transcript, streams items and keeps the thread", async () => {
    const runs: Run[] = [];
    process.env.OPENAI_API_KEY = "should-not-leak";
    try {
      const p = fake(
        () => [
          { type: "thread.started", thread_id: "th1" },
          { type: "item.completed", item: { id: "r", type: "reasoning", text: "thinking" } },
          { type: "item.updated", item: { id: "m", type: "agent_message", text: "Your name" } },
          done("m", "Your name is Ada."),
          usage,
        ],
        runs,
      );
      const evs = await collect(p.chat({ model: "gpt-5.5", messages: history, effort: "max" }, new AbortController().signal));
      const r = runs[0]!;
      expect(r.thread).toMatchObject({
        model: "gpt-5.5",
        sandboxMode: "read-only",
        workingDirectory: cwd,
        approvalPolicy: "never",
        skipGitRepoCheck: true,
        modelReasoningEffort: "xhigh",
        webSearchMode: "disabled",
      });
      expect(r.sdk.env?.OPENAI_API_KEY).toBeUndefined();
      expect(String(r.sdk.config?.developer_instructions)).toContain("Be brief.");
      expect(r.input).toBe(transcriptPrompt(history));
      expect(text(evs)).toBe("Your name is Ada.");
      expect(evs).toContainEqual({ type: "thinking_delta", text: "thinking" });
      expect(evs.find((e) => e.type === "usage")).toMatchObject({
        usage: { inputTokens: 1200, outputTokens: 30, reasoningTokens: 10, cacheReadTokens: 1000, contextTokens: 1200 },
      });
      expect(evs).toContainEqual({ type: "provider_state", state: { threadId: "th1", model: "gpt-5.5", turns: 1 } });
      expect(evs.at(-1)).toEqual({ type: "done", stopReason: "end" });
    } finally {
      delete process.env.OPENAI_API_KEY;
    }
  });

  it("resumes the thread with only the new message, and falls back to a transcript when it can't", async () => {
    const runs: Run[] = [];
    const ok = fake(() => [done("m", "Ada.")], runs);
    const evs = await collect(
      ok.chat({ model: "gpt-5.5", messages: history, resume: { threadId: "th1", model: "gpt-5.5", turns: 2 } }, new AbortController().signal),
    );
    expect(runs[0]).toMatchObject({ resumed: "th1", input: "What's my name?" });
    expect(evs).toContainEqual({ type: "provider_state", state: { threadId: "th1", model: "gpt-5.5", turns: 3 } });

    const runs2: Run[] = [];
    const gone = fake((r) => (r.resumed ? new Error("thread not found") : [{ type: "thread.started", thread_id: "th2" }, done("m", "Ada.")]), runs2);
    const evs2 = await collect(
      gone.chat({ model: "gpt-5.5", messages: history, resume: { threadId: "th1", model: "gpt-5.5", turns: 2 } }, new AbortController().signal),
    );
    expect(runs2.map((r) => r.resumed)).toEqual(["th1", null]);
    expect(text(evs2)).toBe("Ada.");
    expect(evs2).toContainEqual({ type: "provider_state", state: { threadId: "th2", model: "gpt-5.5", turns: 1 } });
  });

  it("works in the agent's folder with workspace-write and reports commands and file changes", async () => {
    const runs: Run[] = [];
    const p = fake(
      () => [
        { type: "thread.started", thread_id: "th9" },
        { type: "item.started", item: { id: "c1", type: "command_execution", command: "/bin/zsh -lc 'ls'", aggregated_output: "", status: "in_progress" } },
        {
          type: "item.completed",
          item: { id: "c1", type: "command_execution", command: "/bin/zsh -lc 'ls'", aggregated_output: "a.md\n", exit_code: 0, status: "completed" },
        },
        {
          type: "item.completed",
          item: {
            id: "f1",
            type: "file_change",
            changes: [
              { path: "/w/a.md", kind: "update" },
              { path: "/w/b.md", kind: "add" },
            ],
            status: "completed",
          },
        },
        done("m", "Edited."),
        usage,
      ],
      runs,
    );
    const evs = await collect(
      p.chat({ model: "gpt-5.5", messages: history, agent: { cwd: "/w", approvals: "ask", approve: async () => true } }, new AbortController().signal),
    );
    expect(runs[0]!.thread).toMatchObject({ sandboxMode: "workspace-write", workingDirectory: "/w", networkAccessEnabled: false });
    const rows = evs.flatMap((e) => (e.type === "agent_tool" ? [e.call] : []));
    expect(rows.map((r) => `${r.name}:${r.status}:${r.summary}`)).toEqual(["Bash:running:Run: ls", "Bash:done:Run: ls", "Patch:done:Edit w/a.md, +w/b.md"]);
    expect(evs).toContainEqual({ type: "provider_state", state: { threadId: "th9", model: "gpt-5.5", turns: 1, cwd: "/w" } });
    // several model calls: the summed input isn't the context size
    expect(evs.find((e) => e.type === "usage")).toMatchObject({ usage: { contextTokens: null } });
  });

  it("explains failures", async () => {
    const p = fake(() => [{ type: "turn.failed", error: { message: "You've hit your usage limit (429)" } }], []);
    const evs = await collect(p.chat({ model: "gpt-5.5", messages: history }, new AbortController().signal));
    expect(evs.at(-1)).toEqual({ type: "done", stopReason: "error", error: expect.stringContaining("usage limit") });
  });

  it("unwraps shell commands", () => {
    expect(shellCommand("/bin/zsh -lc 'ls -la'")).toBe("ls -la");
    expect(shellCommand('/bin/zsh -lc "python3 -c \\"print(1)\\""')).toBe('python3 -c "print(1)"');
    expect(shellCommand("git status")).toBe("git status");
  });

  it("maps effort to what the model supports", () => {
    expect(codexEffort("max", ["low", "high", "xhigh"])).toBe("xhigh");
    expect(codexEffort("max", ["low", "high", "max"])).toBe("max");
    expect(codexEffort("off", ["low", "medium"])).toBe("low");
    expect(codexEffort(undefined, [])).toBeUndefined();
  });
});

describe("CodexProvider with myllama's tools", () => {
  it("points Codex at a loopback MCP endpoint for the answer and leaves the rows to the host", async () => {
    const runs: Run[] = [];
    const p = fake(
      () => [
        {
          type: "item.completed",
          item: { id: "t1", type: "mcp_tool_call", server: "myllama", tool: "calculator", arguments: { expression: "2+2" }, status: "completed" },
        },
        { type: "item.completed", item: { id: "t2", type: "mcp_tool_call", server: "rea", tool: "x", arguments: {}, status: "completed" } },
        done("m", "4"),
        usage,
      ],
      runs,
    );
    const evs = await collect(
      p.chat(
        {
          model: "gpt-5.5",
          messages: history,
          hostTools: { defs: [{ name: "calculator", description: "math", parameters: { type: "object" } }], run: async () => ({ content: "4" }) },
        },
        new AbortController().signal,
      ),
    );
    const servers = runs[0]!.sdk.config?.mcp_servers as Record<string, { url: string; default_tools_approval_mode: string }>;
    expect(servers.myllama!.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/.+\/mcp$/);
    expect(servers.myllama!.default_tools_approval_mode).toBe("approve");
    // the endpoint is gone after the answer
    await expect(fetch(servers.myllama!.url, { method: "POST" })).rejects.toThrow();
    // the user's own Codex MCP servers still show as rows; myllama's are shown by the host
    expect(evs.flatMap((e) => (e.type === "agent_tool" ? [e.call.name] : []))).toEqual(["rea · x"]);
    expect((await p.listModels())[0]!.capabilities.tools).toBe(true);
  });
});

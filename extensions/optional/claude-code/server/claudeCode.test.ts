import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Options, Query, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ChatEvent } from "@myllama/core";
import { ClaudeCodeProvider, transcriptPrompt, type QueryFn } from "./claudeCode.ts";

const cwd = mkdtempSync(join(tmpdir(), "myllama-cc-"));

interface Call {
  prompt: unknown;
  options: Options;
}

/** A fake SDK query: records the call and replays the given messages. */
function fakeQuery(script: (call: Call) => SDKMessage[], calls: Call[], extra: Partial<Query> = {}): QueryFn {
  return ((params: { prompt: unknown; options?: Options }) => {
    const call = { prompt: params.prompt, options: params.options ?? {} };
    calls.push(call);
    const msgs = script(call);
    async function* gen() {
      for (const m of msgs) yield m;
    }
    return Object.assign(gen(), { close() {}, ...extra }) as unknown as Query;
  }) as QueryFn;
}

const streamText = (text: string): SDKMessage =>
  ({
    type: "stream_event",
    event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    parent_tool_use_id: null,
    uuid: "u",
    session_id: "s",
  }) as unknown as SDKMessage;
const streamThinking = (thinking: string): SDKMessage =>
  ({
    type: "stream_event",
    event: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking } },
    parent_tool_use_id: null,
    uuid: "u",
    session_id: "s",
  }) as unknown as SDKMessage;
const result = (session: string, extra: Record<string, unknown> = {}): SDKMessage =>
  ({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "",
    stop_reason: "end_turn",
    session_id: session,
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 },
    ...extra,
  }) as unknown as SDKMessage;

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

describe("ClaudeCodeProvider", () => {
  it("runs in chat mode: no tools, no settings, own system prompt, no API-key env", async () => {
    const calls: Call[] = [];
    process.env.ANTHROPIC_API_KEY = "should-not-leak";
    try {
      const p = new ClaudeCodeProvider({ cwd, query: fakeQuery(() => [streamThinking("hm"), streamText("Ada"), result("s-new")], calls) });
      const evs = await collect(p.chat({ model: "opus", messages: history, effort: "high" }, new AbortController().signal));
      const o = calls[0]!.options;
      expect(o).toMatchObject({
        tools: [],
        settingSources: [],
        mcpServers: {},
        strictMcpConfig: true,
        model: "opus",
        effort: "high",
        maxTurns: 1,
        includePartialMessages: true,
      });
      expect(o.thinking).toEqual({ type: "adaptive", display: "summarized" });
      expect(String(o.systemPrompt)).toContain("Be brief.");
      expect(o.env?.ANTHROPIC_API_KEY).toBeUndefined();
      expect(o.resume).toBeUndefined();
      // no session yet: history goes in as a transcript
      expect(calls[0]!.prompt).toBe(transcriptPrompt(history));
      expect(String(calls[0]!.prompt)).toContain("<assistant>\nHi Ada!\n</assistant>");
      expect(text(evs)).toBe("Ada");
      expect(evs).toContainEqual({ type: "thinking_delta", text: "hm" });
      expect(evs).toContainEqual({ type: "provider_state", state: { sessionId: "s-new", model: "opus" } });
      expect(evs.find((e) => e.type === "usage")).toMatchObject({ usage: { inputTokens: 910, outputTokens: 5, cacheReadTokens: 900 } });
      expect(evs.at(-1)).toEqual({ type: "done", stopReason: "end" });
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
    }
  });

  it("forks the previous answer's session and sends only the new message", async () => {
    const calls: Call[] = [];
    const p = new ClaudeCodeProvider({ cwd, query: fakeQuery(() => [streamText("Ada"), result("s-fork")], calls) });
    const evs = await collect(p.chat({ model: "opus", messages: history, resume: { sessionId: "s-prev", model: "opus" } }, new AbortController().signal));
    expect(calls[0]!.options).toMatchObject({ resume: "s-prev", forkSession: true });
    expect(calls[0]!.prompt).toBe("What's my name?");
    expect(evs).toContainEqual({ type: "provider_state", state: { sessionId: "s-fork", model: "opus" } });
  });

  it("ignores a session from another model", async () => {
    const calls: Call[] = [];
    const p = new ClaudeCodeProvider({ cwd, query: fakeQuery(() => [streamText("x"), result("s")], calls) });
    await collect(p.chat({ model: "sonnet", messages: history, resume: { sessionId: "s-prev", model: "opus" } }, new AbortController().signal));
    expect(calls[0]!.options.resume).toBeUndefined();
  });

  it("falls back to the transcript when the session can't be resumed", async () => {
    const calls: Call[] = [];
    const p = new ClaudeCodeProvider({
      cwd,
      query: fakeQuery(
        (c) =>
          c.options.resume ? [result("s", { is_error: true, result: "No conversation found with session ID: s-gone" })] : [streamText("Ada"), result("s2")],
        calls,
      ),
    });
    const evs = await collect(p.chat({ model: "opus", messages: history, resume: { sessionId: "s-gone", model: "opus" } }, new AbortController().signal));
    expect(calls).toHaveLength(2);
    expect(calls[1]!.options.resume).toBeUndefined();
    expect(text(evs)).toBe("Ada");
    expect(evs.at(-1)).toEqual({ type: "done", stopReason: "end" });
  });

  it("explains usage limits and login problems", async () => {
    const p = new ClaudeCodeProvider({
      cwd,
      query: fakeQuery(
        () => [
          { type: "assistant", error: "rate_limit", message: { content: [] }, session_id: "s", uuid: "u", parent_tool_use_id: null } as unknown as SDKMessage,
          result("s"),
        ],
        [],
      ),
    });
    const evs = await collect(p.chat({ model: "opus", messages: [{ role: "user", content: "hi" }] }, new AbortController().signal));
    expect(evs.at(-1)).toMatchObject({ type: "done", stopReason: "error", error: expect.stringMatching(/usage limit/) });
    expect(evs.some((e) => e.type === "provider_state")).toBe(false);
  });

  it("reads models and plan from the SDK, mapping effort levels", async () => {
    const extra = {
      supportedModels: async () => [
        {
          value: "opus",
          displayName: "Opus 5.5",
          description: "",
          supportsEffort: true,
          supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
          supportsAdaptiveThinking: true,
        },
        { value: "claude-haiku-4-5", displayName: "Haiku 4.5", description: "", supportsEffort: false },
      ],
      accountInfo: async () => ({ subscriptionType: "Claude Max", tokenSource: "claude.ai" }),
    } as unknown as Partial<Query>;
    const p = new ClaudeCodeProvider({ cwd, query: fakeQuery(() => [], [], extra) });
    expect(await p.status()).toEqual({ id: "claude-code", available: true, version: "Claude Max plan" });
    const models = await p.listModels();
    expect(models.map((m) => [m.ref, m.capabilities.effortLevels])).toEqual([
      ["claude-code:opus", ["low", "medium", "high", "max"]],
      ["claude-code:claude-haiku-4-5", []],
    ]);
  });

  it("reports an API-key login as unavailable (it would not use the subscription)", async () => {
    const extra = { supportedModels: async () => [], accountInfo: async () => ({ apiKeySource: "ANTHROPIC_API_KEY" }) } as unknown as Partial<Query>;
    const p = new ClaudeCodeProvider({ cwd, query: fakeQuery(() => [], [], extra) });
    expect(await p.status()).toMatchObject({ available: false, error: expect.stringMatching(/API key/) });
  });
});

describe("ClaudeCodeProvider web tools", () => {
  const ev = (event: Record<string, unknown>): SDKMessage =>
    ({ type: "stream_event", event, parent_tool_use_id: null, uuid: "u", session_id: "s" }) as unknown as SDKMessage;

  it("enables only WebSearch/WebFetch with native search, reports queries and structured results", async () => {
    const calls: Call[] = [];
    const script = (): SDKMessage[] => [
      ev({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t1", name: "WebSearch", input: {} } }),
      ev({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"query":"ollama release"}' } }),
      ev({ type: "content_block_stop", index: 0 }),
      {
        type: "user",
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "…" }] },
        parent_tool_use_id: null,
        session_id: "s",
        tool_use_result: {
          query: "ollama release",
          durationSeconds: 1,
          results: [
            {
              tool_use_id: "t1",
              content: [
                { title: "A", url: "https://a.test" },
                { title: "B", url: "https://b.test", snippet: "b" },
              ],
            },
            "summary text",
          ],
        },
      } as unknown as SDKMessage,
      ev({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t2", name: "WebFetch", input: {} } }),
      ev({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"url":"https://c.test","prompt":"x"}' } }),
      ev({ type: "content_block_stop", index: 0 }),
      streamText("It is 1.0 [1]"),
      result("s2"),
    ];
    const p = new ClaudeCodeProvider({ cwd, query: fakeQuery(script, calls) });
    const evs = await collect(p.chat({ model: "opus", messages: [{ role: "user", content: "latest?" }], nativeWebSearch: true }, new AbortController().signal));

    const o = calls[0]!.options;
    expect(o.tools).toEqual(["WebSearch", "WebFetch"]);
    expect(o.maxTurns).toBeGreaterThan(1);
    expect(String(o.systemPrompt)).toContain("WebSearch");
    const allow = await o.canUseTool!("WebSearch", { query: "x" }, {} as never);
    const deny = await o.canUseTool!("Bash", { command: "ls" }, {} as never);
    expect(allow?.behavior).toBe("allow");
    expect(deny?.behavior).toBe("deny");

    expect(evs.filter((e) => e.type === "search")).toEqual([
      { type: "search", status: "searching", query: "ollama release" },
      {
        type: "search",
        status: "done",
        results: [
          { title: "A", url: "https://a.test", snippet: "" },
          { title: "B", url: "https://b.test", snippet: "b" },
        ],
      },
      { type: "search", status: "done", results: [{ title: "https://c.test", url: "https://c.test", snippet: "fetched" }] },
    ]);
    expect(text(evs)).toBe("It is 1.0 [1]");
  });

  it("keeps all tools off without native search", async () => {
    const calls: Call[] = [];
    const p = new ClaudeCodeProvider({ cwd, query: fakeQuery(() => [streamText("hi"), result("s")], calls) });
    await collect(p.chat({ model: "opus", messages: [{ role: "user", content: "hi" }] }, new AbortController().signal));
    expect(calls[0]!.options).toMatchObject({ tools: [], maxTurns: 1 });
    expect((await calls[0]!.options.canUseTool!("WebSearch", {}, {} as never))?.behavior).toBe("deny");
  });
});

describe("ClaudeCodeProvider agent mode and host tools", () => {
  const block = (index: number, id: string, name: string, input: unknown): SDKMessage[] =>
    [
      {
        type: "stream_event",
        event: { type: "content_block_start", index, content_block: { type: "tool_use", id, name, input: {} } },
        parent_tool_use_id: null,
        uuid: "u",
        session_id: "s",
      },
      {
        type: "stream_event",
        event: { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } },
        parent_tool_use_id: null,
        uuid: "u",
        session_id: "s",
      },
      { type: "stream_event", event: { type: "content_block_stop", index }, parent_tool_use_id: null, uuid: "u", session_id: "s" },
    ] as unknown as SDKMessage[];
  const toolResult = (id: string, content: string, isError = false): SDKMessage =>
    ({
      type: "user",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, is_error: isError }] },
      parent_tool_use_id: null,
      session_id: "s",
    }) as unknown as SDKMessage;

  it("works in the folder with Claude Code's tools, asks before risky calls, and reports them", async () => {
    const calls: Call[] = [];
    const asked: string[] = [];
    const p = new ClaudeCodeProvider({
      cwd,
      query: fakeQuery(
        () => [
          ...block(0, "t1", "Edit", { file_path: "/w/a.md", old_string: "x", new_string: "y" }),
          toolResult("t1", "The file was updated"),
          ...block(1, "t2", "Bash", { command: "rm -rf /", description: "Delete everything" }),
          toolResult("t2", "The user declined this.", true),
          streamText("Done."),
          result("s-agent"),
        ],
        calls,
      ),
    });
    const evs = await collect(
      p.chat(
        {
          model: "opus",
          messages: history,
          agent: { cwd: "/w", approvals: "edits", approve: async (call) => (asked.push(call.name), call.name !== "Bash") },
        },
        new AbortController().signal,
      ),
    );
    const o = calls[0]!.options;
    expect(o).toMatchObject({
      cwd: "/w",
      tools: ["Read", "Edit", "Write", "Bash", "Glob", "Grep"],
      settingSources: ["project"],
      permissionMode: "acceptEdits",
      maxTurns: 200,
    });
    expect(o.systemPrompt).toMatchObject({ type: "preset", preset: "claude_code" });
    // the permission callback goes to the host
    const sig = new AbortController().signal;
    expect(await o.canUseTool!("Bash", { command: "ls" }, { signal: sig, toolUseID: "t9", requestId: "r" } as never)).toMatchObject({ behavior: "deny" });
    expect(await o.canUseTool!("Write", { file_path: "/w/b" }, { signal: sig, toolUseID: "t8", requestId: "r" } as never)).toMatchObject({ behavior: "allow" });
    expect(asked).toEqual(["Bash", "Write"]);
    const rows = evs.flatMap((e) => (e.type === "agent_tool" ? [e.call] : []));
    expect(rows.map((r) => `${r.name}:${r.status}:${r.summary}`)).toEqual([
      "Edit:running:Edit w/a.md",
      "Edit:done:Edit w/a.md",
      "Bash:running:Run: Delete everything",
      "Bash:denied:Run: Delete everything",
    ]);
    expect(evs).toContainEqual({ type: "provider_state", state: { sessionId: "s-agent", model: "opus", cwd: "/w" } });
  });

  it("in a chat that masks, works only through the host's file tools, without the project's CLAUDE.md (M30)", async () => {
    const calls: Call[] = [];
    const p = new ClaudeCodeProvider({ cwd, query: fakeQuery(() => [streamText("ok"), result("s-m")], calls) });
    const hostTools = {
      defs: [{ name: "read_file", description: "Read a file", parameters: { type: "object", properties: {} } }],
      run: async () => ({ content: "[PERSON_1] wrote this." }),
    };
    await collect(
      p.chat(
        { model: "opus", messages: history, hostTools, agent: { cwd: "/w", approvals: "ask", approve: async () => true, ownTools: false } },
        new AbortController().signal,
      ),
    );
    const o = calls[0]!.options;
    expect(o).toMatchObject({ cwd: "/w", tools: [], settingSources: [] });
    expect(Object.keys(o.mcpServers ?? {})).toHaveLength(1);
    expect((o.systemPrompt as { append: string }).append).toContain("own file and shell tools are off");
  });

  it("doesn't resume a session from another folder", async () => {
    const calls: Call[] = [];
    const p = new ClaudeCodeProvider({ cwd, query: fakeQuery(() => [streamText("x"), result("s2")], calls) });
    await collect(
      p.chat(
        {
          model: "opus",
          messages: history,
          resume: { sessionId: "s1", model: "opus", cwd: "/a" },
          agent: { cwd: "/b", approvals: "ask", approve: async () => true },
        },
        new AbortController().signal,
      ),
    );
    expect(calls[0]!.options.resume).toBeUndefined();
  });

  it("offers myllama's tools as an in-process MCP server and lets them run without asking", async () => {
    const calls: Call[] = [];
    const ran: string[] = [];
    const p = new ClaudeCodeProvider({ cwd, query: fakeQuery(() => [streamText("42"), result("s3")], calls) });
    await collect(
      p.chat(
        {
          model: "opus",
          messages: history,
          hostTools: {
            defs: [{ name: "calculator", description: "math", parameters: { type: "object", properties: { expression: { type: "string" } } } }],
            run: async (c) => (ran.push(c.name), { content: "42" }),
          },
        },
        new AbortController().signal,
      ),
    );
    const o = calls[0]!.options;
    expect(o.mcpServers?.myllama).toMatchObject({ type: "sdk", name: "myllama" });
    expect(o.tools).toEqual([]);
    expect(o.maxTurns).toBe(16);
    expect(
      await o.canUseTool!("mcp__myllama__calculator", {}, { signal: new AbortController().signal, toolUseID: "x", requestId: "r" } as never),
    ).toMatchObject({ behavior: "allow" });
    expect(await o.canUseTool!("Bash", {}, { signal: new AbortController().signal, toolUseID: "y", requestId: "r" } as never)).toMatchObject({
      behavior: "deny",
    });
  });
});

describe("ClaudeCodeProvider usage of multi-call runs", () => {
  const messageStart = (input: number, cacheRead: number): SDKMessage =>
    ({
      type: "stream_event",
      event: { type: "message_start", message: { usage: { input_tokens: input, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: 0 } } },
      parent_tool_use_id: null,
      uuid: "u",
      session_id: "s",
    }) as unknown as SDKMessage;

  it("reports the first call's context apart from the summed input", async () => {
    const p = new ClaudeCodeProvider({
      cwd,
      query: fakeQuery(
        () => [
          messageStart(100, 30_000),
          messageStart(200, 31_000),
          streamText("x"),
          result("s", { num_turns: 2, usage: { input_tokens: 300, output_tokens: 5, cache_read_input_tokens: 61_000, cache_creation_input_tokens: 0 } }),
        ],
        [],
      ),
    });
    const evs = await collect(p.chat({ model: "opus", messages: history }, new AbortController().signal));
    expect(evs.find((e) => e.type === "usage")).toMatchObject({ usage: { inputTokens: 61_300, contextTokens: 30_100 } });
  });

  it("marks the context unknown when several calls ran and none was seen", async () => {
    const p = new ClaudeCodeProvider({ cwd, query: fakeQuery(() => [streamText("x"), result("s", { num_turns: 3 })], []) });
    const evs = await collect(p.chat({ model: "opus", messages: history }, new AbortController().signal));
    expect(evs.find((e) => e.type === "usage")).toMatchObject({ usage: { contextTokens: null } });
  });
});

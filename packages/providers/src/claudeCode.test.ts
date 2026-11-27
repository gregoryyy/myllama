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
  ({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }, parent_tool_use_id: null, uuid: "u", session_id: "s" }) as unknown as SDKMessage;
const streamThinking = (thinking: string): SDKMessage =>
  ({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking } }, parent_tool_use_id: null, uuid: "u", session_id: "s" }) as unknown as SDKMessage;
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
      expect(o).toMatchObject({ tools: [], settingSources: [], mcpServers: {}, strictMcpConfig: true, model: "opus", effort: "high", maxTurns: 1, includePartialMessages: true });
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
      query: fakeQuery((c) => (c.options.resume ? [result("s", { is_error: true, result: "No conversation found with session ID: s-gone" })] : [streamText("Ada"), result("s2")]), calls),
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
      query: fakeQuery(() => [({ type: "assistant", error: "rate_limit", message: { content: [] }, session_id: "s", uuid: "u", parent_tool_use_id: null }) as unknown as SDKMessage, result("s")], []),
    });
    const evs = await collect(p.chat({ model: "opus", messages: [{ role: "user", content: "hi" }] }, new AbortController().signal));
    expect(evs.at(-1)).toMatchObject({ type: "done", stopReason: "error", error: expect.stringMatching(/usage limit/) });
    expect(evs.some((e) => e.type === "provider_state")).toBe(false);
  });

  it("reads models and plan from the SDK, mapping effort levels", async () => {
    const extra = {
      supportedModels: async () => [
        { value: "opus", displayName: "Opus 5.5", description: "", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"], supportsAdaptiveThinking: true },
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

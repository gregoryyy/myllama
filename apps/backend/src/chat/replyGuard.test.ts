import type { ChatEvent, ChatRequest, ContentPart, ServerChatEvent, ToolCall } from "@myllama/core";
import { describe, expect, it } from "vitest";
import { repeatingTail, ReplyGuard, ThinkTagFilter } from "./replyGuard.ts";
import { RoundLoop } from "./roundLoop.ts";

const PARA = "I don't have any recorded information about a **Dr. Johnson** or how often you see them.\n\nConfidence: 15\n\n";

describe("repeating tails", () => {
  it("finds a block of paragraphs written again and again", () => {
    const t = repeatingTail(`Here is what I know.\n\n${PARA.repeat(12)}`);
    expect(t?.span).toBeGreaterThanOrEqual(PARA.length * 4);
    expect(t?.block.length).toBe(PARA.length);
  });

  it("leaves ordinary text, short repeats and rules alone", () => {
    const prose = Array.from({ length: 60 }, (_, i) => `Point ${i}: the sum of ${i} and ${i * 3} is ${i * 4}.`).join("\n");
    expect(repeatingTail(prose)).toBeNull();
    expect(repeatingTail(`Intro.\n\n${PARA.repeat(3)}`)).toBeNull(); // three times isn't a loop yet
    expect(repeatingTail("ok\n".repeat(300))).toBeNull(); // a short line: under the span
    expect(repeatingTail("-".repeat(5000))).toBeNull(); // no letters
    expect(repeatingTail("| | | | | | | |\n".repeat(200))).toBeNull();
  });

  it("cuts a reply off when it repeats or runs past the cap, counting thinking too", () => {
    const g = new ReplyGuard(100_000);
    let why = null;
    for (let i = 0; i < 40 && !why; i++) why = g.add(PARA, "text");
    expect(why).toBe("repeat");
    const short = new ReplyGuard(1000);
    expect(short.add("x".repeat(600), "thinking")).toBeNull();
    expect(short.add("y".repeat(600), "text")).toBe("length");
  });
});

describe("think tags", () => {
  it("strips <think> and </think>, also split across chunks", () => {
    const f = new ThinkTagFilter();
    const out = ["Confidence: 95\n</th", "ink>\n\nI've saved it. a <", "b and <", "think>x</THINK>", " done <"].map((c) => f.feed(c)).join("") + f.flush();
    expect(out).toBe("Confidence: 95\n\n\nI've saved it. a <b and x done <");
  });
});

// ---------- the round loop with a fake model ----------

function loop(chat: (req: ChatRequest, sig: AbortSignal) => AsyncGenerator<ChatEvent>, opts: { maxReplyChars?: number } = {}) {
  const sent: ServerChatEvent[] = [];
  const config = { maxReplyChars: opts.maxReplyChars ?? 250_000, maxOutputTokens: 64_000, guardrails: { budget: {} }, toolPolicies: {} };
  const ctx = {
    store: { insertUsage: () => undefined, recordCalibration: () => undefined, getConversation: () => null },
    providers: { config, override: () => undefined, billingOf: () => "local", pricing: () => null },
    hooks: { beforeSend: async (a: { messages: unknown[] }) => ({ messages: a.messages, firings: [] }), toolImpl: () => undefined },
    mcp: { tool: () => undefined },
    skills: { enabled: () => [] },
    documents: {},
    // ModelCalls without masking or counting: straight to the fake model
    calls: { stream: (rm: { provider: { chat: typeof chat } }, req: ChatRequest, o: { signal: AbortSignal }) => rm.provider.chat(req, o.signal) },
  };
  const turn = {
    ctx,
    conversation: { id: "c1", projectId: null },
    assistantNode: { id: "n1" },
    pathIds: [],
    rm: { ref: "fake:m", providerId: "fake", modelId: "m", model: { contextWindow: 32_000 }, provider: { chat } },
    providerType: "ollama",
    agentMode: false,
    skillsByTool: true,
    pseudo: null,
    retrieval: null,
    workspace: null,
    inbox: null,
    userText: "how often do I see Dr. Johnson?",
    send: async (e: ServerChatEvent) => void sent.push(e),
    signal: new AbortController().signal,
  };
  const input = {
    messages: [{ role: "user" as const, content: turn.userText }],
    toolDefs: [],
    attachments: [],
    native: false,
    sources: null,
    sent: { heuristic: 0, segments: {}, prev: null },
    resume: undefined,
  };
  return { run: () => new RoundLoop(turn as never, input as never).run(), sent };
}

const textOf = (parts: ContentPart[]) => parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");
const streamed = (sent: ServerChatEvent[]) => sent.flatMap((e) => (e.type === "text_delta" ? [e.text] : [])).join("");

describe("the round loop's reply guard", () => {
  it("stops a model that repeats a paragraph forever, and stops the model too", async () => {
    let aborted = false;
    let chunks = 0;
    const chat = async function* (_req: ChatRequest, sig: AbortSignal): AsyncGenerator<ChatEvent> {
      sig.addEventListener("abort", () => (aborted = true));
      for (;;) {
        if (sig.aborted) return;
        chunks++;
        yield { type: "text_delta", text: PARA };
      }
    };
    const { run, sent } = loop(chat);
    const r = await run();
    expect(aborted).toBe(true);
    expect(chunks).toBeLessThan(40);
    expect(r.stopReason).toBe("end");
    expect(r.parts.find((p) => p.type === "rule")).toMatchObject({ firing: { rule: "Runaway reply", detail: "Cut off: the reply kept repeating itself" } });
    expect(sent.at(-1)).toEqual({ type: "done", stopReason: "end" });
  });

  it("stops a reply past the length cap", async () => {
    const chat = async function* (): AsyncGenerator<ChatEvent> {
      for (let i = 0; ; i++) yield { type: "text_delta", text: `Sentence number ${i} says something new. ` };
    };
    const r = await loop(chat, { maxReplyChars: 5000 }).run();
    expect(r.stopReason).toBe("max_tokens");
    expect(textOf(r.parts).length).toBeLessThan(5200);
    expect(r.parts.find((p) => p.type === "rule")).toMatchObject({ firing: { detail: expect.stringContaining("5,000 characters") } });
  });

  it("keeps a stray </think> after a tool round out of the stream and the stored answer", async () => {
    const reqs: ChatRequest[] = [];
    const chat = async function* (req: ChatRequest): AsyncGenerator<ChatEvent> {
      reqs.push(req);
      if (reqs.length === 1) {
        yield { type: "text_delta", text: "Let me check." };
        yield { type: "tool_call", call: { id: "t1", name: "recall", arguments: {} } as ToolCall };
        yield { type: "done", stopReason: "tool_use" };
      } else if (reqs.length === 2) {
        for (const t of ["About nine months.\n</", "think>\n\nI've saved ", "it.<think>"]) yield { type: "text_delta", text: t };
        yield { type: "done", stopReason: "end" };
      }
    };
    const { run, sent } = loop(chat);
    const r = await run();
    expect(streamed(sent)).not.toMatch(/think>/);
    expect(textOf(r.parts)).toBe("Let me check.\n\nAbout nine months.\n\nI've saved it.");
    expect(r.parts.some((p) => p.type === "rule")).toBe(false);
    expect(reqs).toHaveLength(2);
  });
  it("drops an answer written again after a tool round, and keeps what is new", async () => {
    const reqs: ChatRequest[] = [];
    const answer = "You have completed 50 episodes of the series.\n\nConfidence: 90";
    const chat = async function* (req: ChatRequest): AsyncGenerator<ChatEvent> {
      reqs.push(req);
      if (reqs.length === 1) {
        yield { type: "text_delta", text: answer };
        yield { type: "tool_call", call: { id: "t1", name: "recall", arguments: {} } as ToolCall };
        yield { type: "done", stopReason: "tool_use" };
      } else if (reqs.length === 2) {
        for (const t of ["You have completed 50 ", "episodes of the series.\n\nConfidence: 90"]) yield { type: "text_delta", text: t };
        yield { type: "tool_call", call: { id: "t2", name: "recall", arguments: {} } as ToolCall };
        yield { type: "done", stopReason: "tool_use" };
      } else {
        for (const t of ["You have completed ", "10 episodes, by the newer note."]) yield { type: "text_delta", text: t };
        yield { type: "done", stopReason: "end" };
      }
    };
    const { run, sent } = loop(chat);
    const r = await run();
    expect(reqs).toHaveLength(3);
    expect(textOf(r.parts)).toBe(`${answer}\n\nYou have completed 10 episodes, by the newer note.`);
    expect(streamed(sent)).toBe(textOf(r.parts));
  });

  it("keeps a short opening both rounds share", async () => {
    let n = 0;
    const chat = async function* (): AsyncGenerator<ChatEvent> {
      if (n++ === 0) {
        yield { type: "text_delta", text: "Let me check." };
        yield { type: "tool_call", call: { id: "t1", name: "recall", arguments: {} } as ToolCall };
        yield { type: "done", stopReason: "tool_use" };
      } else {
        yield { type: "text_delta", text: "Let me" };
        yield { type: "done", stopReason: "end" };
      }
    };
    const r = await loop(chat).run();
    expect(textOf(r.parts)).toBe("Let me check.\n\nLet me");
  });
  it("cuts a reply that writes a paragraph again, as in a short answer loop", async () => {
    const chat = async function* (): AsyncGenerator<ChatEvent> {
      for (const t of ["6 women out of 10.\n\nConf", "idence: 90\n\n6 women out of 10.\n\n", "Confidence: 90\n\n6 women.\n\n", "Confidence: 95"])
        yield { type: "text_delta", text: t };
      yield { type: "done", stopReason: "end" };
    };
    const r = await loop(chat).run();
    expect(textOf(r.parts).trim()).toBe("6 women out of 10.\n\nConfidence: 90\n\n6 women out of 10.");
    expect(r.parts.find((p) => p.type === "rule")).toMatchObject({ firing: { detail: "Cut off: the reply kept repeating itself" } });
  });

  it("lets code and short lines repeat", () => {
    const g = new ReplyGuard(100_000);
    const text = "```ts\nconst a = 1;\n\nconst a = 1;\n```\n\nOK.\n\nOK.\n\nSee the code above.\n\nThen run it.\n\n";
    expect([...text].map((c) => g.add(c, "text")).filter(Boolean)).toEqual([]);
  });
});

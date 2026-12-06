import { describe, expect, it } from "vitest";
import { latestLeaf, type ChatEvent, type MessageNode } from "@myllama/core";
import { chunkNodes, summarize, summarizePrompt } from "./compaction.ts";
import { assembleContext, compactablePrefix, summaryFor } from "./context/assemble.ts";

let t = 0;
const node = (id: string, role: MessageNode["role"], text: string, parentId: string | null, modelRef?: string): MessageNode => ({
  id,
  conversationId: "c",
  parentId,
  role,
  content: text ? [{ type: "text", text }] : [],
  modelRef,
  createdAt: new Date(1_700_000_000_000 + t++ * 1000).toISOString(),
});

/** u1 a1 u2 a2 … as a chain */
function chain(turns: number, model = "ollama:m"): MessageNode[] {
  const out: MessageNode[] = [];
  let parent: string | null = null;
  for (let i = 1; i <= turns; i++) {
    out.push(node(`u${i}`, "user", `question ${i}`, parent));
    out.push(node(`a${i}`, "assistant", `answer ${i}`, `u${i}`, model));
    parent = `a${i}`;
  }
  return out;
}

const prompts = {
  global: "Global rules.",
  project: { name: "P", agents: "Project rules.", modules: [{ file: "projects/p/prompts/10-role.md", title: "Role", text: "Role text." }] },
  chatSystem: "Chat rules.",
};

describe("assembleContext", () => {
  it("puts stable parts first in one system message, then history and draft", () => {
    const path = chain(2);
    const a = assembleContext({ prompts, path, summary: null, modelRef: "ollama:m", draft: "next?" });
    expect(a.messages[0]).toEqual({ role: "system", content: "Global rules.\n\nProject rules.\n\nRole text.\n\nChat rules." });
    expect(a.messages.slice(1).map((m) => m.content)).toEqual(["question 1", "answer 1", "question 2", "answer 2", "next?"]);
    expect(a.segments.map((s) => s.kind)).toEqual(["global", "project", "module", "chat_system", "history", "draft"]);
    expect(a.segments.find((s) => s.kind === "history")!.items).toHaveLength(2);
  });

  it("replaces the history up to the cut with the summary", () => {
    const path = chain(6);
    const summary = node("s1", "summary", "They discussed questions 1–2.", "a2", "ollama:m");
    const a = assembleContext({ prompts: { global: null, project: null, chatSystem: null }, path, summary, modelRef: "ollama:m" });
    expect(a.messages[0]!.content).toContain("They discussed questions 1–2.");
    expect(a.messages[1]!.content).toBe("question 3");
    expect(a.history[0]!.id).toBe("u3");
    expect(a.segments.map((s) => s.kind)).toEqual(["summary", "history"]);
  });

  it("tells the model it's heard in conversation mode, in the system prompt (M24)", async () => {
    const { SPOKEN_NOTE } = await import("./chat/reply.ts");
    const path = chain(2, "ollama:m");
    const a = assembleContext({
      prompts: { global: "Be kind.", project: null, chatSystem: null, spoken: SPOKEN_NOTE },
      path,
      summary: null,
      modelRef: "ollama:m",
    });
    expect(a.messages[0]!.role).toBe("system");
    expect(a.messages[0]!.content).toMatch(/^Be kind\.\n\n# Conversation mode\n\nThe user is talking with you by voice/);
    // the conversation itself is unchanged
    expect(a.messages.slice(1).map((m) => m.content)).toEqual(["question 1", "answer 1", "question 2", "answer 2"]);
  });

  it("numbers the knowledge graph part's citations after the sources searched first (M42)", () => {
    const graph = {
      text: "# From the knowledge graph\n\n- **BM25** (method). Found in notes.md [[g1]]; report.pdf, p. 2 [[g2]].",
      items: [{ label: "BM25", tokens: 20 }],
    };
    const base = { prompts: { global: null, project: null, chatSystem: null, graph }, path: chain(1, "ollama:m"), summary: null, modelRef: "ollama:m" };
    expect(assembleContext(base).messages[0]!.content).toContain("Found in notes.md [1]; report.pdf, p. 2 [2].");
    const after = assembleContext({ ...base, sourcesBlock: "# Library\n[1] a\n[2] b\n[3] c", graphOffset: 3 });
    expect(after.messages[0]!.content).toContain("Found in notes.md [4]; report.pdf, p. 2 [5].");
    expect(after.segments.filter((x) => x.kind === "sources").map((x) => x.label)).toEqual(["Web sources", "Knowledge graph"]);
  });

  it("adds the model-switch note only for the verbatim history", () => {
    const path = chain(2, "ollama:other");
    const a = assembleContext({ prompts: { global: null, project: null, chatSystem: null }, path, summary: null, modelRef: "ollama:m" });
    expect(a.segments[0]!.kind).toBe("note");
    const s = node("s", "summary", "sum", "a2");
    const b = assembleContext({ prompts: { global: null, project: null, chatSystem: null }, path, summary: s, modelRef: "ollama:m" });
    expect(b.segments.map((x) => x.kind)).toEqual(["summary"]);
  });
});

describe("summaryFor and compactablePrefix", () => {
  it("picks the deepest cut on the path; ignores summaries of other branches", () => {
    const path = chain(5);
    const s1 = node("s1", "summary", "x", "a1");
    const s2 = node("s2", "summary", "y", "a3");
    const other = node("s3", "summary", "z", "elsewhere");
    expect(summaryFor(path, [s1, s2, other])!.summary.id).toBe("s2");
    expect(summaryFor(path.slice(0, 4), [s1, s2])!.summary.id).toBe("s1"); // edited before a3: s2 isn't on this path
  });

  it("keeps the last N turns", () => {
    const path = chain(6);
    expect(compactablePrefix(path, 4).map((n) => n.id)).toEqual(["u1", "a1", "u2", "a2"]);
    expect(compactablePrefix(chain(4), 4)).toEqual([]);
  });

  it("summary nodes never become the shown leaf", () => {
    const path = chain(2);
    const s = node("s", "summary", "sum", "a1");
    expect(latestLeaf([...path, s], "u1")).toBe("a2");
  });
});

describe("summarize", () => {
  it("chunks long histories and folds the previous summary in", async () => {
    const nodes = chain(6).map((n) => ({ ...n, content: [{ type: "text" as const, text: "x".repeat(4000) }] }));
    expect(chunkNodes(nodes, 2500).length).toBe(6);
    const prompts: string[] = [];
    let k = 0;
    const llm = async function* (req: { messages: { content: string }[] }): AsyncGenerator<ChatEvent> {
      prompts.push(req.messages[1]!.content);
      yield { type: "text_delta", text: `summary ${++k}` };
      yield { type: "done", stopReason: "end" };
    };
    const out = await summarize({ llm }, { previous: "older", nodes, summarizerWindow: 8000 }, new AbortController().signal);
    expect(out).toBe(`summary ${k}`);
    expect(k).toBeGreaterThan(1);
    expect(prompts[0]).toContain("older");
    expect(prompts[1]).toContain("summary 1");
  });

  it("states the focus", () => {
    const msgs = summarizePrompt(null, chain(1), "the API design");
    expect(msgs[1]!.content).toContain("Focus: the API design");
    expect(msgs[1]!.content).toContain("### User\n\nquestion 1");
  });
});

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelInfo, Provider } from "@myllama/core";
import { ContextService } from "./context.ts";
import { heuristicTotal } from "./context/budget.ts";
import { Store } from "@myllama/store/db";

describe("token calibration", () => {
  const model: ModelInfo = {
    ref: "ollama:m",
    provider: "ollama",
    model: "m",
    displayName: "m",
    contextWindow: 8192,
    capabilities: { chat: true, vision: false, tools: false, thinking: false, embedding: false, effortLevels: [] },
  };
  const make = () => {
    const store = new Store(join(mkdtempSync(join(tmpdir(), "myllama-cal-")), "t.db"));
    const svc = new ContextService({
      store,
      providers: { typeOf: () => "ollama", override: () => undefined } as never,
      projects: null as never,
      config: () => ({ compaction: { auto: true, threshold: 0.8, keepTurns: 4, model: null }, maxOutputTokens: 4096 }) as never,
      globalPrompt: () => null,
    });
    return { store, svc };
  };

  it("learns ratio from growth between sends and offset from what's left", () => {
    const { store } = make();
    store.recordCalibration("m", { heuristic: 1000, reported: 1050 });
    expect(store.calibration("m")).toMatchObject({ ratio: 1, offset: 50 });
    store.recordCalibration("m", { heuristic: 1500, reported: 1500, prev: { heuristic: 1000, reported: 1050 } });
    const c = store.calibration("m")!;
    expect(c.ratio).toBeCloseTo(0.96); // 1 blended with 450/500
    expect(c.offset).toBeCloseTo(54); // 50 blended with 1500 - 1500 × 0.96
  });

  it("counts incrementally from the last reported send", async () => {
    const { store, svc } = make();
    const path = chain(2, "ollama:m");
    path[1]!.usage = { inputTokens: 500, outputTokens: 50 };
    path[1]!.contextEstimate = 400;
    const a = assembleContext({
      prompts: { global: "x".repeat(400), project: null, chatSystem: null },
      path,
      summary: null,
      modelRef: "ollama:m",
      draft: "y".repeat(400),
    });
    const h = heuristicTotal(a);
    // no calibration yet: ratio 1
    expect((await svc.measure(a, model, undefined)).total).toBe(500 + (h - 400));
    store.recordCalibration("ollama:m", { heuristic: 1000, reported: 900, prev: { heuristic: 500, reported: 450 } }); // ratio 0.9
    const m = await svc.measure(a, model, undefined);
    expect(m.method).toBe("calibrated");
    expect(m.total).toBe(Math.round(500 + (h - 400) * 0.9));
  });

  it("uses the provider's exact count when it has one, plus the draft", async () => {
    const { svc } = make();
    let calls = 0;
    const provider = { countTokens: async () => (calls++, 1234) } as unknown as Provider;
    const path = chain(1);
    const a = assembleContext({
      prompts: { global: "rules", project: null, chatSystem: null },
      path,
      summary: null,
      modelRef: "ollama:m",
      draft: "z".repeat(40),
    });
    const m1 = await svc.measure(a, model, provider);
    const m2 = await svc.measure(a, model, provider);
    expect(m1.method).toBe("count_tokens");
    expect(m1.total).toBeGreaterThan(1234);
    expect(m2.total).toBe(m1.total);
    expect(calls).toBe(1); // cached
  });
});

describe("provider overhead and agent usage", () => {
  it("keeps myllama's segments within tokenizer differences and shows the rest as the provider's own", async () => {
    const { splitOverhead, calibrationKey } = await import("./context/budget.ts");
    // Claude Code in agent mode: 1.2k of ours, 45k reported
    expect(splitOverhead(45_000, 1_200)).toEqual({ scale: 1.25, overhead: 43_500 });
    // a local model a little under the estimate: no overhead
    expect(splitOverhead(900, 1_000)).toEqual({ scale: 0.9, overhead: 0 });
    expect(calibrationKey("claude-code:haiku", true)).toBe("claude-code:haiku#agent");
    expect(calibrationKey("claude-code:haiku", false)).toBe("claude-code:haiku");
  });

  it("anchors on the first call's context, not the sum of an agent's calls", async () => {
    const { previousSample } = await import("./context/budget.ts");
    const node = (usage: Record<string, unknown>): MessageNode =>
      ({
        id: "a",
        role: "assistant",
        modelRef: "m",
        content: [],
        usage: { inputTokens: 90_000, outputTokens: 10, ...usage },
        contextEstimate: 2_000,
        createdAt: "t",
      }) as unknown as MessageNode;
    const a = (n: MessageNode) => ({ messages: [], segments: [], history: [n] });
    expect(previousSample(a(node({ contextTokens: 30_000 })), "m")?.reported).toBe(30_000);
    expect(previousSample(a(node({})), "m")?.reported).toBe(90_000);
    expect(previousSample(a(node({ contextTokens: null })), "m")).toBeNull();
  });
});

describe("memory in the context", () => {
  it("places the memory block a feature contributes as its own segment", () => {
    const block = { text: "# Memory\n\n## About the user\n- Prefers metric units", items: [{ label: "memory.md (1)", tokens: 5, file: "memory.md" }] };
    const ctx = assembleContext({ prompts: { global: null, project: null, chatSystem: null, memory: block }, path: [], summary: null, modelRef: "x:y" });
    expect(ctx.segments.map((s) => s.kind)).toEqual(["memory"]);
    expect(ctx.messages[0]!.content).toContain("# Memory");
  });

  it("puts memory recalled for the turn after the stable prefix (agent memory)", () => {
    const recalled = { text: "# Recalled memory\n\nmyllama (project)", items: [{ label: "myllama (project)", tokens: 4 }] };
    const ctx = assembleContext({
      prompts: { global: "Be brief.", project: null, chatSystem: "Answer in English.", memory: { text: "# Memory\n- x", items: [] }, recalled },
      path: [],
      summary: null,
      modelRef: "x:y",
    });
    expect(ctx.segments.map((s) => s.label)).toEqual(["AGENTS.md", "Memory", "Chat system prompt", "Recalled memory"]);
    expect(ctx.messages[0]!.content.endsWith("myllama (project)")).toBe(true);
  });
});

describe("assistantText", () => {
  it("counts an answer's tool calls in one note instead of repeating each as a line", async () => {
    const { assistantText } = await import("./context/assemble.ts");
    const call = (name: string, status = "done") => ({
      type: "tool_call",
      call: { id: name, name, arguments: {}, status, summary: `Searched the web for “${name}”` },
    });
    const n = {
      ...node("a", "assistant", "", null),
      content: [
        { type: "text", text: "Let me check." },
        call("web_search"),
        call("web_search"),
        call("web_fetch", "denied"),
        { type: "text", text: "Here's the plan." },
      ],
    } as MessageNode;
    const text = assistantText(n);
    expect(text).toBe(
      "(For this reply I used web_search twice, web_fetch once (1 declined). The calls and their results aren't repeated here.)\n\nLet me check.\n\nHere's the plan.",
    );
    expect(text).not.toContain("[Tool:");
    expect(assistantText(node("b", "assistant", "No tools.", null))).toBe("No tools.");
  });
});

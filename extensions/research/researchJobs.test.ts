import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ChatEvent, ChatRequest, ContentPart, ModelInfo, Provider, ResearchState, ServerChatEvent } from "@myllama/core";
import { nodeText } from "@myllama/core";
import { Store } from "@myllama/store/db";
import { Documents } from "@myllama/documents/documents";
import { DEFAULT_BUDGET } from "@myllama/research/research";
import { directAnswer, reportTitle, ResearchJobs, TagFilter, type JobInput, type JobModel } from "./server/researchJobs.ts";

const isPlan = (r: ChatRequest) => r.messages.at(-1)!.content.includes("Reply with JSON only");
const isReport = (r: ChatRequest) => r.messages.at(-1)!.content.includes("Research notes:");

/** A fake model: a 3-step plan, notes per step (optionally slow), and a report. */
function fakeProvider(opts: { slowSteps?: boolean; calls?: string[]; prompts?: string[] } = {}): Provider {
  return {
    id: "fake",
    status: async () => ({ id: "fake", available: true }),
    listModels: async () => [],
    async *chat(req: ChatRequest, signal: AbortSignal): AsyncGenerator<ChatEvent> {
      const last = req.messages.at(-1)!.content;
      const kind = last.includes("decide whether it needs clarifying")
        ? "clarify"
        : isPlan(req)
          ? "plan"
          : isReport(req)
            ? "report"
            : (/Your part: (.*)/.exec(last)?.[1] ?? "step");
      opts.calls?.push(kind);
      opts.prompts?.push(last);
      if (kind !== "plan" && kind !== "report" && opts.slowSteps) {
        await new Promise((r, j) => {
          const t = setTimeout(r, 400);
          signal.addEventListener("abort", () => (clearTimeout(t), j(new Error("aborted"))));
        });
      }
      const text =
        kind === "clarify"
          ? JSON.stringify({ specific: false, questions: [{ question: "Which country?", suggestion: "Germany" }] })
          : kind === "plan"
            ? JSON.stringify({
                subquestions: [
                  { question: "A", query: "a" },
                  { question: "B", query: "b" },
                  { question: "C", query: "c" },
                ],
              })
            : kind === "report"
              ? "The answer is 42 [1].\n\n## Details\n\nMore [2]."
              : "- fact [1]";
      yield { type: "text_delta", text };
      yield { type: "usage", usage: { inputTokens: 100, outputTokens: 10 } };
      yield { type: "done", stopReason: "end" };
    },
  };
}

const model = (provider: Provider): JobModel => ({
  provider,
  providerId: "fake",
  modelId: "m",
  ref: "fake:m",
  model: {
    ref: "fake:m",
    provider: "fake",
    model: "m",
    displayName: "m",
    contextWindow: 100_000,
    capabilities: { chat: true, vision: false, tools: false, nativeWebSearch: false, thinking: false, embedding: false, effortLevels: [] },
  } as ModelInfo,
});

function setup(provider: Provider, budgetBlock: () => string | null = () => null) {
  const dir = mkdtempSync(join(tmpdir(), "myllama-rj-"));
  const store = new Store(join(dir, "t.db"));
  const documents = new Documents(store.db);
  const jobs = new ResearchJobs({
    store,
    db: store.db,
    broadcast: () => {},
    documents,
    dataDir: dir,
    resolve: async () => model(provider),
    billing: () => "local",
    options: () => ({}),
    search: async (q) => ({ provider: "x", results: [{ title: `${q} page`, url: `https://${q}.test`, snippet: "s" }] }),
    fetchPage: async (url) => ({ url, title: "t", text: "body" }),
    budgetBlock: () => budgetBlock(),
    documentChanged: () => undefined,
  });
  const conversation = store.createConversation("q");
  const user = store.insertNode({ conversationId: conversation.id, parentId: null, role: "user", content: [{ type: "text", text: "What is it?" }] });
  const node = store.insertNode({ conversationId: conversation.id, parentId: user.id, role: "assistant", content: [] });
  const input: JobInput = {
    question: "What is it?",
    context: [],
    system: null,
    mode: "myllama",
    budget: { ...DEFAULT_BUDGET, concurrency: 1 },
    reviewPlan: false,
    sourcesLabel: "research via x",
  };
  return { store, documents, jobs, conversation, node, input, dir };
}

const researchOf = (content: ContentPart[]) =>
  content.find((p): p is Extract<ContentPart, { type: "research" }> => p.type === "research")?.state as ResearchState;

async function finish(jobs: ResearchJobs, nodeId: string, events: ServerChatEvent[] = []) {
  const sub = jobs.subscribe(nodeId, (e) => events.push(e));
  if (sub) await sub.done;
  return events;
}

describe("ResearchJobs", () => {
  it("runs two at a time: a third waits its turn, and a waiting one can be stopped (M17)", async () => {
    const p = fakeProvider({ slowSteps: true });
    const t = setup(p);
    const more = (text: string) => {
      const user = t.store.insertNode({ conversationId: t.conversation.id, parentId: null, role: "user", content: [{ type: "text", text }] });
      return t.store.insertNode({ conversationId: t.conversation.id, parentId: user.id, role: "assistant", content: [] });
    };
    const [b, c, d] = [more("B?"), more("C?"), more("D?")];
    for (const n of [t.node, b, c, d]) t.jobs.start({ conversation: t.conversation, nodeId: n.id, model: model(p), input: t.input });
    expect(researchOf(t.store.getNode(c.id)!.content).status).toBe("queued");
    expect(researchOf(t.store.getNode(d.id)!.content).status).toBe("queued");
    expect(researchOf(t.store.getNode(t.node.id)!.content)?.status).not.toBe("queued");
    // a waiting run stopped: it never starts, and can be resumed later
    t.jobs.stop(d.id);
    await finish(t.jobs, d.id);
    expect(researchOf(t.store.getNode(d.id)!.content).status).toBe("stopped");
    expect(t.store.getNode(d.id)!.stopReason).toBe("aborted");
    // the third gets its turn when one of the first two ends
    await finish(t.jobs, t.node.id);
    await finish(t.jobs, b.id);
    await finish(t.jobs, c.id);
    expect(researchOf(t.store.getNode(c.id)!.content).status).toBe("done");
    expect((t.store.db.prepare("SELECT status FROM research_jobs WHERE node_id = ?").get(d.id) as { status: string }).status).toBe("paused");
  });

  it("runs in the background, writes the report into a canvas document and answers briefly in the chat", async () => {
    const t = setup(fakeProvider());
    t.jobs.start({ conversation: t.conversation, nodeId: t.node.id, model: model(fakeProvider()), input: t.input });
    const events = await finish(t.jobs, t.node.id);
    const node = t.store.getNode(t.node.id)!;
    const state = researchOf(node.content);
    expect(state.status).toBe("done");
    expect(node.content.map((p) => p.type)).toEqual(["research", "sources", "document", "text"]);
    expect(nodeText(node)).toMatch(/^The answer is 42 \[1\]\.\n\n\*The full report is in the canvas: “What is it\?”\.\*$/);
    const doc = t.documents.resolve(state.documentId!)!;
    expect(doc.content).toContain("# What is it?\n\nThe answer is 42 [1].");
    expect(doc.content).toContain("## Sources\n\n1. [a page](https://a.test)");
    expect(t.store.getConversation(t.conversation.id)!.openDocuments).toEqual([state.documentId]);
    expect(events.some((e) => e.type === "document")).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "final" });
    expect((t.store.db.prepare("SELECT status FROM research_jobs").get() as { status: string }).status).toBe("finished");
  });

  it("can be stopped and resumed without redoing finished sub-questions", async () => {
    const calls: string[] = [];
    const p = fakeProvider({ slowSteps: true, calls });
    const t = setup(p);
    t.jobs.start({ conversation: t.conversation, nodeId: t.node.id, model: model(p), input: t.input });
    // stop once the first sub-question is done
    await new Promise<void>((resolve) => {
      const sub = t.jobs.subscribe(t.node.id, (e) => {
        if (e.type === "research" && e.state.steps[0]?.status === "done") {
          t.jobs.stop(t.node.id);
          sub?.unsubscribe();
          resolve();
        }
      });
    });
    await finish(t.jobs, t.node.id);
    expect(researchOf(t.store.getNode(t.node.id)!.content).status).toBe("stopped");
    expect(t.store.getNode(t.node.id)!.stopReason).toBe("aborted");
    calls.length = 0;
    await t.jobs.resume(t.node.id);
    await finish(t.jobs, t.node.id);
    expect(calls).toEqual(["B", "C", "report"]);
    expect(researchOf(t.store.getNode(t.node.id)!.content).status).toBe("done");
  });

  it("writes a new version of the same report when a limited run is continued", async () => {
    const p = fakeProvider();
    const t = setup(p);
    (t.jobs as unknown as { d: { billing: () => string } }).d.billing = () => "api";
    t.store.pricer = () => 0.01;
    t.jobs.start({ conversation: t.conversation, nodeId: t.node.id, model: model(p), input: { ...t.input, budget: { ...t.input.budget, maxCostUsd: 0.015 } } });
    await finish(t.jobs, t.node.id);
    const first = researchOf(t.store.getNode(t.node.id)!.content);
    expect(first.limited).toMatch(/cost limit/);
    expect(first.documentId).toBeTruthy();
    await t.jobs.resume(t.node.id);
    await finish(t.jobs, t.node.id);
    const second = researchOf(t.store.getNode(t.node.id)!.content);
    expect(second.documentId).toBe(first.documentId);
    expect(t.documents.versions(first.documentId!).length).toBe(2);
  });

  it("pauses for plan review and continues with the edited plan", async () => {
    const calls: string[] = [];
    const p = fakeProvider({ calls });
    const t = setup(p);
    t.jobs.start({ conversation: t.conversation, nodeId: t.node.id, model: model(p), input: { ...t.input, reviewPlan: true } });
    await finish(t.jobs, t.node.id);
    const paused = researchOf(t.store.getNode(t.node.id)!.content);
    expect(paused.status).toBe("awaiting_plan");
    expect(paused.steps.map((s) => s.question)).toEqual(["A", "B", "C"]);
    calls.length = 0;
    await t.jobs.resume(t.node.id, [{ question: "A" }, { question: "D", query: "d" }]);
    await finish(t.jobs, t.node.id);
    expect(calls).toEqual(["A", "D", "report"]);
  });

  it("pauses for clarifying questions; answered, it plans with them and still stops for plan review (M14)", async () => {
    const calls: string[] = [];
    const prompts: string[] = [];
    const p = fakeProvider({ calls, prompts });
    const t = setup(p);
    t.jobs.start({ conversation: t.conversation, nodeId: t.node.id, model: model(p), input: { ...t.input, clarify: true, reviewPlan: true } });
    await finish(t.jobs, t.node.id);
    const asked = researchOf(t.store.getNode(t.node.id)!.content);
    expect(asked.status).toBe("awaiting_answers");
    expect(asked.clarify).toEqual({ questions: [{ question: "Which country?", suggestion: "Germany" }] });
    expect(calls).toEqual(["clarify"]);
    expect((t.store.db.prepare("SELECT status FROM research_jobs").get() as { status: string }).status).toBe("paused");

    await t.jobs.resume(t.node.id, undefined, [{ question: "Which country?", answer: "Portugal" }]);
    await finish(t.jobs, t.node.id);
    const planned = researchOf(t.store.getNode(t.node.id)!.content);
    expect(planned.status).toBe("awaiting_plan");
    expect(planned.clarify).toEqual({
      questions: [{ question: "Which country?", suggestion: "Germany" }],
      answers: [{ question: "Which country?", answer: "Portugal" }],
    });
    expect(prompts.at(-1)).toContain("the user clarified:\n- Which country? Portugal");
    // after plan review the answers still reach the report, and nothing is asked again
    calls.length = 0;
    await t.jobs.resume(t.node.id);
    await finish(t.jobs, t.node.id);
    expect(calls).toEqual(["A", "B", "C", "report"]);
    expect(prompts.at(-1)).toContain("- Which country? Portugal");
    expect(researchOf(t.store.getNode(t.node.id)!.content).status).toBe("done");
  });

  it("goes on without the questions when they are skipped", async () => {
    const calls: string[] = [];
    const prompts: string[] = [];
    const p = fakeProvider({ calls, prompts });
    const t = setup(p);
    t.jobs.start({ conversation: t.conversation, nodeId: t.node.id, model: model(p), input: { ...t.input, clarify: true } });
    await finish(t.jobs, t.node.id);
    calls.length = 0;
    await t.jobs.resume(t.node.id, undefined, []);
    await finish(t.jobs, t.node.id);
    expect(calls).toEqual(["plan", "A", "B", "C", "report"]);
    expect(prompts.some((x) => x.includes("the user clarified"))).toBe(false);
    expect(researchOf(t.store.getNode(t.node.id)!.content)).toMatchObject({ status: "done", clarify: { answers: [] } });
  });

  it("resumes jobs the server stopped in the middle", async () => {
    const calls: string[] = [];
    const p = fakeProvider({ calls });
    const t = setup(p);
    // a job left "running" with a checkpoint after step A (as after a crash)
    t.store.db
      .prepare(
        "INSERT INTO research_jobs (node_id, conversation_id, model_ref, input, checkpoint, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'running', ?, ?)",
      )
      .run(
        t.node.id,
        t.conversation.id,
        "fake:m",
        JSON.stringify(t.input),
        JSON.stringify({
          steps: [
            { question: "A", query: "a", status: "done", sources: 1 },
            { question: "B", query: "b", status: "searching", sources: 0 },
          ],
          results: [{ notes: "- old [1]", sources: [{ title: "a", url: "https://a.test", snippet: "" }] }, null],
          elapsedMs: 1000,
          spentUsd: 0,
          tokens: { input: 0, output: 0 },
        }),
        "2026-01-01",
        "2026-01-01",
      );
    await t.jobs.resumeInterrupted();
    await finish(t.jobs, t.node.id);
    expect(calls).toEqual(["B", "report"]);
    expect(researchOf(t.store.getNode(t.node.id)!.content).status).toBe("done");
  });

  it("stops at a used-up Stats budget and can be resumed later", async () => {
    let blocked: string | null = "the daily budget ($1) is used up";
    const p = fakeProvider();
    const t = setup(p, () => blocked);
    // (budgets only apply to API billing)
    (t.jobs as unknown as { d: { billing: () => string } }).d.billing = () => "api";
    t.jobs.start({ conversation: t.conversation, nodeId: t.node.id, model: model(p), input: t.input });
    await finish(t.jobs, t.node.id);
    const st = researchOf(t.store.getNode(t.node.id)!.content);
    expect(st).toMatchObject({ status: "stopped", limited: "the daily budget ($1) is used up" });
    blocked = null;
    await t.jobs.resume(t.node.id);
    await finish(t.jobs, t.node.id);
    expect(researchOf(t.store.getNode(t.node.id)!.content).status).toBe("done");
  });

  it("drops canvas tags a model wraps the report in, even split across chunks", () => {
    const f = new TagFilter();
    const out = ["<docu", 'ment title="X" type="markdown">\nAnswer [1] is <b>', "ok</b>.", "\n</docum", "ent>"].map((c) => f.feed(c)).join("") + f.end();
    expect(out).toBe("Answer [1] is <b>ok</b>.\n");
    expect(reportTitle("a ".repeat(60))).toMatch(/^a( a)*…$/);
    expect(reportTitle("Short?")).toBe("Short?");
  });

  it("takes the report's direct answer for the chat", () => {
    expect(directAnswer("Short answer [1].\n\n## Details\nx")).toBe("Short answer [1].");
    expect(directAnswer("# Title\n\nAnswer.\n\n### More")).toBe("Answer.");
    expect(directAnswer("Only text")).toBe("Only text");
  });
});

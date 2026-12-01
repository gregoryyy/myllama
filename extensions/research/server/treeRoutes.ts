// The research workspace's API (ROAD.md M17), under /api/ext/research: a project's question tree,
// each question's run (a research chat in the project, started by the browser through the normal send
// endpoint and recorded here), the model's suggestions, and one report written from the answered tree.
import type { Context, Hono } from "hono";
import { z } from "zod";
import type { ChatEvent, ChatMessage, ContentPart, ResearchState, WebSource } from "@myllama/core";
import { HttpError, parse, withErrors } from "@myllama/extension-api/http";
import type { ExtensionContext } from "@myllama/extension-api/server";
import { privacyChat } from "@myllama/privacy/pseudonyms";
import { claimsOf, combineFindings, parseSuggestions, reportBody, suggestPrompt, synthesisPrompt, type Finding } from "@myllama/research/workspace";
import { QuestionTree, type Question } from "./tree.ts";

const MAX_SUGGESTIONS = 5;

const Limits = z.object({
  maxMinutes: z.number().int().min(1).max(60).optional(),
  maxCostUsd: z.number().min(0).max(100).optional(),
  maxSubquestions: z.number().int().min(1).max(8).optional(),
});
const NewQuestion = z.object({ question: z.string().min(1).max(2000), parentId: z.string().max(40).nullable().optional(), notes: z.string().max(10_000).nullable().optional() });
const Patch = z.object({
  question: z.string().min(1).max(2000).optional(),
  notes: z.string().max(10_000).nullable().optional(),
  modelRef: z.string().max(200).nullable().optional(),
  budget: Limits.nullable().optional(),
  /** accept a suggestion */
  suggested: z.literal(false).optional(),
});

/** What the browser shows of a question: the question, and its run's state read from its chat. */
export interface QuestionView extends Question {
  depth: number;
  run: {
    status: ResearchState["status"] | "missing";
    steps: number;
    sources: number;
    documentId: string | null;
    /** the chat's short answer (its first paragraph) */
    answer: string | null;
    graph: ResearchState["graph"] | null;
    error: string | null;
  } | null;
  /** what the knowledge graph knows that the question or its answer names */
  entities: string[];
  /** the answered run's findings, one cited statement each, with the graph entities it names */
  claims: ClaimView[];
}

export interface ClaimView {
  text: string;
  sources: Array<{ title: string; url: string }>;
  entities: string[];
}

/** A question's run, from its chat's answer. */
function runOf(ctx: ExtensionContext, q: Question): QuestionView["run"] {
  if (!q.nodeId) return null;
  const node = ctx.chats.getNode(q.nodeId);
  if (!node) return { status: "missing", steps: 0, sources: 0, documentId: null, answer: null, graph: null, error: "the chat was deleted" };
  const state = node.content.find((p): p is Extract<ContentPart, { type: "research" }> => p.type === "research")?.state;
  const text = node.content.find((p): p is Extract<ContentPart, { type: "text" }> => p.type === "text")?.text ?? "";
  return {
    status: state?.status ?? "planning",
    steps: state?.steps.length ?? 0,
    sources: state?.sources ?? 0,
    documentId: state?.documentId ?? null,
    answer: text.split(/\n\s*\n/)[0]?.trim() || null,
    graph: state?.graph ?? null,
    error: state?.error ?? node.error ?? null,
  };
}

/** A run's report: its version, text and numbered sources (from the Sources list it appended). */
function reportOf(ctx: ExtensionContext, documentId: string): { versionId: string; text: string; sources: WebSource[] } | null {
  const doc = ctx.documents.resolve(documentId);
  if (!doc?.content.trim()) return null;
  const sources: WebSource[] = [];
  for (const m of doc.content.matchAll(/^(\d+)\. \[([^\]]*)\]\(([^)\s]+)\)\s*$/gm)) sources[Number(m[1]) - 1] = { title: m[2]!, url: m[3]!, snippet: "" };
  return {
    versionId: doc.version.id,
    text: reportBody(doc.content),
    sources: [...sources].map((s, i) => s ?? { title: `source ${i + 1}`, url: `#${i + 1}`, snippet: "" }),
  };
}

/** The report a finished run wrote, as a finding for the tree's report. */
function findingOf(ctx: ExtensionContext, q: QuestionView): Finding | null {
  if (q.run?.status !== "done" || !q.run.documentId) return null;
  const r = reportOf(ctx, q.run.documentId);
  return r ? { question: q.question, depth: q.depth, text: r.text, sources: r.sources } : null;
}

export function mountTreeRoutes(app: Hono, ctx: ExtensionContext) {
  const tree = new QuestionTree(ctx.db);
  const changed = (projectId: string) => ctx.broadcast({ type: "research_tree_changed", projectId });
  const route = (fn: (c: Context) => Promise<unknown>) => (c: Context) => withErrors<null>(async (c) => c.json(await fn(c)))(c, null);
  const project = (c: Context) => {
    const pid = c.req.param("pid")!;
    if (!ctx.projects.exists(pid)) throw new HttpError(404, "no such project");
    return pid;
  };
  const question = (c: Context) => {
    const q = tree.get(c.req.param("id")!);
    if (!q) throw new HttpError(404, "no such question");
    return q;
  };

  /** A finished run's claims with the entities each names, kept per report version (they don't change). */
  const claimCache = new Map<string, ClaimView[]>();
  const claims = (projectId: string, run: QuestionView["run"]): ClaimView[] => {
    if (run?.status !== "done" || !run.documentId) return [];
    const r = reportOf(ctx, run.documentId);
    if (!r) return [];
    const key = `${projectId}:${r.versionId}`;
    let out = claimCache.get(key);
    if (!out) {
      const kg = ctx.provided("knowledgeGraph");
      out = claimsOf(r.text, r.sources).map((c) => {
        let entities: string[] = [];
        try {
          entities = kg?.named(c.text, { projectId, max: 6 }) ?? [];
        } catch {
          // without a readable graph, no entities
        }
        return { text: c.text, sources: c.sources.map((s) => ({ title: s.title, url: s.url })), entities };
      });
      if (claimCache.size > 500) claimCache.clear();
      claimCache.set(key, out);
    }
    return out;
  };

  /** The tree with each question's depth, run, claims and the entities it names. */
  const views = (projectId: string): QuestionView[] => {
    const all = tree.list(projectId);
    const depth = new Map<string, number>();
    const kg = ctx.provided("knowledgeGraph");
    return all.map((q) => {
      const d = q.parentId ? (depth.get(q.parentId) ?? 0) + 1 : 0;
      depth.set(q.id, d);
      const run = runOf(ctx, q);
      let entities: string[] = [];
      try {
        entities = kg?.named(`${q.question}\n${run?.answer ?? ""}`, { projectId }) ?? [];
      } catch {
        // without a readable graph, no entities
      }
      return { ...q, depth: d, run, entities, claims: claims(projectId, run) };
    });
  };

  /** One model call's text, masked like the project's chats when the model is online. */
  const ask = async (projectId: string, modelRef: string, messages: ChatMessage[]) => {
    const m = await ctx.models.resolve(modelRef);
    const pseudo = ctx.models.billing(m.providerId) === "local" ? null : ctx.privacy.forRequest(projectId, m.providerId);
    const opts = ctx.models.options(m.ref);
    let text = "";
    let error: string | undefined;
    const events: AsyncIterable<ChatEvent> = privacyChat(pseudo, (r, s) => m.provider.chat(r, s))(
      { model: m.modelId, messages, keepAlive: opts.keepAlive, options: { numCtx: opts.numCtx, temperature: opts.temperature, maxOutputTokens: opts.maxOutputTokens } },
      AbortSignal.timeout(10 * 60_000),
    );
    for await (const ev of events) {
      if (ev.type === "text_delta") text += ev.text;
      else if (ev.type === "done" && (ev.stopReason === "error" || ev.stopReason === "refusal")) error = ev.error ?? ev.stopReason;
    }
    if (error && !text) throw new HttpError(503, `the model failed: ${error}`);
    return text;
  };

  app.get(
    "/projects/:pid/tree",
    route(async (c) => {
      const pid = project(c);
      return { questions: views(pid), report: tree.report(pid) };
    }),
  );
  app.post(
    "/projects/:pid/questions",
    route(async (c) => {
      const pid = project(c);
      const b = await parse(c, NewQuestion);
      try {
        const q = tree.add(pid, b);
        changed(pid);
        return { question: q };
      } catch (err) {
        throw new HttpError(400, (err as Error).message);
      }
    }),
  );
  app.patch(
    "/questions/:id",
    route(async (c) => {
      const q = question(c);
      const b = await parse(c, Patch);
      const out = tree.update(q.id, b);
      changed(q.projectId);
      return { question: out };
    }),
  );
  app.post(
    "/questions/:id/move",
    route(async (c) => {
      const q = question(c);
      const { dir } = await parse(c, z.object({ dir: z.enum(["up", "down", "in", "out"]) }));
      const out = tree.move(q.id, dir);
      changed(q.projectId);
      return { question: out };
    }),
  );
  app.delete(
    "/questions/:id",
    route(async (c) => {
      const q = question(c);
      const removed = tree.remove(q.id);
      changed(q.projectId);
      return { removed };
    }),
  );
  // the browser started the question's research chat: remember which answer runs it
  app.post(
    "/questions/:id/run",
    route(async (c) => {
      const q = question(c);
      const { conversationId, nodeId } = await parse(c, z.object({ conversationId: z.string().max(80), nodeId: z.string().max(80) }));
      const node = ctx.chats.getNode(nodeId);
      const conv = ctx.chats.getConversation(conversationId);
      if (!node || node.conversationId !== conversationId || conv?.projectId !== q.projectId) throw new HttpError(400, "that answer isn't a chat in this project");
      const out = tree.setRun(q.id, conversationId, nodeId);
      changed(q.projectId);
      return { question: out };
    }),
  );
  // sub-questions (not yet answered) or follow-ups (answered), added as suggestions to accept or dismiss
  app.post(
    "/questions/:id/suggest",
    route(async (c) => {
      const q = question(c);
      const { modelRef } = await parse(c, z.object({ modelRef: z.string().min(3).max(200) }));
      const view = views(q.projectId).find((v) => v.id === q.id)!;
      const existing = tree.children(q.projectId, q.id).map((x) => x.question);
      const prompt = suggestPrompt(
        { question: q.question, notes: q.notes, answer: view.run?.status === "done" ? view.run.answer : null },
        { path: tree.path(q.id).map((p) => p.question), existing, max: MAX_SUGGESTIONS, graph: view.entities },
      );
      const reply = await ask(q.projectId, q.modelRef ?? modelRef, [{ role: "user", content: prompt }]);
      const added = parseSuggestions(reply, existing, MAX_SUGGESTIONS).map((text) => tree.add(q.projectId, { question: text, parentId: q.id, suggested: true }));
      changed(q.projectId);
      return { added };
    }),
  );
  // one report from the answered tree, into a canvas document of the project (a new version each time)
  app.post(
    "/projects/:pid/report",
    route(async (c) => {
      const pid = project(c);
      const { modelRef, title } = await parse(c, z.object({ modelRef: z.string().min(3).max(200), title: z.string().min(1).max(200) }));
      const all = views(pid).filter((q) => !q.suggested);
      const findings = all.map((q) => findingOf(ctx, q)).filter((f): f is Finding => !!f);
      if (!findings.length) throw new HttpError(400, "no question has a finished research run yet");
      if (tree.report(pid)?.status === "writing") throw new HttpError(409, "a report is being written");
      tree.setReport(pid, { status: "writing", error: null, modelRef });
      changed(pid);
      const open = all.filter((q) => !findings.some((f) => f.question === q.question)).map((q) => q.question);
      void (async () => {
        try {
          const { notes, sources } = combineFindings(findings);
          const text = await ask(pid, modelRef, synthesisPrompt({ title, notes, sources, system: ctx.prompts.system(pid, modelRef), open }));
          const list = sources.length ? `\n\n## Sources\n\n${sources.map((s, i) => `${i + 1}. [${s.title.replace(/[[\]]/g, "")}](${s.url})`).join("\n")}\n` : "";
          const content = `# ${title}\n\n${text.trim()}${list}`;
          const prev = tree.report(pid)?.documentId;
          const doc = prev ? ctx.documents.resolve(prev) : null;
          let id: string;
          if (doc) {
            id = doc.document.id;
            const v = ctx.documents.addVersion(id, { content, author: "model", modelRef, parentVersionId: doc.version.id, note: "report from the question tree" });
            ctx.documentChanged(id, v.id, content);
          } else {
            const d = ctx.documents.create({ title, type: "markdown", content, projectId: pid, author: "model", modelRef });
            id = d.document.id;
            ctx.documentChanged(id, d.version.id, content);
          }
          tree.setReport(pid, { status: "done", documentId: id, error: null });
        } catch (err) {
          tree.setReport(pid, { status: "error", error: (err as Error).message });
        }
        changed(pid);
      })();
      return { report: tree.report(pid) };
    }),
  );
}

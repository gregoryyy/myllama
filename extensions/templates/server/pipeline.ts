// The steps a project made from a template goes through (ROAD.md M27): wait for the deal-room folder
// to be indexed, sort its documents, extract the knowledge graph with the template's ontology, answer
// the risk checklist (escalating from the files to the web to deep research where an answer isn't good
// enough), seed the question tree, and write the report. Each step can be run again on its own.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { libraryUrl } from "@myllama/core";
import { firstJson } from "@myllama/common/jsonReply";
import type { ExtensionContext } from "@myllama/extension-api/server";
import { stripPlaceholders } from "@myllama/privacy/pseudonyms";
import { claimsOf } from "@myllama/research/workspace";
import { criteriaFor, fixable, itemPrompt, judge, nextLevel, parseVerdict, settle, type Attempt, type NumberedSource } from "./checklist.ts";
import { ask } from "./llm.ts";
import { writeReport } from "./report.ts";
import { STEPS, type StepId, type TemplateStore } from "./store.ts";
import { projectTemplate, type ChecklistItem, type Level, type Template } from "./template.ts";

const FINAL = ["done", "error", "stopped", "interrupted", "awaiting_answers", "awaiting_plan"];
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), reject(new Error("stopped"))), { once: true });
  });

/** The prompt that sorts one document into the template's types. */
export function classifyPrompt(t: Template, title: string, text: string): string {
  return [
    `Sort this document from a deal room into one of these types:`,
    ...t.documentTypes.map((d) => `- ${d.id}: ${d.label}${d.description ? ` (${d.description})` : ""}`),
    `\nDocument: ${title}\n"""\n${text.slice(0, 4000)}\n"""`,
    `\nReply with JSON only: {"type":"<one of the ids>","summary":"one sentence: what it is, between whom, and when"}`,
  ].join("\n");
}

export function parseClass(reply: string, t: Template): { type: string; summary: string | null } {
  const v = firstJson(reply, (x) => (x && typeof x === "object" && "type" in x ? (x as Record<string, unknown>) : undefined));
  const ids = t.documentTypes.map((d) => d.id);
  const type = String(v?.type ?? "")
    .toLowerCase()
    .trim();
  return {
    type: ids.includes(type) ? type : ids.includes("other") ? "other" : ids.at(-1)!,
    summary: v?.summary ? String(v.summary).trim().slice(0, 500) : null,
  };
}

export class Pipelines {
  private running = new Map<string, AbortController>();

  constructor(
    private readonly ctx: ExtensionContext,
    private readonly store: TemplateStore,
  ) {}

  private changed(projectId: string) {
    this.ctx.broadcast({ type: "template_changed", projectId });
  }

  isRunning(projectId: string): boolean {
    return this.running.has(projectId);
  }

  stop(projectId: string): boolean {
    const a = this.running.get(projectId);
    a?.abort();
    return !!a;
  }

  /** Run the steps from `from` to the end (or only `only`), in the background. */
  start(projectId: string, o: { from?: StepId; only?: StepId; items?: string[] } = {}): void {
    if (this.running.has(projectId)) throw new Error("the steps are running already");
    const abort = new AbortController();
    this.running.set(projectId, abort);
    const steps = o.only ? [o.only] : STEPS.slice(STEPS.indexOf(o.from ?? "index"));
    for (const s of steps) this.store.step(projectId, s, { status: "pending", note: null, done: 0, total: 0, startedAt: null, finishedAt: null });
    this.changed(projectId);
    void (async () => {
      for (const s of steps) {
        if (abort.signal.aborted) {
          this.store.step(projectId, s, { status: "stopped" });
          continue;
        }
        this.store.step(projectId, s, { status: "running", startedAt: new Date().toISOString() });
        this.changed(projectId);
        try {
          const note = await this.run(projectId, s, abort.signal, o.items);
          this.store.step(projectId, s, {
            status: note === "skipped" ? "skipped" : "done",
            note: note === "skipped" ? null : note,
            finishedAt: new Date().toISOString(),
          });
        } catch (err) {
          const stopped = abort.signal.aborted;
          this.store.step(projectId, s, {
            status: stopped ? "stopped" : "error",
            note: stopped ? null : (err as Error).message,
            finishedAt: new Date().toISOString(),
          });
          this.changed(projectId);
          // a later step needs what this one makes
          for (const later of steps.slice(steps.indexOf(s) + 1)) this.store.step(projectId, later, { status: "stopped" });
          break;
        }
        this.changed(projectId);
      }
    })().finally(() => {
      this.running.delete(projectId);
      this.changed(projectId);
    });
  }

  private progress(projectId: string, s: StepId, done: number, total: number, note?: string) {
    this.store.step(projectId, s, { done, total, ...(note !== undefined ? { note } : {}) });
    this.changed(projectId);
  }

  /** One step; its note, or "skipped". */
  private async run(projectId: string, s: StepId, signal: AbortSignal, items?: string[]): Promise<string | "skipped"> {
    const setup = this.store.setup(projectId)!;
    const { template, dir } = projectTemplate(this.ctx.home, projectId);
    const files = () => this.ctx.library.files({ root: setup.folder, limit: 5000 });
    switch (s) {
      case "index": {
        if (!this.ctx.library.status().roots.some((r) => r.path === setup.folder)) throw new Error(`${setup.folder} isn't a library folder (Library page)`);
        for (let waited = 0; ; waited += 3) {
          const all = files();
          const done = all.filter((f) => f.status !== "pending").length;
          this.progress(projectId, s, done, all.length);
          if (all.length && done === all.length) return `${all.filter((f) => f.status === "indexed").length} files indexed`;
          if (!all.length && waited > 120) throw new Error("no files found in the folder");
          if (waited > 1800) throw new Error("indexing takes more than 30 minutes");
          await sleep(3000, signal);
        }
      }
      case "classify": {
        const all = files().filter((f) => f.status === "indexed");
        let i = 0;
        for (const f of all) {
          signal.throwIfAborted();
          const text = this.ctx.library.fileText(f.id) ?? "";
          const reply = await ask(this.ctx, projectId, setup.modelRef, [{ role: "user", content: classifyPrompt(template, f.title ?? f.rel, text) }], signal);
          this.store.setDocument(projectId, { fileId: f.id, rel: f.rel, ...parseClass(reply, template) });
          this.progress(projectId, s, ++i, all.length);
        }
        return `${all.length} documents sorted`;
      }
      case "graph": {
        const kg = this.ctx.provided("knowledgeGraph");
        if (!kg) return "skipped";
        const ids = files()
          .filter((f) => f.status === "indexed")
          .map((f) => f.id);
        const ontology = template.ontology
          ? { name: `${setup.templateId} (${projectId})`, file: template.ontology, content: readFileSync(join(dir, template.ontology), "utf8") }
          : null;
        const { graphId } = await kg.setup({
          projectId,
          graph: `Deal room: ${setup.target || projectId}`,
          ontology,
          basis: template.basis,
          fileIds: ids,
          model: setup.modelRef,
        });
        for (;;) {
          await sleep(3000, signal);
          const r = kg.extraction();
          this.progress(projectId, s, r.done, r.total);
          if (r.graph === graphId && r.status !== "running") {
            if (r.status === "error") throw new Error(r.errors[0] ?? "the extraction failed");
            return `graph “${graphId}”: ${r.done} of ${r.total} pieces read${r.errors.length ? `, ${r.errors.length} errors` : ""}`;
          }
        }
      }
      case "checklist": {
        const list = template.checklist.items.filter((it) => !items || items.includes(it.id));
        let i = 0;
        for (const item of list) {
          signal.throwIfAborted();
          await this.checkItem(projectId, item, template, signal);
          this.progress(projectId, s, ++i, list.length);
        }
        const rows = this.store.checklist(projectId);
        return `${rows.filter((r) => r.status === "risk").length} risks, ${rows.filter((r) => !r.good).length} not settled`;
      }
      case "questions": {
        const ws = this.ctx.provided("researchWorkspace");
        if (!ws) return "skipped";
        return `${ws.seed(projectId, template.questions)} questions added to the Research tab`;
      }
      case "report": {
        const id = await writeReport(this.ctx, this.store, projectId, template, signal);
        return `written (document ${id.slice(0, 8)})`;
      }
    }
  }

  /** Answer one item, escalating level by level until an answer is good enough. */
  private async checkItem(projectId: string, item: ChecklistItem, t: Template, signal: AbortSignal): Promise<void> {
    const setup = this.store.setup(projectId)!;
    const criteria = criteriaFor(item, t.checklist.criteria);
    const attempts: Attempt[] = [];
    this.store.setItem(projectId, item.id, attempts, null);
    let background: string | null = null;
    try {
      background =
        this.ctx
          .provided("knowledgeGraph")
          ?.basis(item.question, { projectId })
          ?.text.split("\n")
          .filter((l) => l.startsWith("- "))
          .join("\n")
          .replace(/ ?\[\[g\d+\]\]/g, "") ?? null;
    } catch {
      // no graph: no background
    }
    for (let level = nextLevel(item, attempts); level; level = nextLevel(item, attempts)) {
      signal.throwIfAborted();
      const at = new Date().toISOString();
      let sources: NumberedSource[] = [];
      let nodeId: string | undefined;
      try {
        const got = await this.sourcesFor(level, projectId, item, setup.target, setup.folder, setup.modelRef, signal);
        sources = got.sources;
        nodeId = got.nodeId;
      } catch (err) {
        if (signal.aborted) throw err;
        attempts.push({ level, verdict: null, good: false, why: [(err as Error).message], sources: [], at });
        this.store.setItem(projectId, item.id, attempts, settle(attempts));
        this.changed(projectId);
        continue;
      }
      // a reply that fails on form (an unreadable reply, a quote not in its source) is asked for once more, with what was wrong
      let feedback: string[] | undefined;
      for (let tries = 0; tries < 2; tries++) {
        const verdict = sources.length
          ? parseVerdict(
              await ask(
                this.ctx,
                projectId,
                setup.modelRef,
                [{ role: "user", content: itemPrompt(item, { target: setup.target, level, sources, background, feedback }) }],
                signal,
              ),
            )
          : null;
        const j = sources.length ? judge(verdict, sources, criteria) : { good: false, why: ["nothing found"] };
        attempts.push({
          level,
          verdict,
          good: j.good,
          why: j.why,
          sources: sources.map(({ n, title, url }) => ({ n, title, url })),
          ...(nodeId ? { nodeId } : {}),
          at,
          ...(feedback ? { retry: true } : {}),
        });
        this.store.setItem(projectId, item.id, attempts, settle(attempts));
        this.changed(projectId);
        if (j.good || !fixable(j.why)) break;
        feedback = j.why;
      }
      this.changed(projectId);
    }
  }

  /** The numbered sources for one level. */
  private async sourcesFor(
    level: Level,
    projectId: string,
    item: ChecklistItem,
    target: string,
    folder: string,
    modelRef: string,
    signal: AbortSignal,
  ): Promise<{ sources: NumberedSource[]; nodeId?: string }> {
    const library = async (): Promise<NumberedSource[]> =>
      (await this.ctx.library.search(item.question, { k: 6, roots: [folder], signal })).map((h, i) => ({
        n: i + 1,
        title: `${h.rel}${h.pageFrom ? `, p. ${h.pageFrom}` : ""}`,
        url: libraryUrl(h.fileId, h.pageFrom ?? null, h.text.slice(0, 120)),
        text: `${h.heading ? `${h.heading}\n` : ""}${h.text}`,
      }));
    if (level === "library") return { sources: await library() };
    if (level === "web") {
      if (!this.ctx.search.provider()) throw new Error("no web search is set up (Settings → Search)");
      const query = (item.web ?? `${target} ${item.question}`).replaceAll("{target}", target).trim();
      // the deal room's names stay here when the project masks them
      const m = await this.ctx.models.resolve(modelRef);
      const pseudo = this.ctx.models.billing(m.providerId) === "local" ? null : this.ctx.privacy.forRequest(projectId, m.providerId);
      const found = (await this.ctx.search.web(pseudo ? stripPlaceholders(pseudo.pseudonymize(query)) : query, signal)).results.slice(0, 4);
      const pages = await Promise.all(found.slice(0, 2).map((r) => this.ctx.search.page(r.url, signal).catch(() => null)));
      const lib = await library();
      return {
        sources: [
          ...lib,
          ...found.map((r, i) => ({ n: lib.length + i + 1, title: r.title, url: r.url, text: pages[i]?.text.slice(0, 3000) || r.snippet || "" })),
        ].filter((x) => x.text.trim()),
      };
    }
    // research: a deep research run in the project; its report's claims are the sources' text
    const ws = this.ctx.provided("researchWorkspace");
    if (!ws) throw new Error("deep research is turned off");
    const { nodeId } = await ws.ask({ projectId, question: `${item.question} (${target})`, modelRef, limits: { maxSubquestions: 3, maxMinutes: 8 } });
    for (let waited = 0; ; waited += 10) {
      await sleep(10_000, signal);
      const r = ws.result(nodeId);
      if (r && FINAL.includes(r.status)) {
        if (r.status !== "done" || !r.report) throw new Error(`the research run ended ${r.status}`);
        const claims = claimsOf(r.report, r.sources);
        const sources = r.sources
          .map((src, i) => ({
            n: i + 1,
            title: src.title,
            url: src.url,
            text: claims
              .filter((c) => c.sources.some((x) => x.url === src.url))
              .map((c) => c.text)
              .join(" "),
          }))
          .filter((x) => x.text);
        return { sources, nodeId };
      }
      if (waited > 20 * 60) throw new Error("the research run takes more than 20 minutes");
    }
  }
}

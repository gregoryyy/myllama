// The report of a project made from a template (ROAD.md M27): the documents by type, the parties and
// obligations the knowledge graph found, the risk checklist with its findings, what is still open,
// and a short summary the model writes from them. Every finding cites its sources from one list.
import type { WebSource } from "@myllama/core";
import type { ExtensionContext } from "@myllama/extension-api/server";
import { renumber } from "@myllama/research/research";
import type { Attempt } from "./checklist.ts";
import { ask } from "./llm.ts";
import type { ChecklistRow, DocumentRow, Setup, TemplateStore } from "./store.ts";
import type { Template } from "./template.ts";

const STATUS: Record<string, string> = { fine: "Fine", risk: "Risk", unclear: "Unclear", not_found: "Not found" };
const LEVEL: Record<string, string> = { library: "the deal room", web: "the web", research: "deep research" };

/** "party" → "Parties", "obligation" → "Obligations". */
const plural = (t: string) => {
  const w = t.replace(/_/g, " ");
  return `${`${w[0]!.toUpperCase()}${w.slice(1)}`.replace(/([^aeiou])y$/, "$1ie")}s`;
};

/** The report's numbered sources, one number per URL. */
export class SourceList {
  readonly list: WebSource[] = [];
  n(s: { title: string; url: string }): number {
    let i = this.list.findIndex((x) => x.url === s.url);
    if (i < 0) i = this.list.push({ title: s.title, url: s.url, snippet: "" }) - 1;
    return i + 1;
  }
  markdown(): string {
    return this.list.length ? `## Sources\n\n${this.list.map((s, i) => `${i + 1}. [${s.title.replace(/[[\]]/g, "")}](${s.url})`).join("\n")}\n` : "";
  }
}

export interface ReportInput {
  template: Template;
  setup: Pick<Setup, "target" | "folder" | "templateId">;
  documents: DocumentRow[];
  entities: Record<string, Array<{ label: string; type: string; description: string | null; places: Array<{ title: string; url: string }> }>>;
  checklist: ChecklistRow[];
  open: string[];
}

/** The parts of the report that don't need a model, with the sources they cite. */
export function reportBody(r: ReportInput, sources: SourceList): { sections: string; checklist: string } {
  // the checklist first (it comes first in the report): each finding's [n] renumbered into the report's list
  const lines: string[] = ["## Risk checklist", ""];
  for (const item of r.template.checklist.items) {
    const row = r.checklist.find((c) => c.itemId === item.id);
    const kept = row ? keptAttempt(row) : null;
    if (!row || !kept?.verdict) {
      lines.push(`- **${item.question}** — not checked yet.`);
      continue;
    }
    // a finding that names no source in its text gets the ones its citations name
    const text = /\[\d+\]/.test(kept.verdict.finding)
      ? kept.verdict.finding
      : `${kept.verdict.finding} ${[...new Set(kept.verdict.citations.map((c) => c.n))].map((n) => `[${n}]`).join("")}`.trim();
    const finding = renumber(text, numbered(kept), (url) => sources.n(kept.sources.find((s) => s.url === url)!));
    const how = `${LEVEL[kept.level] ?? kept.level}${row.good ? "" : `; not settled: ${kept.why.join(", ")}`}`;
    lines.push(`- **${STATUS[kept.verdict.status] ?? kept.verdict.status}: ${item.question}** ${finding} *(from ${how})*`);
  }
  const out: string[] = [];
  // documents by type
  out.push("## Documents", "");
  for (const t of r.template.documentTypes) {
    const docs = r.documents.filter((d) => d.type === t.id);
    if (!docs.length) continue;
    out.push(`### ${t.label} (${docs.length})`, "", ...docs.map((d) => `- **${d.rel}**${d.summary ? `: ${d.summary}` : ""}`), "");
  }
  // what the graph found, by type
  for (const [type, list] of Object.entries(r.entities)) {
    if (!list.length) continue;
    out.push(`## ${plural(type)}`, "");
    for (const e of list) {
      const cites = e.places.map((p) => `[${sources.n(p)}]`).join("");
      out.push(
        `- **${e.label}**${e.type !== type ? ` (${e.type.replace(/_/g, " ")})` : ""}${e.description ? `: ${e.description}` : ""}${cites ? ` ${cites}` : ""}`,
      );
    }
    out.push("");
  }
  return { sections: out.join("\n"), checklist: lines.join("\n") };
}

/** An attempt's sources as the list its [n] point into (by their numbers; a number with no source stays empty and is dropped). */
function numbered(a: Attempt): WebSource[] {
  const out: WebSource[] = [];
  for (const s of a.sources) out[s.n - 1] = { title: s.title, url: s.url, snippet: "" };
  return out;
}

/** The attempt whose answer an item kept (the good one, else the same one `settle` picked). */
function keptAttempt(row: ChecklistRow): Attempt | null {
  return (
    row.attempts.find((a) => a.good) ??
    row.attempts.filter((a) => a.level === row.level && a.verdict?.status === row.status).at(-1) ??
    row.attempts.at(-1) ??
    null
  );
}

/** Write (or add a version of) the project's report. Returns its document id. */
export async function writeReport(ctx: ExtensionContext, store: TemplateStore, projectId: string, template: Template, signal: AbortSignal): Promise<string> {
  const setup = store.setup(projectId)!;
  const kg = ctx.provided("knowledgeGraph");
  const types = ["party", "obligation"].filter((t) => template.basis?.types?.includes(t) ?? true);
  const entities = Object.fromEntries(types.map((t) => [t, kg?.entities(projectId, { types: [t], limit: 20 }) ?? []]));
  const checklist = store.checklist(projectId);
  const open = template.checklist.items.filter((i) => !checklist.find((c) => c.itemId === i.id)?.good).map((i) => i.question);
  const sources = new SourceList();
  const body = reportBody({ template, setup, documents: store.documents(projectId), entities, checklist, open }, sources);
  const summary = (
    await ask(
      ctx,
      projectId,
      setup.modelRef,
      [
        {
          role: "user",
          content:
            `Write the summary of a due diligence report on ${setup.target || "the target company"}: one paragraph of four to six sentences, no heading. ` +
            `Say what the main risks are and what is still open. Use only the checklist below. Where you use a finding, cite it exactly as the checklist does, with the same numbers in square brackets like [2]; no other citation style.\n\n${body.checklist}`,
        },
      ],
      signal,
    )
  ).trim();
  const title = `${template.report.title}: ${setup.target || projectId}`;
  const content = [
    `# ${title}`,
    "",
    `*From the template “${template.name}”, the deal room ${setup.folder}, ${new Date().toISOString().slice(0, 10)}.*`,
    "",
    summary,
    "",
    body.checklist,
    "",
    open.length ? `## Open points\n\n${open.map((q) => `- ${q}`).join("\n")}\n` : "",
    body.sections,
    "",
    sources.markdown(),
  ].join("\n");
  const prev = setup.reportDoc ? ctx.documents.resolve(setup.reportDoc) : null;
  let id: string;
  if (prev) {
    id = prev.document.id;
    const v = ctx.documents.addVersion(id, {
      content,
      author: "model",
      modelRef: setup.modelRef,
      parentVersionId: prev.version.id,
      note: "report from the template's steps",
    });
    ctx.documentChanged(id, v.id, content);
  } else {
    const d = ctx.documents.create({ title, type: "markdown", content, projectId, author: "model", modelRef: setup.modelRef });
    id = d.document.id;
    ctx.documentChanged(id, d.version.id, content);
  }
  store.update(projectId, { reportDoc: id });
  return id;
}

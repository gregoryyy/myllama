// Retrieval by handles (ROAD.md §3 M21): instead of putting whole documents into the prompt, the
// model gets their names and sizes and pulls what the current step needs: list_documents, outline,
// read_section, read_pages. Documents are library files (lib:<id>), the project's documents
// (doc:<file>) and this chat's attachments (att:<sha>). What a turn pulls is counted against a budget.
import { estimateTokens, type AttachmentRef, type RetrievalMode } from "@myllama/core";
import { selectPages, type BuiltIn, type ToolContext, type ToolResult } from "./tools.ts";

export const RETRIEVAL_TOOLS = ["list_documents", "outline", "read_section", "read_pages", "save_note", "search_scratch"];

/** Below this many tokens a document goes into the prompt whole in hybrid mode. */
export const HYBRID_INLINE = 2000;

export interface Section {
  /** 1-based, in reading order */
  n: number;
  level: number;
  title: string;
  /** character range in the text */
  start: number;
  end: number;
  tokens: number;
  pages?: [number, number];
}

/** The page a character offset falls on (from `<!-- page N -->` markers), or undefined. */
function pageAt(markers: Array<{ at: number; page: number }>, at: number): number | undefined {
  let p: number | undefined;
  for (const m of markers) {
    if (m.at > at) break;
    p = m.page;
  }
  return p;
}

/** A document's sections, by its markdown headings (none: one section, the whole text). */
export function outline(text: string): Section[] {
  const markers = [...text.matchAll(/<!-- page (\d+) -->/g)].map((m) => ({ at: m.index!, page: Number(m[1]) }));
  const heads = [...text.matchAll(/^(#{1,6})[ \t]+(.+?)[ \t#]*$/gm)].map((m) => ({ at: m.index!, level: m[1]!.length, title: m[2]!.trim() }));
  if (!heads.length || heads[0]!.at > 0) heads.unshift({ at: 0, level: 1, title: heads.length ? "(before the first heading)" : "(whole document)" });
  return heads
    .map((h, i) => {
      // a section runs to the next heading of the same or a higher level
      const next = heads.slice(i + 1).find((x) => x.level <= h.level);
      const end = next ? next.at : text.length;
      const first = pageAt(markers, h.at) ?? markers.find((m) => m.at >= h.at && m.at < end)?.page;
      // the last page with text on it (a page marker right before the next heading doesn't count)
      const body = text.slice(h.at, end).replace(/(\s*<!-- page \d+ -->\s*)+$/, "");
      const last = pageAt(markers, h.at + Math.max(0, body.length - 1));
      return {
        n: i + 1,
        level: h.level,
        title: h.title,
        start: h.at,
        end,
        tokens: estimateTokens(text.slice(h.at, end)),
        ...(first !== undefined && last !== undefined ? { pages: [first, last] as [number, number] } : {}),
      };
    })
    .filter((s) => s.end > s.start && text.slice(s.start, s.end).trim());
}

/** The outline as lines for the model. */
export function outlineText(sections: Section[]): string {
  return sections
    .map(
      (s) =>
        `${"  ".repeat(Math.max(0, s.level - 1))}§${s.n} ${s.title} · ≈${s.tokens.toLocaleString("en-US")} tokens${s.pages ? ` · p. ${s.pages[0]}${s.pages[1] !== s.pages[0] ? `–${s.pages[1]}` : ""}` : ""}`,
    )
    .join("\n");
}

/** A section by number ("§3", "3") or by its heading (exact, else the first that contains the words). */
export function findSection(sections: Section[], which: string): Section | undefined {
  const w = which.trim();
  // "§5": the 5th entry of the outline
  const pos = /^§\s*(\d+)$/.exec(w);
  if (pos) return sections.find((s) => s.n === Number(pos[1]));
  // "4", "4.2", "Section 4": a heading numbered that way ("4 Change of control"), else the 4th entry
  const num = /^(?:section|abschnitt|chapter|kapitel)?\s*(\d+(?:\.\d+)*)\.?$/i.exec(w);
  if (num) {
    const own = sections.find((s) => new RegExp(`^(?:§\\s*)?${num[1]!.replace(/\./g, "\\.")}(?:[.)\\s]|$)`).test(s.title));
    return own ?? sections.find((s) => s.n === Number(num[1]));
  }
  const lower = w.toLowerCase().replace(/^§\d+\s*/, "");
  return sections.find((s) => s.title.toLowerCase() === lower) ?? sections.find((s) => s.title.toLowerCase().includes(lower));
}

export interface DocRef {
  id: string;
  title: string;
  /** where it is: the library folder, "project documents", "attached" */
  where: string;
  tokens: number;
  pages?: number | null;
}

/** Where the documents come from for one chat turn. */
export interface DocSource {
  list(): DocRef[];
  text(id: string): string | null;
}

/** The per-turn reading budget: tokens pulled so far and the limit. */
export interface PullBudget {
  used: number;
  limit: number;
}

export interface RetrievalScope {
  mode: RetrievalMode;
  source: DocSource;
  budget: PullBudget;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const LIST_PAGE = 100;

/** Charge a read against the budget; an error result when it would go over. */
function charge(b: PullBudget, text: string, what: string): ToolResult | null {
  const t = estimateTokens(text);
  if (b.used + t > b.limit) {
    return {
      content: `The reading budget for this answer is used up (${b.used.toLocaleString("en-US")} of ${b.limit.toLocaleString("en-US")} tokens; ${what} would need ≈${t.toLocaleString("en-US")}). Answer with what you have read, read a smaller part, or tell the user what else you'd need.`,
      summary: `Reading budget used up (${what})`,
      isError: true,
    };
  }
  b.used += t;
  return null;
}

function scopeOf(ctx: ToolContext): RetrievalScope | null {
  return ctx.retrieval ?? null;
}

const pulled = (text: string) => estimateTokens(text);

/** The four retrieval tools. */
export function retrievalTools(): BuiltIn[] {
  return [
    {
      local: true,
      info: {
        name: "list_documents",
        title: "List documents",
        description: "The model lists the documents it can read from (library, project, attachments) with their sizes.",
      },
      def: {
        name: "list_documents",
        description:
          "List the documents you can read from: library files, the project's documents and this chat's attachments, with an id, size and pages. " +
          "Use a folder or words to narrow a long list. Then read only what you need with outline, read_section or read_pages.",
        parameters: {
          type: "object",
          properties: {
            folder: { type: "string", description: "only documents whose path starts with this" },
            query: { type: "string", description: "only documents whose name contains these words" },
            offset: { type: "number", description: "skip this many (for the next page of a long list)" },
          },
        },
      },
      async run(args, ctx) {
        const r = scopeOf(ctx);
        if (!r) return { content: "No documents to read from in this chat.", summary: "No documents", isError: true };
        const folder = str(args.folder).toLowerCase();
        const words = str(args.query).toLowerCase().split(/\s+/).filter(Boolean);
        const all = r.source
          .list()
          .filter(
            (d) =>
              (!folder || d.title.toLowerCase().startsWith(folder) || d.where.toLowerCase().startsWith(folder)) &&
              words.every((w) => `${d.where} ${d.title}`.toLowerCase().includes(w)),
          );
        const offset = Math.max(0, Math.floor(Number(args.offset) || 0));
        const page = all.slice(offset, offset + LIST_PAGE);
        const lines = page.map((d) => `${d.id}  ${d.title} · ${d.where} · ≈${d.tokens.toLocaleString("en-US")} tokens${d.pages ? ` · ${d.pages} pages` : ""}`);
        const more = all.length > offset + page.length ? `\n… ${all.length - offset - page.length} more (offset ${offset + page.length})` : "";
        return {
          content: lines.length
            ? `${all.length} document${all.length === 1 ? "" : "s"}${offset ? ` (from ${offset + 1})` : ""}:\n${lines.join("\n")}${more}`
            : "No documents match.",
          summary: `Listed ${all.length} document${all.length === 1 ? "" : "s"}${folder ? ` in ${folder}` : ""}${words.length ? ` matching “${words.join(" ")}”` : ""}`,
        };
      },
    },
    {
      local: true,
      info: { name: "outline", title: "Document outline", description: "The model reads a document's headings and sizes before reading parts of it." },
      def: {
        name: "outline",
        description: "A document's sections (its headings) with their sizes and pages. Use it to decide what to read with read_section or read_pages.",
        parameters: {
          type: "object",
          properties: { document: { type: "string", description: "the document's id from list_documents, e.g. lib:12" } },
          required: ["document"],
        },
      },
      async run(args, ctx) {
        const r = scopeOf(ctx);
        const id = str(args.document);
        const doc = r?.source.list().find((d) => d.id === id);
        const text = r && doc ? r.source.text(id) : null;
        if (!r || !doc || text === null) return { content: `No document ${id}. Use list_documents for the ids.`, summary: `No document ${id}`, isError: true };
        const o = outlineText(outline(text));
        return { content: `${doc.title} (${doc.where}, ≈${doc.tokens.toLocaleString("en-US")} tokens):\n${o}`, summary: `Outline of ${doc.title}` };
      },
    },
    {
      local: true,
      info: { name: "read_section", title: "Read a section", description: "The model reads one section of a document." },
      def: {
        name: "read_section",
        description:
          'Read one section of a document: "§3" is the third entry of its outline; "4" or a heading\'s words find the heading ("4 Change of control").',
        parameters: {
          type: "object",
          properties: {
            document: { type: "string", description: "the document's id, e.g. lib:12" },
            section: { type: "string", description: "§n or the heading" },
          },
          required: ["document", "section"],
        },
      },
      async run(args, ctx) {
        const r = scopeOf(ctx);
        const id = str(args.document);
        const doc = r?.source.list().find((d) => d.id === id);
        const text = r && doc ? r.source.text(id) : null;
        if (!r || !doc || text === null) return { content: `No document ${id}. Use list_documents for the ids.`, summary: `No document ${id}`, isError: true };
        const s = findSection(outline(text), str(args.section));
        if (!s)
          return {
            content: `No section “${str(args.section)}” in ${doc.title}. Its outline:\n${outlineText(outline(text))}`,
            summary: `${doc.title}: no section ${str(args.section)}`,
            isError: true,
          };
        const body = text.slice(s.start, s.end).trim();
        const over = charge(r.budget, body, `§${s.n} of ${doc.title}`);
        if (over) return over;
        return {
          content: `${doc.title}, §${s.n} ${s.title}${s.pages ? ` (p. ${s.pages[0]}–${s.pages[1]})` : ""}:\n\n${body}`,
          summary: `Read §${s.n} “${s.title}” of ${doc.title} · ≈${pulled(body).toLocaleString("en-US")} tokens`,
          pulled: pulled(body),
        };
      },
    },
    {
      local: true,
      info: { name: "read_pages", title: "Read pages", description: "The model reads pages of a document." },
      def: {
        name: "read_pages",
        description: 'Read pages of a document that has pages (a PDF): "3", "5-8" or "1,4".',
        parameters: {
          type: "object",
          properties: { document: { type: "string", description: "the document's id, e.g. lib:12" }, pages: { type: "string", description: "e.g. 5-8" } },
          required: ["document", "pages"],
        },
      },
      async run(args, ctx) {
        const r = scopeOf(ctx);
        const id = str(args.document);
        const doc = r?.source.list().find((d) => d.id === id);
        const text = r && doc ? r.source.text(id) : null;
        if (!r || !doc || text === null) return { content: `No document ${id}. Use list_documents for the ids.`, summary: `No document ${id}`, isError: true };
        const sel = selectPages(text, str(args.pages));
        if (!sel.text)
          return {
            content: `No such pages in ${doc.title}${doc.pages ? ` (it has ${doc.pages})` : " (it has no page numbers: use read_section)"}.`,
            summary: `${doc.title}: no pages ${str(args.pages)}`,
            isError: true,
          };
        const over = charge(r.budget, sel.text, `pages ${str(args.pages)} of ${doc.title}`);
        if (over) return over;
        return {
          content: `${doc.title}, pages ${str(args.pages)}:\n\n${sel.text}`,
          summary: `Read pages ${str(args.pages)} of ${doc.title} · ≈${pulled(sel.text).toLocaleString("en-US")} tokens`,
          pulled: pulled(sel.text),
        };
      },
    },
  ];
}

/** The note in the prompt that lists documents by handle (lazy and hybrid modes). */
export function handlesBlock(docs: DocRef[]): string | null {
  if (!docs.length) return null;
  const shown = docs.slice(0, 40);
  return [
    "# Documents you can read from",
    "These documents are not in this prompt. Read only what the question needs: outline(document) shows a document's sections, then read_section or read_pages; list_documents lists them all.",
    ...shown.map((d) => `- ${d.id}  ${d.title} · ${d.where} · ≈${d.tokens.toLocaleString("en-US")} tokens${d.pages ? ` · ${d.pages} pages` : ""}`),
    docs.length > shown.length ? `- … and ${docs.length - shown.length} more (list_documents)` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** The documents one chat turn can read: the library (when the chat uses it), the project's documents, the attachments. */
export function docSource(d: {
  library: {
    docList: () => Array<{ id: number; rel: string; root: string; pages: number | null; tokens: number }>;
    fileText: (id: number) => string | null;
    roots: () => Array<{ path: string; name?: string }>;
  } | null;
  projectDocs: Array<{ file: string; title: string; text: string }>;
  attachments: AttachmentRef[];
  attachmentText: (sha: string) => string | null;
  /** the chat's scratch store (read fresh each time: the model adds to it while answering) */
  scratch?: { docs: () => DocRef[]; text: (id: number) => string | null };
}): DocSource {
  let cache: DocRef[] | null = null;
  const rootName = (root: string) => d.library?.roots().find((r) => r.path === root)?.name ?? root.split("/").filter(Boolean).pop() ?? root;
  return {
    list() {
      cache ??= [
        ...attachmentDocs(d.attachments, d.attachmentText),
        ...d.projectDocs.map((p) => ({ id: `doc:${p.file}`, title: p.title, where: "project documents", tokens: estimateTokens(p.text) })),
        ...(d.library?.docList() ?? []).map((f) => ({
          id: `lib:${f.id}`,
          title: f.rel,
          where: `library · ${rootName(f.root)}`,
          tokens: f.tokens,
          pages: f.pages,
        })),
      ];
      return [...cache, ...(d.scratch?.docs() ?? [])];
    },
    text(id) {
      if (id.startsWith("scratch:")) return d.scratch?.text(Number(id.slice(8))) ?? null;
      if (id.startsWith("lib:")) return d.library?.fileText(Number(id.slice(4))) ?? null;
      if (id.startsWith("doc:")) return d.projectDocs.find((p) => `doc:${p.file}` === id)?.text ?? null;
      if (id.startsWith("att:")) {
        const a = d.attachments.find((x) => `att:${x.sha.slice(0, 12)}` === id);
        return a ? d.attachmentText(a.sha) : null;
      }
      return null;
    },
  };
}

/** Attachments of a chat as documents. */
export function attachmentDocs(atts: AttachmentRef[], text: (sha: string) => string | null): DocRef[] {
  return atts
    .filter((a) => a.kind === "document")
    .map((a) => ({ id: `att:${a.sha.slice(0, 12)}`, title: a.name, where: "attached", tokens: estimateTokens(text(a.sha) ?? ""), pages: a.pages ?? null }));
}

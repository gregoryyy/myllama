// A wiki page's text (ROAD.md M44): the prompt that asks a model for new paragraphs about one thing
// from excerpts of its sources, the reply read back, and the page they are added to. The model only
// ever adds paragraphs, each citing excerpts as footnotes; what the page already says (yours or an
// earlier update) is left as it is, so your edits survive every update.
import { firstJson } from "@myllama/common/jsonReply";

/** An excerpt offered to the model, numbered from 1 in the prompt. */
export interface Excerpt {
  /** where it was found: "report.pdf, p. 3", a chat or a document */
  title: string;
  url: string;
  quote: string;
}

export interface Paragraph {
  /** the section it goes in; "" for the page's opening */
  section: string;
  /** the text with [n] markers for the excerpts it rests on */
  text: string;
}

const PAGE_MAX = 6000;
const PARA_MAX = 1500;
const QUOTE_MAX = 240;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * A quote cut to whole sentences where it was cut off ("…"), else to whole words, so a model never
 * reads half a name ("Elb…") and guesses the rest.
 */
export function wholeSentences(q: string): string {
  // Markdown heading marks and emphasis aren't part of what a source says
  let s = q
    .replace(/(^|\s)#{1,6}\s/g, "$1")
    .replace(/[*_]{2,}/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (s.startsWith("…")) {
    const body = s.slice(1);
    const end = body.search(/[.!?]\s/);
    s = end >= 0 && end < body.length / 2 ? body.slice(end + 2) : body.replace(/^\S*\s/, "");
  }
  if (s.endsWith("…")) {
    const body = s.slice(0, -1);
    const ends = [...body.matchAll(/[.!?](?=\s|$)/g)].map((m) => m.index!);
    const last = ends.at(-1);
    s = last !== undefined && last > body.length / 2 ? body.slice(0, last + 1) : `${body.replace(/\s\S*$/, "")} …`;
  }
  return s.trim();
}

/** The prompt: what the graph knows about the thing, the page so far (if any), the new excerpts. */
export function wikiPrompt(
  e: { label: string; type: string; aliases: string[]; description: string | null },
  page: string | null,
  excerpts: Excerpt[],
  relations: string[],
): string {
  const facts = [
    `Name: ${e.label}`,
    `Type: ${e.type}`,
    e.aliases.length ? `Also called: ${e.aliases.join(", ")}` : "",
    e.description ? `Description: ${e.description}` : "",
    relations.length ? `Relations:\n${relations.map((r) => `- ${r}`).join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const list = excerpts.map((x, i) => `[${i + 1}] (${x.title}) ${clip(oneLine(x.quote), 600)}`).join("\n");
  const task = page
    ? [
        "Here is the page as it is now. Add only what the excerpts say that the page doesn't say yet; never repeat or reword what is there.",
        'If the excerpts add nothing new, answer {"paragraphs":[]}.',
        "",
        "The page now:",
        clip(page, PAGE_MAX),
      ].join("\n")
    : "The page doesn't exist yet: write its first paragraphs, starting with one that says what the thing is.";
  return [
    `You keep a wiki page about one thing in a knowledge graph: ${e.label}.`,
    `Write plain, factual Markdown paragraphs about ${e.label} from the excerpts below and nothing else: no knowledge of your own, no guesses.`,
    `Use every fact the excerpts give about ${e.label} (what it is, who and what it is connected to, dates, amounts, places), in paragraphs of two to four sentences.`,
    "End every sentence with the numbers of the one or two excerpts that say it, like [2] or [1][3]. A paragraph without one is dropped.",
    "Don't write filler such as \"X is a person\" or what the excerpts don't say.",
    'Put each paragraph in a section: "" for the opening, else a short heading (History, People, Funding, …); reuse a heading the page has when it fits.',
    "",
    "What the graph knows:",
    facts,
    "",
    task,
    "",
    "Excerpts:",
    list,
    "",
    'Answer with JSON only: {"paragraphs":[{"section":"","text":"… [1]"}]}',
  ].join("\n");
}

/** The paragraphs of a reply that cite at least one of the `n` excerpts (headings and footnote marks taken out). */
export function parseParagraphs(reply: string, n: number): Paragraph[] {
  const got = firstJson(reply, (v) => (v && typeof v === "object" && "paragraphs" in v ? (v as { paragraphs: unknown }) : undefined));
  const list = Array.isArray(got?.paragraphs) ? got.paragraphs : [];
  return list.flatMap((p: unknown) => {
    const o = (p ?? {}) as Record<string, unknown>;
    const text =
      typeof o.text === "string"
        ? o.text
            .replace(/\[\^/g, "[")
            .replace(/^#+\s*/gm, "")
            .trim()
        : "";
    const section = typeof o.section === "string" ? oneLine(o.section.replace(/^#+\s*/, "")).slice(0, 60) : "";
    if (!text || text.length > PARA_MAX) return [];
    const cites = [...text.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
    if (!cites.some((c) => c >= 1 && c <= n)) return [];
    return [{ section: /^(overview|introduction|summary)$/i.test(section) ? "" : section, text }];
  });
}

const isNote = (line: string) => /^\[\^\d+\]:/.test(line);

/** The footnote numbers a page uses. */
function usedNotes(page: string): number {
  return Math.max(0, ...[...page.matchAll(/\[\^(\d+)\]/g)].map((m) => Number(m[1])));
}

/**
 * The paragraphs' [n] markers as footnotes numbered after the page's own, and the footnotes they
 * need (each excerpt once, in the order first cited). Markers for excerpts that don't exist are dropped.
 */
function footnotes(paras: Paragraph[], excerpts: Excerpt[], from: number): { paras: Paragraph[]; notes: string[] } {
  const num = new Map<number, number>();
  const notes: string[] = [];
  const out = paras.map((p) => ({
    ...p,
    text: p.text
      .replace(/\[(\d+)\]/g, (_, d: string) => {
        const i = Number(d);
        const x = excerpts[i - 1];
        if (!x) return "";
        let k = num.get(i);
        if (k === undefined) {
          k = from + num.size + 1;
          num.set(i, k);
          notes.push(`[^${k}]: [${x.title}](${x.url}) “${clip(oneLine(x.quote), QUOTE_MAX)}”`);
        }
        return `[^${k}]`;
      })
      .replace(/[ \t]+(\[\^)/g, "$1"),
  }));
  return { paras: out, notes };
}

/** A new page: the title, the type and other names, the paragraphs by section, the footnotes. */
export function newPage(e: { label: string; type: string; aliases: string[] }, paras: Paragraph[], excerpts: Excerpt[]): string {
  const head = `# ${e.label}\n\n*${e.type}*${e.aliases.length ? ` · also: ${e.aliases.join(", ")}` : ""}\n`;
  return addToPage(head, paras, excerpts);
}

/** Where a section's text ends: before the next heading of level 1–2, then back over blank lines. */
function sectionEnd(lines: string[], from: number): number {
  let i = from;
  while (i < lines.length && !/^#{1,2}\s/.test(lines[i]!)) i++;
  while (i > from && !lines[i - 1]!.trim()) i--;
  return i;
}

const heading = (l: string) =>
  /^##\s/.test(l)
    ? l
        .replace(/^##\s+/, "")
        .trim()
        .toLowerCase()
    : null;

/** Add paragraphs (and their footnotes) to a page without changing a line of what's there. */
export function addToPage(page: string, paras: Paragraph[], excerpts: Excerpt[]): string {
  const { paras: ps, notes } = footnotes(paras, excerpts, usedNotes(page));
  const all = page.replace(/\s+$/, "").split("\n");
  // the footnotes (and whatever follows them) stay at the end as they are
  const n = all.findIndex(isNote);
  const lines = n < 0 ? all : all.slice(0, n);
  const tail = n < 0 ? [] : all.slice(n);
  while (lines.length && !lines.at(-1)!.trim()) lines.pop();
  for (const p of ps) {
    const at = p.section ? lines.findIndex((l) => heading(l) === p.section.toLowerCase()) : -1;
    if (at >= 0) lines.splice(sectionEnd(lines, at + 1), 0, "", p.text);
    // the opening: after the title block and what opens the page, before the first section
    else if (!p.section) lines.splice(sectionEnd(lines, 1), 0, "", p.text);
    else lines.push("", `## ${p.section}`, "", p.text);
  }
  const end = [...tail, ...notes];
  return `${lines.join("\n")}\n${end.length ? `\n${end.join("\n")}\n` : ""}`;
}

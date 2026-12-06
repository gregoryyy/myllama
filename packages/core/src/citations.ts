// Citation markers in answers ([3], [1][4], [1, 4], [2–5]) checked against the answer's numbered sources.
// Deterministic: no model involved. Used by the renderer (links, warnings) and the claim check.

export interface CitationMarker {
  /** offsets in the original text */
  start: number;
  end: number;
  raw: string;
  /** cited source numbers (1-based), ranges expanded */
  numbers: number[];
}

export interface CitationReport {
  markers: CitationMarker[];
  /** valid source numbers cited at least once, ascending */
  cited: number[];
  /** numbers cited that have no source, ascending */
  invalid: number[];
  /** sources never cited, ascending */
  uncited: number[];
}

export interface CitedClaim {
  /** the sentence, with markers and markdown emphasis removed */
  claim: string;
  /** valid source numbers cited for it */
  numbers: number[];
  start: number;
  end: number;
}

/** Replace fenced code blocks and inline code with spaces (same length), so offsets stay valid. */
export function maskCode(text: string): string {
  let out = text.replace(/^( {0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\1?\2[^\n]*$|(?![\s\S]))/gm, (m) => m.replace(/[^\n]/g, " "));
  out = out.replace(/(`+)[^`\n]*?\1/g, (m) => " ".repeat(m.length));
  return out;
}

const MARKER = /\[(\d{1,3}(?:\s*[,–—-]\s*\d{1,3})*)\]/g;

function expand(inner: string): number[] | null {
  const nums: number[] = [];
  for (const part of inner.split(/\s*,\s*/)) {
    const [a, b] = part.split(/\s*[–—-]\s*/).map(Number) as [number, number | undefined];
    if (b === undefined) nums.push(a);
    else if (b >= a && b - a < 50) for (let k = a; k <= b; k++) nums.push(k);
    else return null; // "[2020-2019]", "[1-500]": not a citation
  }
  return nums;
}

/** Find citation markers outside code, links and reference definitions. */
export function findCitations(text: string): CitationMarker[] {
  const masked = maskCode(text);
  const out: CitationMarker[] = [];
  for (const m of masked.matchAll(MARKER)) {
    const start = m.index!;
    const end = start + m[0].length;
    const before = masked[start - 1];
    const after = masked[end];
    if (after === "(") continue; // [1](url): a markdown link
    if (before === "!") continue; // image
    // [1]: url at line start: a reference definition
    if (after === ":" && /(^|\n)\s{0,3}$/.test(masked.slice(Math.max(0, start - 4), start))) continue;
    // "[text][1]" is a reference-style link, but "[1][2]" chains citations
    if (before === "]" && out.at(-1)?.end !== start) continue;
    const numbers = expand(m[1]!);
    if (!numbers) continue;
    out.push({ start, end, raw: text.slice(start, end), numbers });
  }
  return out;
}

/** Which sources are cited, which markers point nowhere, which sources go unused. */
export function checkCitations(text: string, sourceCount: number): CitationReport {
  if (sourceCount <= 0) return { markers: [], cited: [], invalid: [], uncited: [] };
  const markers = findCitations(text);
  const cited = new Set<number>();
  const invalid = new Set<number>();
  for (const m of markers) for (const n of m.numbers) (n >= 1 && n <= sourceCount ? cited : invalid).add(n);
  const uncited: number[] = [];
  for (let n = 1; n <= sourceCount; n++) if (!cited.has(n)) uncited.push(n);
  const asc = (s: Set<number>) => [...s].sort((a, b) => a - b);
  return { markers, cited: asc(cited), invalid: asc(invalid), uncited };
}

function plain(s: string): string {
  return s
    .replace(MARKER, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1") // links → their text
    .replace(/(\*\*|__|\*|_|`)/g, "")
    .replace(/^\s*(?:[-*+]|\d+[.)]|#{1,6}|>)\s+/, "") // list bullets, headings, quotes
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1") // "France [1]." → "France."
    .trim();
}

/**
 * The sentences that cite sources, with the source numbers each cites. A marker right after a sentence
 * end ("…is true. [2]") belongs to that sentence.
 */
export function citedClaims(text: string, sourceCount: number): CitedClaim[] {
  const markers = findCitations(text).map((m) => ({ ...m, numbers: m.numbers.filter((n) => n >= 1 && n <= sourceCount) }));
  if (!markers.length) return [];
  const masked = maskCode(text);

  // sentence spans: split at line breaks and at . ! ? followed by whitespace
  const spans: Array<{ start: number; end: number }> = [];
  let s = 0;
  const boundary = /\n|[.!?](?=\s)/g;
  for (const b of masked.matchAll(boundary)) {
    const e = b.index! + (b[0] === "\n" ? 0 : 1);
    if (e > s) spans.push({ start: s, end: e });
    s = b.index! + 1;
  }
  if (s < masked.length) spans.push({ start: s, end: masked.length });

  const claims = new Map<number, CitedClaim>();
  for (const m of markers) {
    if (!m.numbers.length) continue;
    let i = spans.findIndex((sp) => m.start >= sp.start && m.start < sp.end);
    if (i < 0) continue;
    // marker opening a span ("Foo is bar. [1]") or alone on its line: attach to the previous sentence
    const lead = masked.slice(spans[i]!.start, m.start);
    if (!lead.trim() && i > 0 && !masked.slice(spans[i - 1]!.end, spans[i]!.start).includes("\n\n")) i -= 1;
    const span = spans[i]!;
    const existing = claims.get(i);
    if (existing) {
      existing.numbers = [...new Set([...existing.numbers, ...m.numbers])].sort((a, b) => a - b);
      existing.end = Math.max(existing.end, m.end);
      continue;
    }
    const claim = plain(text.slice(span.start, Math.max(span.end, m.end)));
    if (claim.length < 3) continue;
    claims.set(i, { claim, numbers: [...new Set(m.numbers)].sort((a, b) => a - b), start: span.start, end: Math.max(span.end, m.end) });
  }
  return [...claims.values()].sort((a, b) => a.start - b.start);
}

// ---------- which list do the numbers refer to? ----------

export interface SourceRef {
  title: string;
  url: string;
  snippet: string;
}

export interface CitationBasis {
  /** the list [n] refers to */
  sources: SourceRef[];
  /** the answer up to its own reference list (the whole answer when it has none) */
  body: string;
  /** offset where the answer's own reference list starts, if it has one */
  listStart: number | null;
  /** true when the numbers refer to a list the answer wrote itself */
  fromAnswer: boolean;
}

const LIST_LINE = /^[ \t]*(?:[-*+][ \t]+)?(?:\[(\d{1,3})\]|(\d{1,3})[.)])[ \t]+(.+)$/;

function parseRefLine(rest: string): { title: string; url: string } | null {
  const md = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/.exec(rest);
  if (md) return { title: md[1]!.trim(), url: md[2]! };
  const bare = /<?(https?:\/\/[^\s>)]+)>?/.exec(rest);
  if (!bare) return null;
  const url = bare[1]!.replace(/[.,;]+$/, "");
  const title = rest
    .replace(bare[0], "")
    .replace(/[*_`"“”]/g, "")
    .replace(/[\s:–—-]+$|^[\s:–—-]+/g, "")
    .trim();
  return { title: title || url, url };
}

/**
 * The answer's own numbered reference list ("1. [Title](url)", "[1] Title — url"), if it ends with one.
 * Numbers must run 1, 2, 3… and every entry must have a URL.
 */
export function findReferenceList(text: string): { start: number; entries: Array<{ title: string; url: string }> } | null {
  const masked = maskCode(text);
  const lines: Array<{ start: number; text: string }> = [];
  let pos = 0;
  for (const line of masked.split("\n")) {
    lines.push({ start: pos, text: line });
    pos += line.length + 1;
  }
  // walk up from the end: skip trailing blank lines, collect the last run of reference lines
  let i = lines.length - 1;
  while (i >= 0 && !lines[i]!.text.trim()) i--;
  const run: Array<{ n: number; start: number; ref: { title: string; url: string } }> = [];
  for (; i >= 0; i--) {
    const l = lines[i]!;
    if (!l.text.trim()) {
      if (run.length) continue; // blank lines between entries
      break;
    }
    const m = LIST_LINE.exec(l.text);
    const ref = m ? parseRefLine(text.slice(l.start, l.start + l.text.length).replace(LIST_LINE, "$3")) : null;
    if (!m || !ref) break;
    run.unshift({ n: Number(m[1] ?? m[2]), start: l.start, ref });
  }
  if (!run.length || !run.every((r, k) => r.n === k + 1)) return null;
  // a heading like "Sources:" right above the list belongs to it
  let start = run[0]!.start;
  for (let j = i; j >= 0; j--) {
    const t = lines[j]!.text.trim();
    if (!t) continue;
    if (/^(#{1,6}\s*)?(\*\*)?(sources|references|citations|quellen)(\*\*)?:?(\*\*)?$/i.test(t)) start = lines[j]!.start;
    break;
  }
  return { start, entries: run.map((r) => r.ref) };
}

function sameUrl(a: string, b: string): boolean {
  const norm = (u: string) =>
    u
      .replace(/^https?:\/\/(www\.)?/, "")
      .replace(/[/#?]+$/, "")
      .toLowerCase();
  return norm(a) === norm(b);
}

/**
 * Decide which list the answer's [n] markers refer to. When the answer ends with its own numbered
 * reference list, its numbers refer to that list (models with their own search often write one, numbered
 * differently from the stored results); otherwise to the stored sources.
 */
export function citationBasis(text: string, stored: SourceRef[]): CitationBasis {
  const list = findReferenceList(text);
  if (list) {
    const body = text.slice(0, list.start);
    const maxCited = Math.max(0, ...findCitations(body).flatMap((m) => m.numbers));
    // only trust the list if it can explain the citations
    if (maxCited > 0 && maxCited <= list.entries.length) {
      return {
        sources: list.entries.map((e) => ({ ...e, snippet: stored.find((s) => sameUrl(s.url, e.url))?.snippet ?? "" })),
        body,
        listStart: list.start,
        fromAnswer: true,
      };
    }
  }
  return { sources: stored, body: text, listStart: null, fromAnswer: false };
}

// ---------- claim check results (stored with the answer) ----------

export type ClaimVerdict = "supported" | "partial" | "unsupported" | "unclear";

export interface ClaimCheck {
  claim: string;
  source: number;
  verdict: ClaimVerdict;
  /** evidence quoted from the source; only kept when it was found in the source text */
  quote?: string;
  note?: string;
}

export interface CitationCheckResult {
  status: "running" | "done" | "error";
  modelRef?: string;
  checkedAt: string;
  claims: ClaimCheck[];
  /** sources that couldn't be read (checked against their search snippet instead) */
  unreadable: number[];
  /** "answer": the numbers referred to the answer's own reference list; "search": to the stored results */
  basis?: "answer" | "search";
  error?: string;
}

/** Normalize text for quote matching: case, whitespace, quotes and dashes. */
export function normalizeForMatch(s: string): string {
  return s
    .toLowerCase()
    .replace(/[“”„‟"]/g, '"')
    .replace(/[‘’‚‛']/g, "'")
    .replace(/[–—‐-]/g, "-")
    .replace(/…/g, "...")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when `quote` occurs in `source` (normalized), allowing "..." elisions between fragments. */
export function quoteInSource(quote: string, source: string): boolean {
  const src = normalizeForMatch(source);
  const parts = normalizeForMatch(quote)
    .replace(/^"|"$/g, "")
    .split(/\s*\.\.\.\s*/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 4);
  if (!parts.length) return false;
  let from = 0;
  for (const p of parts) {
    const i = src.indexOf(p, from);
    if (i < 0) return false;
    from = i + p.length;
  }
  return true;
}

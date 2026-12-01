// Web pages to Markdown (DESIGN.md §6): a pipeline of steps like the file pipeline (§4):
//   fetch → detect (HTML, PDF/Office, text) → extract → clean → cut
// HTML is extracted by the Python worker's trafilatura when it is ready, else by Readability on
// linkedom (a page is read while an answer waits, so it never waits for the worker to start), and
// as a last resort by plain HTML-to-text. PDF and Office pages go to the file pipeline.
// URLs come from search results, i.e. from the web, so fetching is locked down: public http(s) only,
// default ports, no credentials, no private/loopback/link-local addresses (no reaching into the LAN or
// this machine), redirects re-checked, size and time limits.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";

/** HTML and text pages; documents (PDF, Office) may be larger. */
const MAX_BYTES = 2_000_000;
const MAX_DOC_BYTES = 20_000_000;
/** Below this, an extractor's result is taken as a miss and the next one tries. */
const MIN_TEXT = 200;
const MAX_REDIRECTS = 3;

/** True for addresses that must never be fetched from search results. */
export function isPrivateAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split(".").map(Number) as [number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) || // CGNAT
      (a === 169 && b === 254) || // link-local, cloud metadata
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224 // multicast, reserved
    );
  }
  if (v === 6) {
    const x = ip.toLowerCase();
    if (x === "::" || x === "::1") return true;
    if (x.startsWith("::ffff:")) return isPrivateAddress(x.slice(7));
    return /^(fc|fd|fe[89ab])/.test(x); // unique-local, link-local
  }
  return true; // not an IP: caller resolves first
}

export async function checkUrl(raw: string, resolve: (host: string) => Promise<string[]> = defaultResolve): Promise<URL> {
  const url = new URL(raw);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("only http(s) pages");
  if (url.username || url.password) throw new Error("URLs with credentials are not fetched");
  if (url.port && url.port !== "80" && url.port !== "443") throw new Error("non-standard port");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) throw new Error("local host");
  const addrs = isIP(host) ? [host] : await resolve(host);
  if (!addrs.length || addrs.some(isPrivateAddress)) throw new Error("private address");
  return url;
}

async function defaultResolve(host: string): Promise<string[]> {
  return (await lookup(host, { all: true })).map((a) => a.address);
}

/** HTML to plain text: drop scripts/styles/nav chrome, keep headings and paragraphs as lines. */
export function htmlToText(html: string): { title: string; text: string } {
  const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").replace(/\s+/g, " ").trim();
  let body = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html;
  body = body
    .replace(/<(script|style|noscript|svg|nav|footer|header|form|iframe|template)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\/(p|div|li|h[1-6]|tr|br|section|article|blockquote|pre)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  const text = decodeEntities(body)
    .split("\n")
    .map((l) => l.replace(/[ \t ]+/g, " ").trim())
    .filter((l) => l.length > 0)
    .join("\n");
  return { title: decodeEntities(title), text };
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCodePoint(Number(n)));
}

/** A page on its way through the pipeline. */
export interface PageDoc {
  url: string;
  kind: "html" | "document" | "text";
  contentType: string;
  /** the fetched body (HTML or text as a string; documents as bytes) */
  body: string | Uint8Array;
  title: string;
  markdown: string;
  /** the page's date, when an extractor found one */
  date: string | null;
  /** which steps changed it, e.g. ["trafilatura 2.4.0", "clean"] */
  steps: string[];
}

/** What extracts pages besides the built-in steps (the server wires these to the worker and the file pipeline). */
export interface PageExtractors {
  /** HTML → Markdown by the worker (trafilatura); null when the worker isn't ready */
  html?: (html: string, url: string, signal: AbortSignal) => Promise<{ markdown: string; title: string | null; date?: string | null; extractor: string } | null>;
  /** a PDF or Office file → Markdown by the file pipeline */
  file?: (bytes: Uint8Array, name: string, mime: string, signal: AbortSignal) => Promise<{ markdown: string; title: string | null; extractor: string }>;
}

export interface FetchPageOptions {
  signal?: AbortSignal;
  maxChars?: number;
  fetch?: typeof fetch;
  resolve?: (host: string) => Promise<string[]>;
  extractors?: PageExtractors;
}

/** Office and PDF types the file pipeline reads, with the file name extension it goes by. */
const DOCUMENT_TYPES: Record<string, string> = {
  "application/pdf": ".pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
};

/** What kind of page a content type is, or null when it isn't one we read. */
export function pageKind(contentType: string): PageDoc["kind"] | null {
  const t = contentType.split(";")[0]!.trim().toLowerCase();
  if (t === "text/html" || t === "application/xhtml+xml") return "html";
  if (DOCUMENT_TYPES[t]) return "document";
  if (t.startsWith("text/") || t === "application/json" || t === "application/xml") return "text";
  return null;
}

const turndown = new TurndownService({ headingStyle: "atx", bulletListMarker: "-", codeBlockStyle: "fenced" });
turndown.remove(["script", "style", "noscript", "iframe", "form", "button"]);
// keep tables readable: rows as Markdown table rows
turndown.addRule("tableCell", { filter: ["th", "td"], replacement: (content) => ` ${content.replace(/\n+/g, " ").trim()} |` });
turndown.addRule("tableRow", {
  filter: "tr",
  replacement: (content, node) => {
    const row = `|${content}\n`;
    // the header separator goes under the table's first row only (not under each tbody's)
    let table = (node as unknown as { parentNode: unknown }).parentNode as { nodeName?: string; parentNode?: unknown; querySelector?: (s: string) => unknown } | null;
    while (table && table.nodeName !== "TABLE") table = (table.parentNode as typeof table) ?? null;
    const first = table?.querySelector?.("tr") === node;
    const cells = (content.match(/\|/g) ?? []).length;
    return first ? `\n${row}|${" --- |".repeat(cells)}\n` : row;
  },
});
// one table, not one per section
turndown.addRule("tableSection", { filter: ["thead", "tbody", "tfoot"], replacement: (content) => content });
turndown.addRule("table", { filter: "table", replacement: (content) => `\n\n${content.replace(/\n{2,}/g, "\n").trim()}\n\n` });
turndown.addRule("image", { filter: "img", replacement: () => "" });
// code as it reads: highlighted spans, toggles and copy buttons inside <pre> don't matter
turndown.addRule("pre", {
  filter: "pre",
  replacement: (_content, node) => `\n\n\`\`\`\n${((node as unknown as { textContent: string }).textContent ?? "").replace(/\n+$/, "")}\n\`\`\`\n\n`,
});
turndown.addRule("link", { filter: "a", replacement: (content) => content });

/** The page's main text with Readability (Firefox Reader View) on linkedom, as Markdown; null when it finds none. */
export function readabilityMarkdown(html: string, url: string): { title: string; markdown: string } | null {
  const { document } = parseHTML(html);
  try {
    // relative links and images don't matter: links are kept as text only
    (document as unknown as { documentURI?: string }).documentURI ??= url;
  } catch {
    // read-only in some DOMs
  }
  const article = new Readability(document as unknown as ConstructorParameters<typeof Readability>[0], { charThreshold: 200 }).parse();
  if (!article?.content) return null;
  // turndown pads list markers ("-   item"); one space reads better and costs fewer tokens
  const markdown = turndown
    .turndown(article.content)
    .replace(/^(\s*)([-*]|\d+\.)\s{2,}/gm, "$1$2 ")
    .trim();
  return markdown ? { title: (article.title ?? "").trim(), markdown } : null;
}

// ---------- the steps

export type PageStep = (doc: PageDoc, o: { extractors: PageExtractors; signal: AbortSignal }) => Promise<PageDoc>;

/** HTML: the worker's trafilatura, else Readability, else plain HTML-to-text; the first with enough text wins. */
export const extractHtml: PageStep = async (doc, { extractors, signal }) => {
  if (doc.kind !== "html") return doc;
  const html = doc.body as string;
  const fallbackTitle = htmlToText(html).title;
  const worker = await extractors.html?.(html, doc.url, signal).catch(() => null);
  if (worker && worker.markdown.length >= MIN_TEXT)
    return { ...doc, markdown: worker.markdown, title: worker.title || fallbackTitle, date: worker.date ?? null, steps: [...doc.steps, worker.extractor] };
  let r: { title: string; markdown: string } | null = null;
  try {
    r = readabilityMarkdown(html, doc.url);
  } catch {
    r = null;
  }
  if (r && r.markdown.length >= MIN_TEXT) return { ...doc, markdown: r.markdown, title: r.title || fallbackTitle, steps: [...doc.steps, "readability"] };
  const plain = htmlToText(html);
  return { ...doc, markdown: plain.text, title: plain.title, steps: [...doc.steps, "html-to-text"] };
};

/** PDF and Office: the file pipeline (the worker's pdfplumber or markitdown, else its fallbacks). */
export const extractDocument: PageStep = async (doc, { extractors, signal }) => {
  if (doc.kind !== "document") return doc;
  if (!extractors.file) throw new Error(`can't read ${doc.contentType.split(";")[0]} pages here`);
  const type = doc.contentType.split(";")[0]!.trim().toLowerCase();
  // the page's own name, without an extension of the kinds we read ("1706.03762" keeps its dot)
  const base = decodeURIComponent(new URL(doc.url).pathname.split("/").pop() || "page").replace(/\.(pdf|docx|pptx|xlsx)$/i, "");
  const name = `${base}${DOCUMENT_TYPES[type]}`;
  const r = await extractors.file(doc.body as Uint8Array, name, type, signal);
  return { ...doc, markdown: r.markdown, title: r.title ?? name, steps: [...doc.steps, r.extractor] };
};

/** Plain text, JSON and XML pages as they are. */
export const extractText: PageStep = async (doc) => (doc.kind === "text" ? { ...doc, markdown: doc.body as string, steps: [...doc.steps, "text"] } : doc);

/** Lines that are page furniture, not content. */
const BOILERPLATE = [
  /^(accept|reject|manage)( all)? cookies?\b/i,
  /\bwe use cookies\b/i,
  /^(skip to (main )?content|jump to navigation|back to top)$/i,
  /^(share|tweet|pin it|email|print)( (this|on \w+))?$/i,
  /^(sign in|log in|register|subscribe( now)?|sign up)( to [\w ]+)?$/i,
  /^(advertisement|sponsored( content)?|related (articles|posts))$/i,
  /^(©|copyright)\s.{0,80}(all rights reserved)?\.?$/i,
];

/** Drop page furniture, lines repeated through the page and footnote markers; collapse blank lines. */
export const clean: PageStep = async (doc) => {
  const seen = new Set<string>();
  let dropped = 0;
  // a page's own footnote markers ("<sup>[1]</sup>", "\[2\]", "[citation needed]") would read as our citations
  const unmarked = doc.markdown
    .replace(/<sup>[^<]{0,40}<\/sup>/gi, "")
    .replace(/\\\[(\d{1,3}|[a-z]|citation needed|note \d+|edit)\\\]/gi, "");
  let code = false;
  const lines = unmarked.split("\n").filter((line) => {
    const l = line.trim();
    // code blocks stay as they are
    if (l.startsWith("```")) return ((code = !code), true);
    if (code || !l) return true;
    if (l.length < 120 && BOILERPLATE.some((re) => re.test(l))) return (dropped++, false);
    // a short line seen before (a repeated menu, "Read more") goes; headings and table rows stay
    if (l.length < 80 && !/^(#|\|)/.test(l) && seen.has(l)) return (dropped++, false);
    seen.add(l);
    return true;
  });
  const markdown = lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { ...doc, markdown, steps: dropped ? [...doc.steps, `clean (${dropped} lines)`] : doc.steps };
};

/** The steps after fetching, in order; each leaves a page it doesn't handle as it is. */
export const PAGE_STEPS: PageStep[] = [extractHtml, extractDocument, extractText, clean];

/** Cut at a paragraph (or line) boundary near the limit. */
export function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  // a paragraph break near the end, else a line break, else the limit itself
  const para = head.lastIndexOf("\n\n");
  const at = para > max * 0.6 ? para : head.lastIndexOf("\n");
  return `${(at > max * 0.6 ? head.slice(0, at) : head).trimEnd()}\n…`;
}

/** Fetch a public page and return its main text as Markdown (cut). Throws on anything unsafe or unusable. */
export async function fetchPageText(
  raw: string,
  opts: FetchPageOptions = {},
): Promise<{ url: string; title: string; text: string; date: string | null; extractor: string }> {
  const f = opts.fetch ?? fetch;
  const signal = AbortSignal.any([opts.signal ?? new AbortController().signal, AbortSignal.timeout(20_000)]);
  let url = await checkUrl(raw, opts.resolve);
  for (let hop = 0; ; hop++) {
    const res = await f(url, {
      redirect: "manual",
      signal,
      headers: {
        "user-agent": "Mozilla/5.0 (myllama research)",
        accept: "text/html,application/xhtml+xml,text/plain;q=0.9,application/pdf;q=0.8,*/*;q=0.1",
      },
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      if (hop >= MAX_REDIRECTS) throw new Error("too many redirects");
      url = await checkUrl(new URL(res.headers.get("location")!, url).href, opts.resolve);
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const contentType = res.headers.get("content-type") ?? "";
    const kind = pageKind(contentType);
    if (!kind) throw new Error(`not a page myllama reads (${contentType.split(";")[0] || "unknown type"})`);
    const bytes = await readCapped(res, kind === "document" ? MAX_DOC_BYTES : MAX_BYTES);
    let doc: PageDoc = {
      url: url.href,
      kind,
      contentType,
      body: kind === "document" ? bytes : new TextDecoder().decode(bytes),
      title: "",
      markdown: "",
      date: null,
      steps: [],
    };
    for (const step of PAGE_STEPS) doc = await step(doc, { extractors: opts.extractors ?? {}, signal });
    if (!doc.markdown.trim()) throw new Error("no readable text on the page");
    return { url: doc.url, title: doc.title, text: cut(doc.markdown, opts.maxChars ?? 8000), date: doc.date, extractor: doc.steps.join(" → ") };
  }
}

async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      break;
    }
    chunks.push(value);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

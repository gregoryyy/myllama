// Fetch a web page found by search and reduce it to readable text (deep research, DESIGN.md §5.3).
// URLs come from search results, i.e. from the web, so fetching is locked down: public http(s) only,
// default ports, no credentials, no private/loopback/link-local addresses (no reaching into the LAN or
// this machine), redirects re-checked, size and time limits.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const MAX_BYTES = 2_000_000;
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

export interface FetchPageOptions {
  signal?: AbortSignal;
  maxChars?: number;
  fetch?: typeof fetch;
  resolve?: (host: string) => Promise<string[]>;
}

/** Fetch a public page and return its readable text (truncated). Throws on anything unsafe or unusable. */
export async function fetchPageText(raw: string, opts: FetchPageOptions = {}): Promise<{ url: string; title: string; text: string }> {
  const f = opts.fetch ?? fetch;
  const signal = AbortSignal.any([opts.signal ?? new AbortController().signal, AbortSignal.timeout(12_000)]);
  let url = await checkUrl(raw, opts.resolve);
  for (let hop = 0; ; hop++) {
    const res = await f(url, {
      redirect: "manual",
      signal,
      headers: { "user-agent": "Mozilla/5.0 (myllama research)", accept: "text/html,text/plain;q=0.9,*/*;q=0.1" },
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      if (hop >= MAX_REDIRECTS) throw new Error("too many redirects");
      url = await checkUrl(new URL(res.headers.get("location")!, url).href, opts.resolve);
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const type = res.headers.get("content-type") ?? "";
    if (!/text\/(html|plain)|application\/xhtml/.test(type)) throw new Error(`not a text page (${type.split(";")[0] || "unknown type"})`);
    const body = await readCapped(res, MAX_BYTES);
    const { title, text } = /html/.test(type) ? htmlToText(body) : { title: "", text: body };
    const max = opts.maxChars ?? 8000;
    return { url: url.href, title, text: text.length > max ? `${text.slice(0, max)}…` : text };
  }
}

async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return "";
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
  return new TextDecoder().decode(Buffer.concat(chunks));
}

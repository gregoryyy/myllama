// Built-in tools and the approval flow (DESIGN.md §5.5). The tool loop itself lives in chat.ts; this
// module defines what each tool does. Policies come from config.yaml `tools:` (auto | ask | deny).
import { randomUUID } from "node:crypto";
import type { AttachmentRef, LibraryHit, ToolDef, ToolInfo, ToolPolicy, WebSource } from "@myllama/core";
import { hitLabel, hitSource } from "./library.ts";
import type { Skills } from "./skills.ts";

export interface ToolContext {
  signal: AbortSignal;
  /** web search with the configured provider */
  search: (query: string, signal: AbortSignal) => Promise<{ provider: string; results: WebSource[] }>;
  /** SSRF-safe page fetch */
  fetchPage: (url: string, signal: AbortSignal) => Promise<{ url: string; title: string; text: string }>;
  /** files attached anywhere on this chat's path */
  attachments: AttachmentRef[];
  readAttachment: (sha: string) => string | null;
  /** sources found so far in this answer; web_search appends and numbers them */
  sources: WebSource[];
  /** hybrid search over the document library */
  library?: (query: string, signal: AbortSignal) => Promise<LibraryHit[]>;
  skills?: Skills;
  /** the chat's project (its own skills) */
  projectId?: string | null;
  /** a skill was loaded (usage tracking) */
  onSkill?: (name: string) => void;
  /** save a memory; "project" only in a project's chat. Returns where it went and whether it was new */
  remember?: (fact: string, scope: "all" | "project") => { where: string; added: boolean };
}

export interface ToolResult {
  /** what the model gets back */
  content: string;
  /** one line for the chat, e.g. "Searched the web for “x” · 6 results" */
  summary: string;
  isError?: boolean;
}

export interface BuiltIn {
  info: Omit<ToolInfo, "policy" | "unavailable">;
  def: ToolDef;
  run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResult>;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** Pages "3", "2-5", "1,4" of a document with `<!-- page N -->` markers. */
export function selectPages(text: string, spec: string): { text: string; pages: number[] } {
  const parts = text.split(/(?=<!-- page \d+ -->)/);
  const want = new Set<number>();
  for (const p of spec.split(",")) {
    const m = /^\s*(\d+)\s*(?:[-–]\s*(\d+))?\s*$/.exec(p);
    if (!m) continue;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    for (let i = a; i <= Math.min(b, a + 200); i++) want.add(i);
  }
  const chosen = parts.filter((p) => want.has(Number(/<!-- page (\d+) -->/.exec(p)?.[1])));
  return { text: chosen.join("").trim(), pages: [...want].sort((x, y) => x - y) };
}

// ---------- calculator: a small recursive-descent parser (no eval)

const FUNCS: Record<string, (...a: number[]) => number> = {
  sqrt: Math.sqrt, abs: Math.abs, round: (x, d = 0) => Math.round(x * 10 ** d) / 10 ** d, floor: Math.floor, ceil: Math.ceil,
  min: Math.min, max: Math.max, log: Math.log10, ln: Math.log, exp: Math.exp, sin: Math.sin, cos: Math.cos, tan: Math.tan, pow: Math.pow,
};
const CONSTS: Record<string, number> = { pi: Math.PI, e: Math.E };

export function calculate(expr: string): number {
  const src = expr.replace(/,(?=\d{3}\b)/g, "").replace(/×/g, "*").replace(/÷/g, "/").replace(/−/g, "-");
  let i = 0;
  const peek = () => src[i];
  const skip = () => {
    while (/\s/.test(src[i] ?? "")) i++;
  };
  const expect = (c: string) => {
    skip();
    if (src[i] !== c) throw new Error(`expected "${c}" at position ${i + 1}`);
    i++;
  };
  const primary = (): number => {
    skip();
    if (peek() === "(") {
      i++;
      const v = sum();
      expect(")");
      return v;
    }
    if (peek() === "-" || peek() === "+") {
      const neg = src[i++] === "-";
      const v = power();
      return neg ? -v : v;
    }
    const num = /^\d*\.?\d+(?:e[+-]?\d+)?/i.exec(src.slice(i));
    if (num) {
      i += num[0].length;
      skip();
      // "15%" is a percentage; "10 % 3" is the remainder
      if (peek() === "%" && !/^%\s*[\d(.]/.test(src.slice(i))) {
        i++;
        return Number(num[0]) / 100;
      }
      return Number(num[0]);
    }
    const id = /^[a-z]+/i.exec(src.slice(i));
    if (id) {
      i += id[0].length;
      const name = id[0].toLowerCase();
      skip();
      if (peek() === "(") {
        const f = FUNCS[name];
        if (!f) throw new Error(`unknown function ${name}`);
        i++;
        const args: number[] = [];
        skip();
        if (peek() !== ")") {
          args.push(sum());
          skip();
          while (peek() === ",") {
            i++;
            args.push(sum());
            skip();
          }
        }
        expect(")");
        return f(...args);
      }
      if (name in CONSTS) return CONSTS[name]!;
      throw new Error(`unknown name ${name}`);
    }
    throw new Error(`unexpected "${peek() ?? "end"}" at position ${i + 1}`);
  };
  const power = (): number => {
    const base = primary();
    skip();
    if (peek() === "^" || (peek() === "*" && src[i + 1] === "*")) {
      i += peek() === "^" ? 1 : 2;
      return base ** power();
    }
    return base;
  };
  const product = (): number => {
    let v = power();
    for (;;) {
      skip();
      const c = peek();
      if (c === "*" && src[i + 1] !== "*") {
        i++;
        v *= power();
      } else if (c === "/") {
        i++;
        v /= power();
      } else if (c === "%" ) {
        i++;
        v %= power();
      } else return v;
    }
  };
  const sum = (): number => {
    let v = product();
    for (;;) {
      skip();
      const c = peek();
      if (c === "+") {
        i++;
        v += product();
      } else if (c === "-") {
        i++;
        v -= product();
      } else return v;
    }
  };
  const v = sum();
  skip();
  if (i < src.length) throw new Error(`unexpected "${src[i]}" at position ${i + 1}`);
  if (!Number.isFinite(v)) throw new Error("the result is not a finite number");
  return v;
}

// ---------- the built-in tools

export const BUILT_IN: BuiltIn[] = [
  {
    info: { name: "web_search", title: "Web search", description: "The model searches the web when it decides it needs to, and cites the results." },
    def: {
      name: "web_search",
      description:
        "Search the web. Returns numbered results (title, URL, snippet). Cite them in your answer as [n] using these numbers. Use web_fetch to read a page in full.",
      parameters: { type: "object", properties: { query: { type: "string", description: "search query" } }, required: ["query"] },
    },
    async run(args, ctx) {
      const query = str(args.query);
      if (!query) return { content: "Missing query.", summary: "Web search without a query", isError: true };
      const r = await ctx.search(query, ctx.signal);
      const lines: string[] = [];
      for (const res of r.results) {
        let n = ctx.sources.findIndex((s) => s.url === res.url) + 1;
        if (!n) {
          ctx.sources.push(res);
          n = ctx.sources.length;
        }
        lines.push(`[${n}] ${res.title}\n${res.url}\n${res.snippet}`);
      }
      return {
        content: lines.length ? lines.join("\n\n") : `No results for "${query}".`,
        summary: `Searched the web for “${query}” · ${r.results.length} result${r.results.length === 1 ? "" : "s"}`,
      };
    },
  },
  {
    info: { name: "web_fetch", title: "Read web pages", description: "The model opens a web page and reads its text (public pages only)." },
    def: {
      name: "web_fetch",
      description: "Fetch a public web page and return its readable text (truncated to about 20,000 characters).",
      parameters: { type: "object", properties: { url: { type: "string", description: "http(s) URL" } }, required: ["url"] },
    },
    async run(args, ctx) {
      const url = str(args.url);
      if (!/^https?:\/\//i.test(url)) return { content: "Give a full http(s) URL.", summary: "Couldn't read a page (no URL)", isError: true };
      const page = await ctx.fetchPage(url, ctx.signal);
      let host = url;
      try {
        host = new URL(page.url).host;
      } catch {
        /* keep */
      }
      return { content: `# ${page.title || page.url}\n${page.url}\n\n${page.text}`, summary: `Read ${host}${page.title ? ` (“${page.title.slice(0, 60)}”)` : ""}` };
    },
  },
  {
    info: { name: "read_attachment", title: "Read attachments", description: "The model reads more of an attached file than fits into the message (by page)." },
    def: {
      name: "read_attachment",
      description:
        "Read an attached file's extracted text. Use it when an attachment was truncated. `pages` like \"3\", \"5-8\" or \"1,4\" selects pages of a PDF; without it you get the text from `offset` (characters).",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "the attachment's file name" },
          pages: { type: "string", description: "page numbers, e.g. 5-8" },
          offset: { type: "number", description: "character offset when there are no pages" },
        },
        required: ["name"],
      },
    },
    async run(args, ctx) {
      const name = str(args.name);
      const a = ctx.attachments.find((x) => x.name === name) ?? ctx.attachments.find((x) => x.name.toLowerCase().includes(name.toLowerCase()));
      if (!a) return { content: `No attachment named "${name}". Attached: ${ctx.attachments.map((x) => x.name).join(", ") || "none"}.`, summary: `No attachment “${name}”`, isError: true };
      const text = ctx.readAttachment(a.sha);
      if (text === null) return { content: `${a.name} has no readable text.`, summary: `Couldn't read ${a.name}`, isError: true };
      const LIMIT = 40_000;
      if (str(args.pages)) {
        const sel = selectPages(text, str(args.pages));
        if (!sel.text) return { content: `No such pages in ${a.name} (it has ${a.pages ?? "?"} pages).`, summary: `${a.name}: no pages ${str(args.pages)}`, isError: true };
        return { content: sel.text.slice(0, LIMIT), summary: `Read ${a.name}, page${sel.pages.length === 1 ? "" : "s"} ${str(args.pages)}` };
      }
      const offset = Math.max(0, Math.floor(Number(args.offset) || 0));
      const part = text.slice(offset, offset + LIMIT);
      return {
        content: part + (offset + LIMIT < text.length ? `\n[continues at offset ${offset + LIMIT} of ${text.length}]` : ""),
        summary: `Read ${a.name}${offset ? ` from character ${offset.toLocaleString()}` : ""}`,
      };
    },
  },
  {
    info: { name: "library_search", title: "Library", description: "The model searches your indexed document folders and cites file and page." },
    def: {
      name: "library_search",
      description:
        "Search the user's document library (indexed folders of PDFs, Office files and notes). Returns numbered passages with file and page. Cite them as [n]. Search again with other words if the first results don't answer the question.",
      parameters: { type: "object", properties: { query: { type: "string", description: "what to look for, in natural language" } }, required: ["query"] },
    },
    async run(args, ctx) {
      const query = str(args.query);
      if (!query) return { content: "Missing query.", summary: "Library search without a query", isError: true };
      if (!ctx.library) return { content: "The library isn't available.", summary: "Library unavailable", isError: true };
      const hits = await ctx.library(query, ctx.signal);
      const lines: string[] = [];
      for (const h of hits) {
        const src = hitSource(h);
        let n = ctx.sources.findIndex((s) => s.url === src.url && s.title === src.title) + 1;
        if (!n) {
          ctx.sources.push(src);
          n = ctx.sources.length;
        }
        lines.push(`[${n}] ${hitLabel(h)}${h.heading ? ` — ${h.heading}` : ""}\n${h.text}`);
      }
      const files = new Set(hits.map((h) => h.rel)).size;
      return {
        content: lines.length ? lines.join("\n\n") : `Nothing in the library matches "${query}".`,
        summary: `Searched the library for “${query}” · ${hits.length} passage${hits.length === 1 ? "" : "s"} from ${files} file${files === 1 ? "" : "s"}`,
      };
    },
  },
  {
    info: { name: "load_skill", title: "Skills", description: "The model loads a skill's instructions when a task matches it." },
    def: {
      name: "load_skill",
      description: "Load a skill's instructions (see the Skills list in the system prompt). Follow them for the current task.",
      parameters: { type: "object", properties: { name: { type: "string", description: "the skill's name" } }, required: ["name"] },
    },
    async run(args, ctx) {
      const name = str(args.name);
      if (!ctx.skills) return { content: "Skills aren't available.", summary: "Skills unavailable", isError: true };
      const r = ctx.skills.loadText(name, ctx.projectId);
      if (!r.ok) return { content: r.text, summary: `No skill “${name}”`, isError: true };
      ctx.onSkill?.(r.skill.name);
      return { content: r.text, summary: `Loaded the skill “${r.skill.name}”` };
    },
  },
  {
    info: { name: "read_skill_file", title: "Skill files", description: "The model reads a file that a loaded skill refers to." },
    def: {
      name: "read_skill_file",
      description: "Read a file inside a skill's folder (references, templates, examples), by its path relative to the skill.",
      parameters: {
        type: "object",
        properties: { skill: { type: "string", description: "the skill's name" }, path: { type: "string", description: "e.g. references/style.md" } },
        required: ["skill", "path"],
      },
    },
    async run(args, ctx) {
      const skill = str(args.skill);
      const path = str(args.path);
      if (!ctx.skills) return { content: "Skills aren't available.", summary: "Skills unavailable", isError: true };
      const r = ctx.skills.readFile(skill, path, ctx.projectId);
      return r.ok ? { content: r.text, summary: `Read ${path} from the skill “${skill}”` } : { content: r.text, summary: `Couldn't read ${path} from “${skill}”`, isError: true };
    },
  },
  {
    info: { name: "remember", title: "Memory", description: "The model saves something you want remembered in later chats (Settings → Memory)." },
    def: {
      name: "remember",
      description:
        "Save one lasting fact about the user, their preferences or their work, for later chats: when they ask you to remember something, or tell you something that will clearly matter again. " +
        "One short sentence in the third person (\"Prefers metric units\"). Not for passing details of this chat. scope \"project\" keeps it to this project's chats.",
      parameters: {
        type: "object",
        properties: {
          fact: { type: "string", description: "what to remember, one short sentence" },
          scope: { type: "string", enum: ["all", "project"], description: "all chats (default), or only this project's" },
        },
        required: ["fact"],
      },
    },
    async run(args, ctx) {
      const fact = str(args.fact);
      if (!fact) return { content: "Missing fact.", summary: "Nothing to remember", isError: true };
      if (!ctx.remember) return { content: "Memory is turned off.", summary: "Memory is off", isError: true };
      const r = ctx.remember(fact, args.scope === "project" ? "project" : "all");
      return r.added
        ? { content: `Saved to ${r.where}.`, summary: `Remembered (${r.where}): ${fact}` }
        : { content: `Already remembered (${r.where}).`, summary: `Already remembered: ${fact}` };
    },
  },
  {
    info: { name: "calculator", title: "Calculator", description: "Exact arithmetic instead of mental math." },
    def: {
      name: "calculator",
      description: "Evaluate an arithmetic expression exactly: + - * / ^ %, parentheses, sqrt, abs, round(x, digits), min, max, log, ln, exp, sin, cos, tan, pi, e.",
      parameters: { type: "object", properties: { expression: { type: "string" } }, required: ["expression"] },
    },
    async run(args) {
      const expr = str(args.expression);
      try {
        const v = calculate(expr);
        const shown = Number.isInteger(v) ? v.toLocaleString("en-US") : String(Math.round(v * 1e10) / 1e10);
        return { content: String(Number(v.toPrecision(15))), summary: `Calculated ${expr} = ${shown}` };
      } catch (err) {
        return { content: `Error: ${(err as Error).message}`, summary: `Couldn't calculate ${expr}`, isError: true };
      }
    },
  },
];

export function toolInfos(policies: Record<string, ToolPolicy>, available: { search: boolean; library: boolean }): ToolInfo[] {
  return BUILT_IN.map((t) => ({
    ...t.info,
    policy: policies[t.info.name] ?? "auto",
    unavailable:
      t.info.name === "web_search" && !available.search
        ? "no search provider is set up (Settings → Search)"
        : t.info.name === "library_search" && !available.library
          ? "nothing indexed yet (add folders on the Library page)"
          : undefined,
  }));
}

export function findTool(name: string): BuiltIn | undefined {
  return BUILT_IN.find((t) => t.def.name === name);
}

// ---------- approvals ("ask")

const pending = new Map<string, (ok: boolean) => void>();

/** Ask the user (via the chat stream) and wait; denied after `timeoutMs` or when the request stops. */
export function requestApproval(signal: AbortSignal, timeoutMs = 5 * 60_000): { id: string; decision: Promise<boolean> } {
  const id = randomUUID();
  const decision = new Promise<boolean>((resolve) => {
    const done = (ok: boolean) => {
      pending.delete(id);
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve(ok);
    };
    const onAbort = () => done(false);
    const timer = setTimeout(() => done(false), timeoutMs);
    signal.addEventListener("abort", onAbort);
    pending.set(id, done);
  });
  return { id, decision };
}

export function answerApproval(id: string, ok: boolean): boolean {
  const f = pending.get(id);
  if (!f) return false;
  f(ok);
  return true;
}

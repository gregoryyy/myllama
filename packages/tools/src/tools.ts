// Built-in tools and the approval flow (DESIGN.md §10). The tool loop itself lives in chat.ts; this
// module defines what each tool does. Policies come from config.yaml `tools:` (auto | ask | deny).
import { randomUUID } from "node:crypto";
import type { AttachmentRef, ToolDef, ToolInfo, ToolPolicy, WebSource } from "@myllama/core";
import { pageExcerpt } from "./pageExcerpt.ts";

/** What the skill tools need from the skills store (the backend's Skills). */
export interface SkillSource {
  loadText(
    name: string,
    projectId?: string | null,
    byTool?: boolean,
    scripts?: boolean,
  ): { ok: true; text: string; skill: { name: string } } | { ok: false; text: string };
  readFile(name: string, path: string, projectId?: string | null): { ok: boolean; text: string };
  /** a file inside a skill's folder, to run (skill scripts, M32) */
  scriptPath?(name: string, path: string, projectId?: string | null): { ok: true; path: string; dir: string } | { ok: false; text: string };
}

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
  skills?: SkillSource;
  /** the chat's project (its own skills) */
  projectId?: string | null;
  /** the chat this call belongs to */
  conversationId?: string;
  /** keep something in the chat's scratch store (M21); returns its id and size */
  saveScratch?: (item: { kind: "page" | "note" | "result"; title: string; text: string; source?: string | null }) => { id: number; tokens: number };
  /** agent mode for models that call tools (M22): the chat's working folder */
  workspace?: { cwd: string };
  /** hand a step to a helper with its own context (M21 sub-chats) */
  delegate?: (task: string, signal: AbortSignal) => Promise<{ text: string; steps: string[] }>;
  /** documents to read by handle, and the turn's reading budget (M21) */
  retrieval?: import("./retrieval.ts").RetrievalScope;
  /** what library_search may return in this chat (M31): the library or its folders, indexed project documents, long attachments */
  libraryScope?: { library: boolean; folders: string[]; scopes: string[] };
  /** a skill was loaded (usage tracking) */
  onSkill?: (name: string) => void;
  /** an MCP server asks this chat's model for an answer while its tool runs (sampling, M32): asks you first */
  sample?: (req: {
    server: string;
    messages: Array<{ role: "user" | "assistant"; text: string }>;
    systemPrompt?: string;
    maxTokens: number;
    temperature?: number;
    signal: AbortSignal;
  }) => Promise<{
    text: string;
    model: string;
    stopReason: "endTurn" | "maxTokens" | "stopSequence";
  }>;
  /**
   * Ask the user for a key in the chat (M46): `store` gets what they type (for the Keychain), and the
   * model only learns whether one was given. False when they skipped it or the answer stopped.
   */
  askSecret?: (req: { title: string; label: string; url?: string | null; store: (value: string) => void; signal: AbortSignal }) => Promise<boolean>;
}

export interface ToolResult {
  /** what the model gets back */
  content: string;
  /** one line for the chat, e.g. "Searched the web for “x” · 6 results" */
  summary: string;
  isError?: boolean;
  /** tokens of documents this call pulled into the context (retrieval tools) */
  pulled?: number;
  /** files the tool made (uploads), shown in the answer: an audio file plays there (M25) */
  files?: AttachmentRef[];
}

export interface BuiltIn {
  info: Omit<ToolInfo, "policy" | "unavailable">;
  def: ToolDef;
  run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResult>;
  /** runs on this machine: with masking it gets the real values (web and MCP tools keep placeholders) */
  local?: boolean;
  /** why it can't be used right now (shown in the Tools menu) */
  unavailable?: () => string | undefined;
  /** approval when config.yaml `tools:` doesn't set one (default: runs) */
  defaultPolicy?: ToolPolicy;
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
  sqrt: Math.sqrt,
  abs: Math.abs,
  round: (x, d = 0) => Math.round(x * 10 ** d) / 10 ** d,
  floor: Math.floor,
  ceil: Math.ceil,
  min: Math.min,
  max: Math.max,
  log: Math.log10,
  ln: Math.log,
  exp: Math.exp,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  pow: Math.pow,
};
const CONSTS: Record<string, number> = { pi: Math.PI, e: Math.E };

export function calculate(expr: string): number {
  const src = expr
    .replace(/,(?=\d{3}\b)/g, "")
    .replace(/×/g, "*")
    .replace(/÷/g, "/")
    .replace(/−/g, "-");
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
      } else if (c === "%") {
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
      const summary = `Read ${host}${page.title ? ` (“${page.title.slice(0, 60)}”)` : ""}`;
      // reading by handle (M21): the page goes to the scratch store, the model gets its start and a handle
      if (ctx.retrieval && ctx.retrieval.mode !== "eager" && ctx.saveScratch) {
        const saved = ctx.saveScratch({ kind: "page", title: page.title || host, text: page.text, source: page.url });
        return { content: pageExcerpt(page, saved.id, saved.tokens), summary: `${summary} · kept as scratch:${saved.id}` };
      }
      return { content: `# ${page.title || page.url}\n${page.url}\n\n${page.text}`, summary };
    },
  },
  {
    local: true,
    info: { name: "read_attachment", title: "Read attachments", description: "The model reads more of an attached file than fits into the message (by page)." },
    def: {
      name: "read_attachment",
      description:
        'Read an attached file\'s extracted text. Use it when an attachment was truncated. `pages` like "3", "5-8" or "1,4" selects pages of a PDF; without it you get the text from `offset` (characters).',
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
      if (!a)
        return {
          content: `No attachment named "${name}". Attached: ${ctx.attachments.map((x) => x.name).join(", ") || "none"}.`,
          summary: `No attachment “${name}”`,
          isError: true,
        };
      const text = ctx.readAttachment(a.sha);
      if (text === null) return { content: `${a.name} has no readable text.`, summary: `Couldn't read ${a.name}`, isError: true };
      const LIMIT = 40_000;
      if (str(args.pages)) {
        const sel = selectPages(text, str(args.pages));
        if (!sel.text)
          return { content: `No such pages in ${a.name} (it has ${a.pages ?? "?"} pages).`, summary: `${a.name}: no pages ${str(args.pages)}`, isError: true };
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
    local: true,
    info: { name: "load_skill", title: "Skills", description: "The model loads a skill's instructions when a task matches it." },
    def: {
      name: "load_skill",
      description: "Load a skill's instructions (see the Skills list in the system prompt). Follow them for the current task.",
      parameters: { type: "object", properties: { name: { type: "string", description: "the skill's name" } }, required: ["name"] },
    },
    async run(args, ctx) {
      const name = str(args.name);
      if (!ctx.skills) return { content: "Skills aren't available.", summary: "Skills unavailable", isError: true };
      // in agent mode the skill says its scripts can be run (in the sandbox, M32)
      const r = ctx.skills.loadText(name, ctx.projectId, true, !!ctx.workspace);
      if (!r.ok) return { content: r.text, summary: `No skill “${name}”`, isError: true };
      ctx.onSkill?.(r.skill.name);
      return { content: r.text, summary: `Loaded the skill “${r.skill.name}”` };
    },
  },
  {
    local: true,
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
      return r.ok
        ? { content: r.text, summary: `Read ${path} from the skill “${skill}”` }
        : { content: r.text, summary: `Couldn't read ${path} from “${skill}”`, isError: true };
    },
  },
  {
    local: true,
    info: { name: "calculator", title: "Calculator", description: "Exact arithmetic instead of mental math." },
    def: {
      name: "calculator",
      description:
        "Evaluate an arithmetic expression exactly: + - * / ^ %, parentheses, sqrt, abs, round(x, digits), min, max, log, ln, exp, sin, cos, tan, pi, e.",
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

/** Tools features added (library_search, remember…), after the ones defined here. */
const registered: Array<{ tool: BuiltIn; feature: string }> = [];
/** features turned off while running: their tools aren't offered or run */
let toolsOff = new Set<string>();

/** Add a feature's tool (ARCH.md §2). A name can only be registered once. */
export function registerTool(t: BuiltIn, feature = "core"): void {
  if ([...BUILT_IN, ...registered.map((r) => r.tool)].some((x) => x.def.name === t.def.name)) throw new Error(`tool ${t.def.name} is registered twice`);
  registered.push({ tool: t, feature });
}

export function setToolsOff(features: Iterable<string>): void {
  toolsOff = new Set(features);
}

/** Every built-in tool: the ones here and the ones features registered (and haven't been turned off). */
export function builtIns(): BuiltIn[] {
  return [...BUILT_IN, ...registered.filter((r) => !toolsOff.has(r.feature)).map((r) => r.tool)];
}

/** The order the Tools menu lists them in; others after. */
const ORDER = ["web_search", "web_fetch", "read_attachment", "library_search", "load_skill", "read_skill_file", "remember", "calculator"];
const rank = (name: string) => (ORDER.includes(name) ? ORDER.indexOf(name) : ORDER.length);

export function toolInfos(policies: Record<string, ToolPolicy>, available: { search: boolean }): ToolInfo[] {
  return [...builtIns()]
    .sort((a, b) => rank(a.def.name) - rank(b.def.name))
    .map((t) => ({
      ...t.info,
      policy: policies[t.info.name] ?? "auto",
      unavailable: t.info.name === "web_search" && !available.search ? "no search provider is set up (Settings → Search)" : t.unavailable?.(),
    }));
}

export function findTool(name: string): BuiltIn | undefined {
  return builtIns().find((t) => t.def.name === name);
}

// ---------- approvals ("ask")

const pending = new Map<string, (ok: boolean) => void>();

/** where a key asked for goes (M46): the answer brings it, and it is stored before the asker hears yes */
const secretStores = new Map<string, (value: string) => void>();

/**
 * Ask the user (via the chat stream) and wait; denied after `timeoutMs` or when the request stops.
 * With `store`, it asks for a key: the answer must bring one, which goes to `store`, not to the asker.
 */
export function requestApproval(signal: AbortSignal, timeoutMs = 5 * 60_000, store?: (value: string) => void): { id: string; decision: Promise<boolean> } {
  const id = randomUUID();
  const decision = new Promise<boolean>((resolve) => {
    const done = (ok: boolean) => {
      pending.delete(id);
      secretStores.delete(id);
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve(ok);
    };
    const onAbort = () => done(false);
    const timer = setTimeout(() => done(false), timeoutMs);
    signal.addEventListener("abort", onAbort);
    pending.set(id, done);
    if (store) secretStores.set(id, store);
  });
  return { id, decision };
}

/** approvals given with "for this chat" (MCP sampling, M32), read once by the asker */
const remembered = new Set<string>();

/** Whether an approval was given for the rest of the chat (and forget it). */
export function approvalRemembered(id: string): boolean {
  return remembered.delete(id);
}

export function answerApproval(id: string, ok: boolean, remember = false, value?: string): boolean {
  const f = pending.get(id);
  if (!f) return false;
  const store = secretStores.get(id);
  if (store) {
    // a key request: yes needs the key, which is stored here and never passed on
    const key = ok ? value?.trim() : "";
    if (key) store(key);
    f(!!key);
    return true;
  }
  if (ok && remember) remembered.add(id);
  f(ok);
  return true;
}

/** Whether an approval asks for a key (its answer must bring one). */
export function approvalWantsSecret(id: string): boolean {
  return secretStores.has(id);
}

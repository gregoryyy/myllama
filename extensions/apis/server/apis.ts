// API tools (ROAD.md §2 M18): an OpenAPI 3 spec in ~/.myllama/apis.yaml becomes tools, one per
// operation you choose, with the API's key from the secret store. Calls that only read (GET, HEAD)
// run by themselves; the rest ask first, unless config.yaml `tools:` says otherwise. They send things
// out, so with masking they get placeholders, like MCP tools.
//
//   apis:
//     weather:
//       spec: https://api.example.com/openapi.json   # a URL, or a file (relative to ~/.myllama)
//       baseUrl: https://api.example.com             # optional: else the spec's first server
//       auth: { type: header, name: X-Api-Key, secret: "${keychain:api-weather}" }   # bearer | header | query | none
//       operations: [getForecast]                     # which become tools (all when left out)
//       enabled: true
//       local: true        # calls to this Mac or the local network run without asking (M28)
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, type FSWatcher } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { ToolDef, ToolPolicy } from "@myllama/core";
import type { ApiInfo } from "../types.ts";
import { draftToSpec, looksChanged, names, type ApiDraft } from "./learnApi.ts";
import { parse as parseYaml, stringify as toYaml } from "yaml";
import { z } from "zod";
import { hostKind, publicOnly, readCapped } from "@myllama/common/net";
import { DATA_DIR, HOME } from "@myllama/common/paths";
import type { BuiltIn } from "@myllama/tools/tools";
import { editYaml as editYamlFile, readYaml, watchFile } from "@myllama/common/yamlFile";
import type { Document } from "yaml";

/** Edit apis.yaml, keeping comments and writing the map as blocks (not `{…}`). */
function editYaml(file: string, initial: string, change: (doc: Document) => void): void {
  editYamlFile(file, initial, (doc) => {
    change(doc);
    const apis = doc.get("apis", true) as { flow?: boolean } | undefined;
    if (apis && typeof apis === "object") apis.flow = false;
  });
}

export const APIS_FILE = join(HOME, "apis.yaml");
const HEADER = "# APIs whose operations become tools (myllama Settings → APIs). Keys are references like\n# ${keychain:api-name}, never literal keys.\n";
const METHODS = ["get", "post", "put", "patch", "delete", "head"] as const;
const MAX_RESULT = 20_000;
/** what is read of an answer (the model gets MAX_RESULT characters of it) */
const MAX_BODY = 5_000_000;
const MAX_REDIRECTS = 3;

const AuthSchema = z.object({
  type: z.enum(["none", "bearer", "header", "query"]).default("none"),
  /** the header or query parameter (header, query) */
  name: z.string().optional(),
  /** ${keychain:…} / ${env:…} */
  secret: z.string().optional(),
});
/** an API the model learned (M46): how it stands, where it came from, which operations were tested */
const LearnedSchema = z.object({
  status: z.enum(["draft", "pending", "accepted", "stale", "rejected"]).default("draft"),
  summary: z.string().optional(),
  docs: z.array(z.string()).default([]),
  keyUrl: z.string().optional(),
  conversationId: z.string().optional(),
  /** when it was first accepted: its tools are offered in other chats from then on */
  accepted: z.string().optional(),
  version: z.number().int().positive().default(1),
  /** operation id → the last test: when, and the HTTP status */
  tested: z.record(z.string(), z.object({ at: z.string(), status: z.number() })).default({}),
  /** operations that failed as if the API changed */
  stale: z.array(z.string()).default([]),
});
type Learned = z.infer<typeof LearnedSchema>;

const ApiSchema = z.object({
  spec: z.string().min(1),
  baseUrl: z.string().optional(),
  auth: AuthSchema.default({ type: "none" }),
  operations: z.array(z.string()).optional(),
  enabled: z.boolean().default(true),
  /** seconds per call */
  timeout: z.number().positive().max(600).default(30),
  learned: LearnedSchema.optional(),
  /** its address is on this Mac or the local network, and calls run without asking (M28) */
  local: z.boolean().optional(),
});
type ApiConfig = z.infer<typeof ApiSchema>;
const FileSchema = z.object({ apis: z.record(z.string(), z.unknown()).default({}) }).nullable();

const NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

export interface Operation {
  /** the tool's name: api__<api>__<operation> */
  tool: string;
  id: string;
  method: (typeof METHODS)[number];
  path: string;
  summary: string;
  params: Array<{ name: string; in: "path" | "query" | "header"; required: boolean; schema: unknown; description?: string }>;
  body: { schema: unknown; required: boolean } | null;
}

type Json = Record<string, unknown>;

/** Follow local `$ref`s (#/components/…), a few levels deep (cycles stop at the depth limit). */
export function deref(spec: Json, value: unknown, depth = 0): unknown {
  if (depth > 8 || !value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => deref(spec, v, depth + 1));
  const ref = (value as Json).$ref;
  if (typeof ref === "string" && ref.startsWith("#/")) {
    let cur: unknown = spec;
    for (const k of ref.slice(2).split("/")) cur = (cur as Json | undefined)?.[k.replace(/~1/g, "/").replace(/~0/g, "~")];
    return deref(spec, cur ?? {}, depth + 1);
  }
  return Object.fromEntries(Object.entries(value as Json).map(([k, v]) => [k, deref(spec, v, depth + 1)]));
}

/** A tool name the providers accept: letters, digits, _ and -, at most 64 characters. */
function toolName(api: string, op: string): string {
  const clean = op.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  return `api__${api}__${clean}`.slice(0, 64);
}

/** The operations of an OpenAPI 3 spec. */
export function operations(api: string, spec: Json): Operation[] {
  const out: Operation[] = [];
  const used = new Set<string>();
  for (const [path, item] of Object.entries((spec.paths ?? {}) as Record<string, Json>)) {
    const shared = ((item.parameters as unknown[]) ?? []).map((p) => deref(spec, p) as Json);
    for (const method of METHODS) {
      const op = item[method] as Json | undefined;
      if (!op) continue;
      const id =
        typeof op.operationId === "string" && op.operationId
          ? op.operationId
          : `${method}${path.replace(/\{([^}]+)\}/g, "by_$1").replace(/[^A-Za-z0-9]+/g, "_")}`;
      let tool = toolName(api, id);
      for (let n = 2; used.has(tool); n++) tool = toolName(api, `${id}_${n}`);
      used.add(tool);
      const params = [...shared, ...((op.parameters as unknown[]) ?? []).map((p) => deref(spec, p) as Json)]
        .filter((p) => p.in === "path" || p.in === "query" || p.in === "header")
        .map((p) => ({
          name: String(p.name),
          in: p.in as "path" | "query" | "header",
          required: p.in === "path" || p.required === true,
          schema: p.schema ?? { type: "string" },
          description: typeof p.description === "string" ? p.description : undefined,
        }));
      const rb = deref(spec, op.requestBody) as Json | undefined;
      const json = (rb?.content as Json | undefined)?.["application/json"] as Json | undefined;
      out.push({
        tool,
        id,
        method,
        path,
        summary: [op.summary, op.description]
          .filter((x): x is string => typeof x === "string" && !!x.trim())
          .join(" — ")
          .replace(/\s+/g, " ")
          .slice(0, 600),
        params,
        body: json ? { schema: json.schema ?? { type: "object" }, required: rb?.required === true } : null,
      });
    }
  }
  return out;
}

/** A learned API's block as Settings → APIs shows it. */
function learnedInfo(l: Learned): NonNullable<ApiInfo["learned"]> {
  return {
    status: l.status,
    summary: l.summary ?? null,
    docs: l.docs,
    keyUrl: l.keyUrl ?? null,
    conversationId: l.conversationId ?? null,
    accepted: l.accepted ?? null,
    version: l.version,
  };
}

/** The tool definition (JSON schema of its arguments) for an operation. */
export function operationDef(api: string, op: Operation): ToolDef {
  const properties: Json = {};
  const required: string[] = [];
  for (const p of op.params) {
    properties[p.name] = { ...(p.schema as Json), ...(p.description ? { description: p.description } : {}) };
    if (p.required) required.push(p.name);
  }
  if (op.body) {
    properties.body = { ...(op.body.schema as Json), description: "the JSON request body" };
    if (op.body.required) required.push("body");
  }
  return {
    name: op.tool,
    description: `${op.summary || op.id} (API “${api}”: ${op.method.toUpperCase()} ${op.path})`.slice(0, 1024),
    parameters: { type: "object", properties, ...(required.length ? { required } : {}) },
  };
}

/** The request for a call: URL with path and query parameters, headers, body. */
export function buildRequest(
  base: string,
  op: Operation,
  args: Record<string, unknown>,
  auth: { type: string; name?: string; value: string | null },
): { url: string; init: RequestInit } {
  let path = op.path;
  const url = new URL(`${base.replace(/\/+$/, "")}/`);
  const headers: Record<string, string> = { accept: "application/json, text/plain;q=0.9, */*;q=0.5" };
  const query = new URLSearchParams();
  for (const p of op.params) {
    const v = args[p.name];
    if (v === undefined || v === null || v === "") {
      if (p.in === "path") throw new Error(`${p.name} is needed`);
      continue;
    }
    const s = typeof v === "object" ? JSON.stringify(v) : String(v);
    if (p.in === "path") path = path.replace(`{${p.name}}`, encodeURIComponent(s));
    else if (p.in === "query") query.append(p.name, s);
    else headers[p.name] = s;
  }
  if (auth.type !== "none" && !auth.value) throw new Error("the API key isn't set (Settings → APIs)");
  if (auth.type === "bearer") headers.authorization = `Bearer ${auth.value}`;
  if (auth.type === "header") headers[auth.name || "X-Api-Key"] = auth.value!;
  if (auth.type === "query") query.append(auth.name || "api_key", auth.value!);
  const full = new URL(path.replace(/^\/+/, ""), url);
  query.forEach((v, k) => full.searchParams.append(k, v));
  const init: RequestInit = { method: op.method.toUpperCase(), headers };
  if (op.body && args.body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(args.body);
  }
  return { url: full.toString(), init };
}

interface Loaded {
  name: string;
  config: ApiConfig | null;
  key: string;
  status: "ready" | "error" | "off" | "loading";
  error?: string;
  title?: string;
  base?: string;
  ops: Operation[];
}

export class Apis {
  private apis = new Map<string, Loaded>();
  private fileError: string | null = null;
  private watcher: FSWatcher | null = null;

  constructor(
    private readonly opts: {
      file?: string;
      resolve: (ref: string | undefined) => string | null;
      setSecret: (name: string, value: string) => void;
      fetch?: typeof fetch;
      onChange?: () => void;
      /** where relative specs and learned ones live (default ~/.myllama) */
      home?: string;
    },
  ) {}

  private get home(): string {
    return this.opts.home ?? HOME;
  }

  get file(): string {
    return this.opts.file ?? APIS_FILE;
  }

  private get fetchFn(): typeof fetch {
    return this.opts.fetch ?? fetch;
  }

  /** Read apis.yaml and load the specs that changed. */
  async load(): Promise<void> {
    let entries: Record<string, unknown> = {};
    this.fileError = null;
    try {
      entries = FileSchema.parse(readYaml(this.file) ?? {})?.apis ?? {};
    } catch (err) {
      this.fileError = `apis.yaml: ${(err as Error).message}`;
      this.opts.onChange?.();
      return;
    }
    for (const name of [...this.apis.keys()]) if (!(name in entries)) this.apis.delete(name);
    await Promise.all(
      Object.entries(entries).map(async ([name, raw]) => {
        const key = JSON.stringify(raw ?? {});
        if (this.apis.get(name)?.key === key && this.apis.get(name)?.status !== "error") return;
        const parsed = ApiSchema.safeParse(raw ?? {});
        const l: Loaded = { name, key, config: parsed.success ? parsed.data : null, status: "loading", ops: [] };
        this.apis.set(name, l);
        if (!NAME.test(name)) Object.assign(l, { status: "error", error: "the name may only have lower-case letters, digits, - and _ (up to 32)" });
        else if (!parsed.success) Object.assign(l, { status: "error", error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
        else if (!parsed.data.enabled) l.status = "off";
        else await this.loadSpec(l);
      }),
    );
    this.opts.onChange?.();
  }

  private async loadSpec(l: Loaded): Promise<void> {
    const c = l.config!;
    try {
      let text: string;
      const cache = join(DATA_DIR, "apis", `${l.name}.spec`);
      if (/^https?:\/\//i.test(c.spec)) {
        try {
          const res = await this.fetchFn(c.spec, {
            signal: AbortSignal.timeout(20_000),
            headers: { accept: "application/json, application/yaml, text/yaml, */*" },
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          text = await res.text();
          mkdirSync(join(DATA_DIR, "apis"), { recursive: true });
          writeFileSync(cache, text);
        } catch (err) {
          // offline: the copy from last time
          if (!existsSync(cache)) throw new Error(`couldn't load the spec: ${(err as Error).message}`);
          text = readFileSync(cache, "utf8");
        }
      } else {
        const file = isAbsolute(c.spec) ? c.spec : join(this.home, c.spec);
        text = readFileSync(file, "utf8");
      }
      const spec = (text.trimStart().startsWith("{") ? JSON.parse(text) : parseYaml(text)) as Json;
      if (typeof spec?.openapi !== "string" || !spec.openapi.startsWith("3")) throw new Error("not an OpenAPI 3 spec");
      const servers = (spec.servers as Array<{ url?: string }> | undefined) ?? [];
      let base = c.baseUrl ?? servers[0]?.url;
      if (base && !/^https?:\/\//i.test(base) && /^https?:\/\//i.test(c.spec)) base = new URL(base, c.spec).toString();
      if (!base) throw new Error("no base URL: set baseUrl (the spec names no server)");
      l.base = base;
      l.title = typeof (spec.info as Json | undefined)?.title === "string" ? ((spec.info as Json).title as string) : l.name;
      l.ops = operations(l.name, spec);
      l.status = "ready";
    } catch (err) {
      l.status = "error";
      l.error = (err as Error).message;
    }
  }

  watch(): void {
    this.watcher?.close();
    this.watcher = watchFile(this.file, () => void this.load(), 300);
  }

  close(): void {
    this.watcher?.close();
  }

  private chosen(l: Loaded): Operation[] {
    const want = l.config?.operations;
    return want ? l.ops.filter((o) => want.includes(o.id)) : l.ops;
  }

  /** Tool definitions for the selection ("api:<name>" turns an API's chosen operations on). */
  defs(selected: Iterable<string>): ToolDef[] {
    const want = new Set(selected);
    const out: ToolDef[] = [];
    for (const l of this.apis.values()) {
      if (l.status !== "ready") continue;
      for (const op of this.chosen(l)) if (want.has(`api:${l.name}`) || want.has(op.tool)) out.push(operationDef(l.name, op));
    }
    return out;
  }

  /** The tool behind a name. */
  tool(name: string): BuiltIn | undefined {
    for (const l of this.apis.values()) {
      if (l.status !== "ready") continue;
      const op = this.chosen(l).find((o) => o.tool === name);
      if (!op) continue;
      const c = l.config!;
      const policy: ToolPolicy = op.method === "get" || op.method === "head" ? "auto" : "ask";
      return {
        info: { name: op.tool, title: `${l.name}: ${op.id}`, description: op.summary },
        def: operationDef(l.name, op),
        defaultPolicy: policy,
        run: async (args, ctx) => {
          let req: { url: string; init: RequestInit };
          try {
            req = buildRequest(l.base!, op, args, { type: c.auth.type, name: c.auth.name, value: this.opts.resolve(c.auth.secret) });
          } catch (err) {
            return { content: `Error: ${(err as Error).message}`, summary: `${l.name} · ${op.id}: ${(err as Error).message}`, isError: true };
          }
          const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(c.timeout * 1000)]);
          let res: Response;
          try {
            res = await this.send(req.url, req.init, signal);
          } catch (err) {
            return { content: `Error: ${(err as Error).message}`, summary: `${l.name} · ${op.id}: ${(err as Error).message}`, isError: true };
          }
          const body = await readCapped(res, MAX_BODY);
          let text = new TextDecoder().decode(body.bytes);
          if ((res.headers.get("content-type") ?? "").includes("json")) {
            try {
              text = JSON.stringify(JSON.parse(text), null, 2);
            } catch {
              /* as it came */
            }
          }
          if (text.length > MAX_RESULT) text = `${text.slice(0, MAX_RESULT)}\n… (cut: ${text.length.toLocaleString()} characters in all)`;
          if (c.learned) text += this.afterLearnedCall(l.name, op.id, res.status);
          const shown = new URL(req.url);
          shown.search = "";
          return {
            content: `HTTP ${res.status}${res.ok ? "" : ` ${res.statusText}`}\n${text}`,
            summary: `${l.name} · ${op.method.toUpperCase()} ${op.path} → ${res.status}`,
            isError: !res.ok,
          };
        },
      };
    }
    return undefined;
  }

  /**
   * Send a call. An API on a public address is connected to public addresses only (so a name can't
   * turn into this Mac between the check and the call); redirects are followed on the same origin
   * only, so a key never goes to another host.
   */
  private async send(url: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
    let at = new URL(url);
    const local = (await hostKind(at)) === "local";
    for (let hop = 0; ; hop++) {
      const res = await this.fetchFn(at.href, { ...init, signal, redirect: "manual", ...(local || this.opts.fetch ? {} : publicOnly()) } as RequestInit);
      const to = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!to) return res;
      const next = new URL(to, at);
      if (next.origin !== at.origin) throw new Error(`the API redirected to ${next.origin}, another address; not followed (the key stays with ${at.origin})`);
      if (hop >= MAX_REDIRECTS) throw new Error("too many redirects");
      at = next;
    }
  }

  /** The API a tool belongs to (its own tool, or api_call's `api`), with whether it may reach local addresses unasked. */
  apiFor(tool: string, args: Record<string, unknown>): { name: string; base: string | null; local: boolean } | null {
    const name = tool === "api_call" ? String(args.api ?? "") : [...this.apis.values()].find((l) => l.ops.some((o) => o.tool === tool))?.name;
    const l = name ? this.apis.get(name) : undefined;
    if (!l?.config) return null;
    return { name: l.name, base: l.base ?? l.config.baseUrl ?? null, local: !!l.config.local };
  }

  /** Let an API call this Mac or the local network without asking ("Always for this API"). */
  allowLocal(name: string, on = true): void {
    if (!this.apis.get(name)?.config) throw new Error(`no API ${name}`);
    editYaml(this.file, `${HEADER}apis: {}\n`, (doc) => {
      if (on) doc.setIn(["apis", name, "local"], true);
      else doc.deleteIn(["apis", name, "local"]);
    });
    const c = this.apis.get(name)?.config;
    if (c) c.local = on || undefined;
    this.opts.onChange?.();
  }

  /** Settings → APIs. */
  list(policies: Record<string, ToolPolicy>): { file: string; error: string | null; apis: ApiInfo[] } {
    return {
      file: this.file,
      error: this.fileError,
      apis: [...this.apis.values()].map((l) => {
        const chosen = new Set(this.chosen(l).map((o) => o.id));
        return {
          name: l.name,
          title: l.title ?? l.name,
          spec: l.config?.spec ?? "",
          baseUrl: l.base ?? l.config?.baseUrl ?? null,
          auth: l.config?.auth.type ?? "none",
          keySet: l.config?.auth.type === "none" ? true : !!this.opts.resolve(l.config?.auth.secret),
          enabled: l.config?.enabled ?? false,
          ...(l.config?.local ? { local: true } : {}),
          status: l.status,
          error: l.error,
          operations: l.ops.map((o) => ({
            id: o.id,
            tool: o.tool,
            method: o.method.toUpperCase(),
            path: o.path,
            summary: o.summary,
            chosen: chosen.has(o.id),
            policy: policies[o.tool] ?? (o.method === "get" || o.method === "head" ? "auto" : "ask"),
            ...(l.config?.learned ? { tested: l.config.learned.tested[o.id]?.at ?? null, stale: l.config.learned.stale.includes(o.id) } : {}),
          })),
          ...(l.config?.learned ? { learned: learnedInfo(l.config.learned) } : {}),
        };
      }),
    };
  }

  /** Add or change an API (and store its key). */
  save(name: string, v: { spec: string; baseUrl?: string | null; auth?: { type: "none" | "bearer" | "header" | "query"; name?: string }; key?: string }): void {
    if (!NAME.test(name)) throw new Error("the name may only have lower-case letters, digits, - and _ (up to 32)");
    let secret: string | undefined;
    if (v.auth && v.auth.type !== "none") {
      secret = `\${keychain:api-${name}}`;
      if (v.key?.trim()) this.opts.setSecret(`api-${name}`, v.key.trim());
    }
    editYaml(this.file, `${HEADER}apis: {}\n`, (doc) => {
      const cur = (doc.getIn(["apis", name]) as { toJSON?: () => Json } | undefined)?.toJSON?.() ?? {};
      const next: Json = { ...cur, spec: v.spec.trim() };
      if (v.baseUrl?.trim()) next.baseUrl = v.baseUrl.trim();
      else delete next.baseUrl;
      // the header or parameter name stays unless a new one is given (saving only a key sends none)
      const keptName =
        v.auth?.name ?? ((cur.auth as Json | undefined)?.type === v.auth?.type ? ((cur.auth as Json | undefined)?.name as string | undefined) : undefined);
      next.auth = v.auth && v.auth.type !== "none" ? { type: v.auth.type, ...(keptName ? { name: keptName } : {}), secret } : { type: "none" };
      doc.setIn(["apis", name], doc.createNode(next));
    });
  }

  /** Which operations are tools. */
  choose(name: string, operations: string[]): void {
    editYaml(this.file, `${HEADER}apis: {}\n`, (doc) => {
      if (!doc.hasIn(["apis", name])) throw new Error(`no API ${name}`);
      doc.setIn(["apis", name, "operations"], doc.createNode(operations));
    });
  }

  setEnabled(name: string, enabled: boolean): void {
    editYaml(this.file, `${HEADER}apis: {}\n`, (doc) => {
      if (!doc.hasIn(["apis", name])) throw new Error(`no API ${name}`);
      doc.setIn(["apis", name, "enabled"], enabled);
    });
  }

  // ---------- learned APIs (M46)

  /** A loaded API and its learned block (null: no such API, or added by hand). */
  learnedApi(
    name: string,
  ): { title: string; base: string | null; status: Loaded["status"]; error?: string; learned: Learned; auth: ApiConfig["auth"]; ops: Operation[] } | null {
    const l = this.apis.get(name);
    if (!l?.config?.learned) return null;
    return {
      title: l.title ?? name,
      base: l.base ?? null,
      status: l.status,
      error: l.error,
      learned: l.config.learned,
      auth: l.config.auth,
      ops: this.chosen(l),
    };
  }

  /** The learned APIs. */
  learnedNames(): string[] {
    return [...this.apis.values()].filter((l) => l.config?.learned).map((l) => l.name);
  }

  /** Whether an API needs a key that isn't stored. */
  keyMissing(name: string): boolean {
    const c = this.apis.get(name)?.config;
    return !!c && c.auth.type !== "none" && !this.opts.resolve(c.auth.secret);
  }

  /** Accepted learned APIs a message names (its tools are offered then). */
  named(text: string): string[] {
    if (!text.trim()) return [];
    return [...this.apis.values()]
      .filter(
        (l) =>
          l.status === "ready" &&
          l.config?.learned?.accepted &&
          l.config.learned.status !== "rejected" &&
          names(text, { name: l.name, title: l.title ?? l.name }),
      )
      .map((l) => l.name);
  }

  /**
   * Keep a draft as a learned API: its spec goes to `<home>/apis/<name>.yaml` (the one before it to
   * `apis/history/`), apis.yaml gets the entry. Learning it again keeps the accepted date, so other
   * chats go on getting its tools, and starts the version's tests afresh.
   */
  async learn(d: ApiDraft, o: { conversationId: string | null; now?: string }): Promise<{ version: number }> {
    const home = this.home;
    const cur = this.apis.get(d.name)?.config;
    if (cur && !cur.learned) throw new Error(`an API named ${d.name} was added by hand (Settings → APIs): pick another name`);
    const before = cur?.learned;
    // the stored key goes where the API is: a draft that moves it elsewhere needs a name (and key) of its own
    if (cur && cur.auth.type !== "none" && this.opts.resolve(cur.auth.secret)) {
      const was = cur.baseUrl ? originOf(cur.baseUrl) : null;
      if (was && originOf(d.baseUrl) !== was)
        throw new Error(`${d.name} has a key for ${was}; a draft for ${originOf(d.baseUrl) ?? d.baseUrl} needs another name (the key isn't sent elsewhere)`);
    }
    const version = before ? before.version + 1 : 1;
    const at = o.now ?? new Date().toISOString();
    const rel = `apis/${d.name}.yaml`;
    mkdirSync(join(home, "apis", "history"), { recursive: true });
    if (before && existsSync(join(home, rel))) copyFileSync(join(home, rel), join(home, "apis", "history", `${d.name}.v${before.version}.yaml`));
    writeFileSync(
      join(home, rel),
      `# Learned by myllama from ${d.docs.join(", ") || "the service's documentation"} (version ${version}).
${toYaml(draftToSpec(d, { version, learnedAt: at }))}`,
    );
    const learned: Learned = {
      status: before?.accepted ? "pending" : "draft",
      ...(before?.summary ? { summary: before.summary } : {}),
      docs: d.docs,
      ...(d.auth.keyUrl ? { keyUrl: d.auth.keyUrl } : {}),
      ...(o.conversationId ? { conversationId: o.conversationId } : {}),
      ...(before?.accepted ? { accepted: before.accepted } : {}),
      version,
      tested: {},
      stale: [],
    };
    const auth =
      d.auth.type === "none" ? { type: "none" } : { type: d.auth.type, ...(d.auth.name ? { name: d.auth.name } : {}), secret: `\${keychain:api-${d.name}}` };
    editYaml(this.file, `${HEADER}apis: {}\n`, (doc) => {
      doc.setIn(["apis", d.name], doc.createNode({ spec: rel, baseUrl: d.baseUrl, auth, enabled: true, learned }));
    });
    await this.load();
    return { version };
  }

  /** Change a learned API's block (status, tests, summary…). */
  setLearned(name: string, change: (l: Learned) => void): void {
    editYaml(this.file, `${HEADER}apis: {}\n`, (doc) => {
      const raw = (doc.getIn(["apis", name, "learned"]) as { toJSON?: () => unknown } | undefined)?.toJSON?.();
      if (!raw) throw new Error(`no learned API ${name}`);
      const l = LearnedSchema.parse(raw);
      change(l);
      doc.setIn(["apis", name, "learned"], doc.createNode(JSON.parse(JSON.stringify(l))));
    });
    // the runtime follows the file at once (the watcher would too, a moment later)
    const cur = this.apis.get(name);
    if (cur?.config?.learned) change(cur.config.learned);
  }

  /** After a call to a learned API: the test is noted, and a call that failed as if the API changed marks it stale. Returns a note for the model. */
  private afterLearnedCall(name: string, opId: string, status: number): string {
    const changed = looksChanged(status);
    const l = this.apis.get(name)?.config?.learned;
    try {
      this.setLearned(name, (x) => {
        x.tested[opId] = { at: new Date().toISOString(), status };
        if (changed && !x.stale.includes(opId)) x.stale.push(opId);
        if (!changed) x.stale = x.stale.filter((s) => s !== opId);
        // offered in other chats (accepted once) and now failing: stale, whatever version waits in the inbox
        if (changed && x.accepted && x.status !== "rejected") x.status = "stale";
        if (!changed && x.status === "stale" && !x.stale.length) x.status = "accepted";
      });
    } catch {
      /* the file changed under us: the note still goes to the model */
    }
    if (!changed || !l?.accepted) return "";
    return `\n\n[myllama: ${opId} is part of the API “${name}” learned earlier, and this answer (HTTP ${status}) suggests the API changed. Read its documentation again (${l.docs.join(", ") || "search for it"}), call define_api with the corrected operations, test them with api_call and save_api; the old version stays in the history.]`;
  }

  remove(name: string): void {
    editYaml(this.file, `${HEADER}apis: {}\n`, (doc) => {
      doc.deleteIn(["apis", name]);
    });
  }
}

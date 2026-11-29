// API tools (DESIGN.md §10.1 M18): an OpenAPI 3 spec in ~/.myllama/apis.yaml becomes tools, one per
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
import { existsSync, mkdirSync, readFileSync, writeFileSync, type FSWatcher } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { ApiInfo, ToolDef, ToolPolicy } from "@myllama/core";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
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

const AuthSchema = z.object({
  type: z.enum(["none", "bearer", "header", "query"]).default("none"),
  /** the header or query parameter (header, query) */
  name: z.string().optional(),
  /** ${keychain:…} / ${env:…} */
  secret: z.string().optional(),
});
const ApiSchema = z.object({
  spec: z.string().min(1),
  baseUrl: z.string().optional(),
  auth: AuthSchema.default({ type: "none" }),
  operations: z.array(z.string()).optional(),
  enabled: z.boolean().default(true),
  /** seconds per call */
  timeout: z.number().positive().max(600).default(30),
});
type ApiConfig = z.infer<typeof ApiSchema>;
const FileSchema = z.object({ apis: z.record(z.string(), z.unknown()).default({}) }).nullable();

const NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;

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
      const id = typeof op.operationId === "string" && op.operationId ? op.operationId : `${method}${path.replace(/\{([^}]+)\}/g, "by_$1").replace(/[^A-Za-z0-9]+/g, "_")}`;
      let tool = toolName(api, id);
      for (let n = 2; used.has(tool); n++) tool = toolName(api, `${id}_${n}`);
      used.add(tool);
      const params = [...shared, ...((op.parameters as unknown[]) ?? []).map((p) => deref(spec, p) as Json)]
        .filter((p) => p.in === "path" || p.in === "query" || p.in === "header")
        .map((p) => ({ name: String(p.name), in: p.in as "path" | "query" | "header", required: p.in === "path" || p.required === true, schema: p.schema ?? { type: "string" }, description: typeof p.description === "string" ? p.description : undefined }));
      const rb = deref(spec, op.requestBody) as Json | undefined;
      const json = (rb?.content as Json | undefined)?.["application/json"] as Json | undefined;
      out.push({
        tool,
        id,
        method,
        path,
        summary: [op.summary, op.description].filter((x): x is string => typeof x === "string" && !!x.trim()).join(" — ").replace(/\s+/g, " ").slice(0, 600),
        params,
        body: json ? { schema: json.schema ?? { type: "object" }, required: rb?.required === true } : null,
      });
    }
  }
  return out;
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
export function buildRequest(base: string, op: Operation, args: Record<string, unknown>, auth: { type: string; name?: string; value: string | null }): { url: string; init: RequestInit } {
  let path = op.path;
  const url = new URL(base.replace(/\/+$/, "") + "/");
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
    },
  ) {}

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
          const res = await this.fetchFn(c.spec, { signal: AbortSignal.timeout(20_000), headers: { accept: "application/json, application/yaml, text/yaml, */*" } });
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
        const file = isAbsolute(c.spec) ? c.spec : join(HOME, c.spec);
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
          const res = await this.fetchFn(req.url, { ...req.init, signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(c.timeout * 1000)]) });
          let text = await res.text();
          if ((res.headers.get("content-type") ?? "").includes("json")) {
            try {
              text = JSON.stringify(JSON.parse(text), null, 2);
            } catch {
              /* as it came */
            }
          }
          if (text.length > MAX_RESULT) text = `${text.slice(0, MAX_RESULT)}\n… (cut: ${text.length.toLocaleString()} characters in all)`;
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
          })),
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
      next.auth = v.auth && v.auth.type !== "none" ? { type: v.auth.type, ...(v.auth.name ? { name: v.auth.name } : {}), secret } : { type: "none" };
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

  remove(name: string): void {
    editYaml(this.file, `${HEADER}apis: {}\n`, (doc) => {
      doc.deleteIn(["apis", name]);
    });
  }
}

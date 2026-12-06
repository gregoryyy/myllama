// Features (ARCH.md §2): each one says what it adds (routes, tools, hooks, services) and the
// loader wires it in. The kernel holds what everything shares; features that own a service (the
// library, skills, MCP, research…) set it on the kernel when they start, in list order.
import type { FeatureInfo } from "@myllama/core";
import type { Hono } from "hono";
import type { Settings } from "../config.ts";
import type { ContextService } from "../context.ts";
import type { Store } from "@myllama/store/db";
import type { Documents } from "@myllama/documents/documents";
import type { Library } from "@myllama/retrieval/library";
import type { Mcp } from "../mcp.ts";
import type { ProjectDocs } from "../projectDocs.ts";
import type { Projects } from "../projects.ts";
import type { Providers } from "../providers.ts";
import type { Secrets } from "../secrets.ts";
import type { Skills } from "../skills.ts";
import type { Stats } from "@myllama/stats/stats";
import { registerTool, setToolsOff, type BuiltIn } from "@myllama/tools/tools";
import type { Provided } from "@myllama/extension-api/server";
import type { HostModelCalls } from "../chat/models.ts";
import { Hono as HonoApp } from "hono";
import type { Uploads } from "@myllama/retrieval/uploads";
import type { Worker } from "@myllama/retrieval/worker";
import type { Scratch } from "@myllama/retrieval/scratch";
import type { Workflows } from "@myllama/agents/workflows";
import type { HookBus, HookMap, HookName } from "@myllama/kernel/hooks";
import type { Service, ServiceRegistry } from "@myllama/kernel/services";

/** What the server shares with every feature. */
export interface Kernel {
  version: string;
  settings: Settings;
  secrets: Secrets;
  store: Store;
  providers: Providers;
  projects: Projects;
  documents: Documents;
  projectDocs: ProjectDocs;
  stats: Stats;
  worker: Worker;
  uploads: Uploads;
  hooks: HookBus;
  services: ServiceRegistry;
  /** each chat's scratch store (M21) */
  scratch: Scratch;
  /** workflow files (M22) */
  workflows: Workflows;
  /** set by their features as they start (in list order, so later features can use them) */
  library: Library;
  skills: Skills;
  mcp: Mcp;
  context: ContextService;
  /** contracts extensions offer the core (M34): deep research */
  provided: Partial<Provided>;
  /** every model call, a chat's reply included: masked, within the budgets and counted (modelCalls.ts) */
  calls: HostModelCalls;
}

/** Hooks a feature registers (its id is recorded with each). */
export type FeatureHooks = { [K in HookName]?: HookMap[K] | { fn: HookMap[K]; priority: number } };

export interface Feature {
  id: string;
  title: string;
  /** can be turned off with config.yaml `features.disabled` (off at once; on again after a restart if it didn't start) */
  optional?: boolean;
  /** an extension package (M34): its routes are mounted at /api/ext/<id> */
  extension?: { dir: string; api: number; web: boolean; description?: string };
  /** it couldn't be loaded (an extension whose package is broken) */
  error?: string;
  /** create its objects; may set its service on the kernel */
  init?(k: Kernel): void | Promise<void>;
  hooks?(k: Kernel): FeatureHooks;
  tools?(k: Kernel): BuiltIn[];
  services?(k: Kernel): Service[];
  /** mount its endpoints (after every feature started) */
  routes?(app: Hono, k: Kernel): void;
  /** an extension's endpoints at `publicPath` ("/v1"), which other programs call with their own credentials (M26) */
  publicPath?: string;
  publicRoutes?(app: Hono, k: Kernel): void;
  stop?(k: Kernel): void | Promise<void>;
}

export interface LoadedFeatures {
  /** what each added, and whether it runs now (for GET /api/features) */
  infos(): FeatureInfo[];
  /** config.yaml `features.disabled` changed: features turned off stop answering hooks, tools and routes at once */
  setDisabled(disabled: string[]): void;
  stop(): Promise<void>;
}

/** Start the features in order, then mount their routes. */
export async function loadFeatures(k: Kernel, app: Hono, features: Feature[], disabled: string[]): Promise<LoadedFeatures> {
  const ids = new Set<string>();
  for (const f of features) {
    if (ids.has(f.id)) throw new Error(`feature ${f.id} is listed twice`);
    ids.add(f.id);
  }
  const on: Feature[] = [];
  const started = new Set<string>();
  const infos: FeatureInfo[] = [];
  let off = new Set<string>();
  const isOff = (f: Feature) => !!f.optional && disabled.includes(f.id);
  for (const f of features) {
    const enabled = !isOff(f);
    const info: FeatureInfo = {
      id: f.id,
      title: f.title,
      optional: !!f.optional,
      enabled,
      active: false,
      hooks: [],
      tools: [],
      services: [],
      extension: f.extension,
      error: f.error,
    };
    infos.push(info);
    if (!enabled || f.error) continue;
    try {
      await f.init?.(k);
    } catch (err) {
      // a broken extension doesn't stop myllama; a core feature does
      if (!f.extension) throw err;
      info.error = `couldn't start: ${(err as Error).message}`;
      console.warn(`[extensions] ${f.id}: ${info.error}`);
      continue;
    }
    for (const [name, h] of Object.entries(f.hooks?.(k) ?? {}) as Array<[HookName, HookMap[HookName] | { fn: HookMap[HookName]; priority: number }]>) {
      const fn = typeof h === "function" ? h : h.fn;
      const priority = typeof h === "function" ? undefined : h.priority;
      (k.hooks.on as (n: HookName, f: unknown, o: object) => void)(name, fn, { feature: f.id, priority });
      info.hooks.push(name);
    }
    for (const t of f.tools?.(k) ?? []) {
      registerTool(t, f.id);
      info.tools.push(t.def.name);
    }
    for (const s of f.services?.(k) ?? []) {
      k.services.add(s, f.id);
      info.services.push(s.id);
    }
    on.push(f);
    started.add(f.id);
  }
  for (const f of on) {
    if (!f.extension) {
      f.routes?.(app, k);
      continue;
    }
    // an extension's routes live under /api/ext/<id>, and answer 404 once it's turned off
    const sub = new HonoApp();
    sub.use("*", async (c, next) => (off.has(f.id) ? c.json({ error: `${f.title} is turned off (Settings → Services)` }, 404) : next()));
    try {
      f.routes?.(sub, k);
    } catch (err) {
      console.warn(`[extensions] ${f.id}: routes: ${(err as Error).message}`);
    }
    app.route(`/api/ext/${f.id}`, sub);
    if (f.publicRoutes && f.publicPath && /^\/[\w-]+$/.test(f.publicPath) && f.publicPath !== "/api") {
      // public endpoints (the OpenAI-compatible /v1): at their own path, answering 404 once the extension is off
      const pub = new HonoApp();
      pub.use("*", async (c, next) => (off.has(f.id) ? c.json({ error: { message: `${f.title} is turned off`, type: "not_found" } }, 404) : next()));
      try {
        f.publicRoutes(pub, k);
      } catch (err) {
        console.warn(`[extensions] ${f.id}: public routes: ${(err as Error).message}`);
      }
      app.route(f.publicPath, pub);
    }
  }
  const setDisabled = (next: string[]) => {
    disabled = next;
    off = new Set(features.filter((f) => isOff(f)).map((f) => f.id));
    k.hooks.setOff(off);
    setToolsOff(off);
  };
  return {
    infos: () => infos.map((i) => ({ ...i, enabled: !(i.optional && disabled.includes(i.id)), active: started.has(i.id) && !off.has(i.id) })),
    setDisabled,
    stop: async () => {
      for (const f of [...on].reverse()) {
        try {
          await f.stop?.(k);
        } catch {
          /* stopping anyway */
        }
      }
      await k.services.stopAll();
    },
  };
}

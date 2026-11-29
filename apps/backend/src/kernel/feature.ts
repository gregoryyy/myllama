// Features (DESIGN.md §10.2): each one says what it adds (routes, tools, hooks, services) and the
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
import type { ResearchJobs } from "../researchJobs.ts";
import type { Secrets } from "../secrets.ts";
import type { Skills } from "../skills.ts";
import type { Stats } from "@myllama/stats/stats";
import { registerTool, type BuiltIn } from "@myllama/tools/tools";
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
  research: ResearchJobs;
  context: ContextService;
}

/** Hooks a feature registers (its id is recorded with each). */
export type FeatureHooks = { [K in HookName]?: HookMap[K] | { fn: HookMap[K]; priority: number } };

export interface Feature {
  id: string;
  title: string;
  /** can be turned off with config.yaml `features.disabled` (takes effect after a restart) */
  optional?: boolean;
  /** create its objects; may set its service on the kernel */
  init?(k: Kernel): void | Promise<void>;
  hooks?(k: Kernel): FeatureHooks;
  tools?(k: Kernel): BuiltIn[];
  services?(k: Kernel): Service[];
  /** mount its endpoints (after every feature started) */
  routes?(app: Hono, k: Kernel): void;
  stop?(k: Kernel): void | Promise<void>;
}

/** Start the features in order, then mount their routes. Returns what each added (for GET /api/features). */
export async function loadFeatures(
  k: Kernel,
  app: Hono,
  features: Feature[],
  disabled: string[],
): Promise<{ infos: FeatureInfo[]; stop: () => Promise<void> }> {
  const ids = new Set<string>();
  for (const f of features) {
    if (ids.has(f.id)) throw new Error(`feature ${f.id} is listed twice`);
    ids.add(f.id);
  }
  const on: Feature[] = [];
  const infos: FeatureInfo[] = [];
  for (const f of features) {
    const enabled = !(f.optional && disabled.includes(f.id));
    const info: FeatureInfo = { id: f.id, title: f.title, optional: !!f.optional, enabled, hooks: [], tools: [], services: [] };
    infos.push(info);
    if (!enabled) continue;
    await f.init?.(k);
    for (const [name, h] of Object.entries(f.hooks?.(k) ?? {}) as Array<[HookName, HookMap[HookName] | { fn: HookMap[HookName]; priority: number }]>) {
      const fn = typeof h === "function" ? h : h.fn;
      const priority = typeof h === "function" ? undefined : h.priority;
      (k.hooks.on as (n: HookName, f: unknown, o: object) => void)(name, fn, { feature: f.id, priority });
      info.hooks.push(name);
    }
    for (const t of f.tools?.(k) ?? []) {
      registerTool(t);
      info.tools.push(t.def.name);
    }
    for (const s of f.services?.(k) ?? []) {
      k.services.add(s, f.id);
      info.services.push(s.id);
    }
    on.push(f);
  }
  for (const f of on) f.routes?.(app, k);
  return {
    infos,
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

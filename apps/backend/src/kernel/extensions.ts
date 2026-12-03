// Extensions (M34, ARCH.md §2): packages in extensions/<name> with a `myllama` manifest in their
// package.json. Each one's server part gets an ExtensionContext built here: narrow views of the kernel,
// so an extension never holds the server's own objects. They load as features, after the core ones.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readManifest, type ExtensionManifest } from "@myllama/extension-api/manifest";
import type { ExtensionContext, ServerExtension } from "@myllama/extension-api/server";
import { broadcast } from "@myllama/kernel/events";
import { webSearch } from "@myllama/search";
import { resolveModel } from "../chat/models.ts";
import { DATA_DIR, HOME } from "../config.ts";
import { documentChanged } from "../routes/documentRoutes.ts";
import { activeSearchProvider, searchSettings } from "../search.ts";
import type { Feature, Kernel } from "./feature.ts";

/** The repository's extensions folder (or $MYLLAMA_EXTENSIONS_DIR). */
export const EXTENSIONS_DIR = process.env.MYLLAMA_EXTENSIONS_DIR ?? resolve(fileURLToPath(new URL(".", import.meta.url)), "../../../../extensions");
/** Extensions the user added (M35): links in ~/.myllama/extensions, made by `just extension add`. */
export const USER_EXTENSIONS_DIR = join(HOME, "extensions");

export interface FoundExtension {
  dir: string;
  manifest: ExtensionManifest | null;
  error?: string;
}

/** The extension packages in a folder, in start order (manifest `order`, then id). */
export function findExtensions(roots: string | string[] = [EXTENSIONS_DIR, USER_EXTENSIONS_DIR]): FoundExtension[] {
  const out: FoundExtension[] = [];
  for (const root of Array.isArray(roots) ? roots : [roots]) out.push(...findIn(root));
  return out.sort((a, b) => (a.manifest?.order ?? 100) - (b.manifest?.order ?? 100) || a.dir.localeCompare(b.dir));
}

function findIn(root: string): FoundExtension[] {
  if (!existsSync(root)) return [];
  const out: FoundExtension[] = [];
  for (const name of readdirSync(root).sort()) {
    const dir = join(root, name);
    const pkgFile = join(dir, "package.json");
    if (!existsSync(pkgFile)) continue;
    try {
      const m = readManifest(JSON.parse(readFileSync(pkgFile, "utf8")));
      out.push("error" in m ? { dir, manifest: null, error: m.error } : { dir, manifest: m });
    } catch (err) {
      out.push({ dir, manifest: null, error: `package.json: ${(err as Error).message}` });
    }
  }
  return out;
}

/** What an extension may use of the kernel (narrow views; see @myllama/extension-api/server). */
export function extensionContext(k: Kernel, id: string): ExtensionContext {
  const { providers, settings, secrets, stats } = k;
  return {
    id,
    home: HOME,
    dataDir: DATA_DIR,
    config: () => ({ memoryEnabled: settings.config.memoryEnabled, memoryExtract: settings.config.memoryExtract, voice: settings.config.voice, toolPolicies: settings.config.toolPolicies, port: settings.config.port }),
    broadcast,
    secrets: { resolve: (ref) => secrets.resolve(ref).value, set: (name, value) => secrets.set(name, value) },
    chats: k.store,
    db: k.store.db,
    projects: {
      exists: (pid) => k.projects.exists(pid),
      reads: (pid) => k.projects.reads(pid),
      info: (pid) => {
        if (!k.projects.exists(pid)) return null;
        const p = k.projects.get(pid);
        return { name: p.name, assistant: p.assistant ?? null, pseudonymize: p.pseudonymize === true, mask: p.mask === true };
      },
    },
    documents: k.documents,
    uploads: {
      add: (name, data, mime) => {
        const info = k.uploads.add(name, data, mime);
        return k.uploads.ref(info.sha, name)!;
      },
      text: (sha) => k.uploads.text(sha),
    },
    documentChanged: (docId, versionId, content) => documentChanged({ documents: k.documents, projectDocs: k.projectDocs }, docId, versionId, content),
    worker: k.worker,
    library: k.library,
    models: {
      list: (refresh) => providers.models(refresh),
      resolve: (ref) => resolveModel(providers, ref),
      billing: (pid) => providers.billingOf(pid),
      options: (ref) => {
        const o = providers.override(ref);
        const anthropic = providers.typeOf(ref.slice(0, ref.indexOf(":"))) === "anthropic";
        return {
          keepAlive: o?.keepAlive,
          numCtx: o?.numCtx,
          temperature: o?.temperature,
          maxOutputTokens: o?.maxOutputTokens ?? (anthropic ? providers.config.maxOutputTokens : undefined),
        };
      },
    },
    search: {
      web: async (q, signal) => {
        const r = await webSearch(q, searchSettings(settings, secrets), { limit: 8, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) });
        return { provider: r.provider, results: r.results };
      },
      provider: () => activeSearchProvider(searchSettings(settings, secrets)),
      page: (url, signal, maxChars) => k.uploads.readPage(url, { signal, maxChars }),
    },
    budgets: {
      blocked: (providerId, projectId) => {
        const hit = stats
          .budgets(settings.config.budgets)
          .find((b) => b.exceeded && (b.scope === "total" || (b.scope === "provider" && b.id === providerId) || (b.scope === "project" && b.id === projectId)));
        if (!hit) return null;
        const which = hit.scope === "total" ? "" : `${hit.id} `;
        return `the ${hit.period === "day" ? "daily" : "monthly"} ${which}budget ($${hit.limitUsd}) is used up`;
      },
    },
    privacy: {
      namesFor: (parts, conversationId) => k.hooks.first("privacy_parts", { parts, conversationId }),
      // no chat: the project's switches, else the defaults (masking decides per provider: local ones get real text)
      forRequest: (projectId, providerId) => k.hooks.first("privacy", { conv: { projectId }, providerId }),
    },
    prompts: {
      system: (projectId, modelRef) => {
        const p = k.context.promptParts(null, projectId, modelRef);
        const project = p.project ? [p.project.agents, ...p.project.modules.map((m) => m.text)].filter(Boolean).join("\n\n") : null;
        return [p.global, project].filter((x): x is string => !!x?.trim()).join("\n\n") || null;
      },
    },
    provide: (name, impl) => {
      k.provided[name] = impl;
    },
    provided: (name) => k.provided[name],
  };
}

/** Load each extension's server part and wrap it as a feature. A broken one is listed with its error. */
export async function extensionFeatures(found: FoundExtension[] = findExtensions(), makeContext = extensionContext): Promise<Feature[]> {
  const out: Feature[] = [];
  for (const x of found) {
    const m = x.manifest;
    if (!m) {
      const id = basename(x.dir);
      out.push({ id, title: id, optional: true, error: x.error, extension: { dir: x.dir, api: 0, web: false } });
      continue;
    }
    const base: Feature = { id: m.id, title: m.title, optional: m.optional !== false, extension: { dir: x.dir, api: m.api, web: !!m.web, description: m.description } };
    if (!m.server) {
      out.push(base);
      continue;
    }
    let ext: ServerExtension;
    try {
      const mod = (await import(pathToFileURL(join(x.dir, m.server)).href)) as { default?: ServerExtension };
      if (!mod.default) throw new Error(`${m.server} has no default export (export default defineExtension({...}))`);
      ext = mod.default;
    } catch (err) {
      out.push({ ...base, error: `couldn't load: ${(err as Error).message}` });
      continue;
    }
    let ctx: ExtensionContext | null = null;
    const c = (k: Kernel) => (ctx ??= makeContext(k, m.id));
    out.push({
      ...base,
      init:
        ext.init || ext.providers
          ? async (k) => {
              // provider types first, so the registry has them when providers.yaml is read again
              for (const t of ext.providers?.(c(k)) ?? []) k.providers.registerType(t, { extension: m.id, title: m.title, risk: m.risk });
              if (ext.providers) k.providers.rebuild(k.settings.config);
              await ext.init?.(c(k));
            }
          : undefined,
      hooks: ext.hooks ? (k) => ext.hooks!(c(k)) : undefined,
      tools: ext.tools ? (k) => ext.tools!(c(k)) : undefined,
      services: ext.services ? (k) => ext.services!(c(k)) : undefined,
      routes: ext.routes ? (app, k) => ext.routes!(app, c(k)) : undefined,
      publicPath: ext.publicPath,
      publicRoutes: ext.publicRoutes ? (app, k) => ext.publicRoutes!(app, c(k)) : undefined,
      stop: ext.stop ? (k) => ext.stop!(c(k)) : undefined,
    });
  }
  return out;
}

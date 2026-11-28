import { existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import type { AppInfo, ConversationDetail } from "@myllama/core";
import { handleCheckCitations } from "./citationRoutes.ts";
import { handleApproval, handleBranch, handleEdit, handlePatchConversation, handleRetry, handleSend, handleSteer, resolveModel } from "./chat/index.ts";
import { documentChanged } from "./documentRoutes.ts";
import { ResearchJobs } from "./researchJobs.ts";
import { mountResearchRoutes } from "./researchRoutes.ts";
import { fetchPageText } from "./pages.ts";
import { webSearch } from "@myllama/search";
import { toolInfos } from "./tools.ts";
import { DATA_DIR, FILE_NAMES, HOME, Settings, ensureDataDir, readGlobalAgentsMd } from "./config.ts";
import { handleCompact, handleContext } from "./compactRoutes.ts";
import { ContextService } from "./context.ts";
import { mountFileRoutes, watchHome } from "./files.ts";
import { mountProjectRoutes } from "./projectRoutes.ts";
import { Projects, PROJECTS_DIR, promptVars, renderVars, stripComments } from "./projects.ts";
import { mountDocumentRoutes } from "./documentRoutes.ts";
import { Documents } from "./documents.ts";
import { ProjectDocs } from "./projectDocs.ts";
import { Store } from "./db.ts";
import { Providers } from "./providers.ts";
import { costOf } from "./pricing.ts";
import { Stats } from "./stats.ts";
import { mountStatsRoutes } from "./statsRoutes.ts";
import { mountStarRoutes } from "./starRoutes.ts";
import { Memory, mountMemoryRoutes } from "./memory.ts";
import { mountVoiceRoutes, Voice } from "./voice.ts";
import { mountOllamaRoutes } from "./ollamaRoutes.ts";
import { mountUploadRoutes } from "./uploadRoutes.ts";
import { Uploads } from "./uploads.ts";
import { Worker } from "./worker.ts";
import { Library } from "./library.ts";
import { Skills } from "./skills.ts";
import { mountSkillRoutes } from "./skillRoutes.ts";
import { Mcp } from "./mcp.ts";
import { privacyParts, Pseudonyms, type PrivacyConv } from "./pseudonyms.ts";
import { DbFoundStore, modelDetector, NameFinder, pickDetectionModel, workerDetector, type Detector } from "./nameFinder.ts";
import { DbRegistry } from "./masking.ts";
import { mountPseudonymRoutes } from "./pseudonymRoutes.ts";
import { mountMcpRoutes } from "./mcpRoutes.ts";
import { mountAgentRoutes } from "./agentRoutes.ts";
import { broadcast } from "./events.ts";
import { mountLibraryRoutes } from "./libraryRoutes.ts";
import { Secrets } from "./secrets.ts";
import { loopbackOnly } from "./security.ts";
import { researchBudgetFrom } from "./research.ts";
import { activeSearchProvider, searchSettings } from "./search.ts";
import { mountSettingsRoutes } from "./settingsRoutes.ts";

const VERSION = "0.1.0";

const settings = new Settings();
for (const n of FILE_NAMES) {
  const err = settings.fileState(n).error;
  if (err) console.warn(`[config] ${settings.path(n)}: ${err} (using defaults/last good values)`);
}
settings.watch();
ensureDataDir();
const secrets = await Secrets.create(HOME);
const store = new Store();
const providers = new Providers(settings.config, secrets);
store.pricer = (e) => {
  const p = providers.pricing(e.modelRef);
  return p ? costOf(p, e) : null;
};
store.backfillCosts();
const projects = new Projects();
const documents = new Documents(store.db);
const projectDocs = new ProjectDocs(PROJECTS_DIR);
const stats = new Stats(store.db);
const workerExtras = () => (settings.config.nameDetection.setting === "worker" ? ["ner"] : []);
const worker = new Worker(DATA_DIR, () => settings.config.workerEnabled, workerExtras);
worker.start();
for (const sig of ["SIGINT", "SIGTERM", "exit"] as const) process.on(sig, () => {
  worker.stop();
  void mcp.close();
  if (sig !== "exit") process.exit(0);
});
const uploads = new Uploads(store.db, DATA_DIR, worker);
const library = new Library({ store, worker, providers, config: () => settings.config, cacheDir: join(DATA_DIR, "files") });
library.start();
// folders or the embedding model edited in config.yaml: rescan
let libraryKey = JSON.stringify(settings.config.library);
settings.on("change", () => {
  const k = JSON.stringify(settings.config.library);
  if (k !== libraryKey) {
    libraryKey = k;
    library.start();
  }
});
const skills = new Skills(
  () => Skills.defaultSources({ claude: settings.config.skills.claude }),
  () => settings.config.skills.disabled,
  (id) => join(PROJECTS_DIR, id, "skills"),
  () => broadcast({ type: "skills_changed" }),
);
skills.watch();
let skillsKey = JSON.stringify(settings.config.skills);
settings.on("change", () => {
  const k = JSON.stringify(settings.config.skills);
  if (k !== skillsKey) {
    skillsKey = k;
    skills.invalidate();
    skills.watch();
  }
});
const pseudonyms = new Pseudonyms(
  undefined,
  () => broadcast({ type: "pseudonyms_changed" }),
  new DbRegistry(store.db),
  new DbFoundStore(store.db),
  (conversationId) => broadcast({ type: "names_found", conversationId }),
);
pseudonyms.watch();
// Finding names that aren't on the list (DESIGN.md §10.1 M13): GLiNER in the worker, else a local model
let nameDetectionError: string | null = null;
const nameDetector = async (): Promise<Detector | null> => {
  const cfg = settings.config.nameDetection;
  if (cfg.setting === "off") return null;
  if (cfg.setting !== "model") {
    if (cfg.setting === "worker") await worker.settled(10_000);
    if (worker.ner) return workerDetector((text, labels, threshold) => worker.findNames(text, labels, threshold), cfg.places, 0.5);
    if (cfg.setting === "worker") throw new Error(`GLiNER isn't running in the Python worker (${worker.status.detail ?? worker.status.state})`);
  }
  const m = pickDetectionModel(await providers.models(), (x) => providers.billingOf(x.provider) === "local", cfg.model);
  if (!m) {
    if (cfg.setting === "model" || cfg.model) throw new Error(cfg.model ? `the model ${cfg.model} isn't available locally` : "no local model (Ollama) to find names with");
    return null;
  }
  const provider = providers.get(m.provider)!;
  return modelDetector(m, (req, signal) => provider.chat(req, signal), cfg.places);
};
const nameFinder = new NameFinder({
  detector: nameDetector,
  known: () => pseudonyms.knownNames(),
  add: (names, conversationId, engine) => pseudonyms.addFound(names, conversationId, engine),
  onError: (e) => {
    nameDetectionError = e;
  },
});
const applyNameDetection = () => {
  const on = settings.config.nameDetection.setting !== "off";
  if (!!pseudonyms.finder === on) return;
  pseudonyms.finder = on ? nameFinder : null;
  pseudonyms.invalidate();
};
applyNameDetection();
let extrasKey = workerExtras().join(",");
settings.on("change", () => {
  applyNameDetection();
  // GLiNER chosen or dropped: restart the worker with or without it
  const k = workerExtras().join(",");
  if (k !== extrasKey) {
    extrasKey = k;
    worker.stop();
    worker.start();
  }
});
const nameDetectionStatus = async () => {
  const setting = settings.config.nameDetection.setting;
  let det: Detector | null = null;
  let error = nameDetectionError;
  try {
    det = await nameDetector();
  } catch (err) {
    error = (err as Error).message;
  }
  const detail =
    setting === "off"
      ? "Off: only names on the list are masked."
      : det?.engine === "worker"
        ? `GLiNER in the Python worker (${worker.status.capabilities?.ner ?? ""}).`
        : det?.engine === "model"
          ? `${det.model?.replace(/^[^:]+:/, "")}, a local model on this computer.`
          : setting === "worker" && worker.status.state === "starting"
            ? "The Python worker is starting (the first start with GLiNER installs it; this takes a few minutes)."
            : "No engine available: only names on the list are masked.";
  return NameFinder.status(setting, det, detail, error);
};
/** The map for what a chat hides from a provider: names and/or identifiers (chat, else project), non-local, something to replace. */
const privacy = (conv: PrivacyConv, providerId: string) => {
  const parts = privacyParts(conv, conv.projectId && projects.exists(conv.projectId) ? projects.get(conv.projectId) : null);
  if ((!parts.names && !parts.mask) || providers.billingOf(providerId) === "local") return null;
  const map = pseudonyms.nameMap(parts);
  return map.size || map.detects ? map.scoped(conv.id ?? null) : null;
};
const mcp = new Mcp({ resolve: (ref) => secrets.resolve(ref).value, onChange: () => broadcast({ type: "mcp_changed" }) });
void mcp.load().then(() => mcp.watch());
const memory = new Memory(undefined, () => broadcast({ type: "memory_changed" }));
const context = new ContextService({
  skills,
  privacy,
  memory,
  store,
  providers,
  projects,
  documents,
  projectDocs,
  stats,
  files: uploads,
  config: () => settings.config,
  globalPrompt: () => {
    const text = readGlobalAgentsMd();
    return text ? renderVars(stripComments(text).trim(), promptVars({ userName: settings.config.userName })) || null : null;
  },
});
watchHome();
const ctx = {
  store,
  providers,
  projects,
  documents,
  projectDocs,
  uploads,
  library,
  skills,
  mcp,
  memory,
  privacy,
  context,
  search: () => searchSettings(settings, secrets),
  researchBudget: () => researchBudgetFrom(settings.data("config") as Record<string, unknown>),
  researchReviewPlan: () => ((settings.data("config") as { research?: { reviewPlan?: unknown } }).research?.reviewPlan ?? false) === true,
  research: new ResearchJobs({
    store,
    documents,
    dataDir: DATA_DIR,
    resolve: (ref) => resolveModel(providers, ref),
    billing: (id) => providers.billingOf(id),
    options: (ref) => {
      const o = providers.override(ref);
      const anthropic = providers.typeOf(ref.slice(0, ref.indexOf(":"))) === "anthropic";
      return { keepAlive: o?.keepAlive, numCtx: o?.numCtx, temperature: o?.temperature, maxOutputTokens: o?.maxOutputTokens ?? (anthropic ? providers.config.maxOutputTokens : undefined) };
    },
    search: async (q, signal) => {
      const r = await webSearch(q, searchSettings(settings, secrets), { limit: 8, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) });
      return { provider: r.provider, results: r.results };
    },
    fetchPage: (url, signal) => fetchPageText(url, { signal }),
    budgetBlock: (providerId, projectId) => {
      const hit = stats
        .budgets(settings.config.budgets)
        .find((b) => b.exceeded && (b.scope === "total" || (b.scope === "provider" && b.id === providerId) || (b.scope === "project" && b.id === projectId)));
      if (!hit) return null;
      const which = hit.scope === "total" ? "" : `${hit.id} `;
      return `the ${hit.period === "day" ? "daily" : "monthly"} ${which}budget ($${hit.limitUsd}) is used up`;
    },
    documentChanged: (id, versionId, content) => documentChanged({ documents, projectDocs }, id, versionId, content),
    names: (parts, conversationId) => {
      const map = pseudonyms.nameMap(parts);
      return map.size || map.detects ? map.scoped(conversationId ?? null) : null;
    },
  }),
};
void ctx.research.resumeInterrupted();

const app = new Hono();
app.use("*", loopbackOnly);

app.get("/api/info", async (c) => {
  const info: AppInfo = {
    version: VERSION,
    home: HOME,
    defaultModel: settings.config.defaultModel,
    defaultEffort: settings.config.defaultEffort,
    providers: await providers.statuses(),
    search: { provider: activeSearchProvider(ctx.search()) },
  };
  return c.json(info);
});

mountSettingsRoutes(app, settings, secrets, providers);
mountProjectRoutes(app, projects, store);
mountFileRoutes(app, store);
mountDocumentRoutes(app, { store, documents, projectDocs, projects });
mountStatsRoutes(app, { store, stats, settings });
mountStarRoutes(app, { store });
mountMemoryRoutes(app, { memory, enabled: () => settings.config.memoryEnabled, projectExists: (id) => projects.exists(id) });
mountVoiceRoutes(app, new Voice(() => settings.config.voice));
app.get("/api/chats/search", (c) => c.json(store.searchChats(c.req.query("q") ?? "")));
mountOllamaRoutes(app, providers);
mountUploadRoutes(app, uploads, worker);
mountLibraryRoutes(app, library, settings);
mountMcpRoutes(app, { mcp, policies: () => settings.config.toolPolicies });
mountAgentRoutes(app, store);
mountPseudonymRoutes(app, { pseudonyms, store, providers, uploads, defaultModel: () => settings.config.defaultModel ?? null, detection: nameDetectionStatus });
mountResearchRoutes(app, { jobs: ctx.research, store });
mountSkillRoutes(app, { skills, store, settings, projectExists: (id) => projects.exists(id) });
app.get("/api/tools", (c) => c.json(toolInfos(settings.config.toolPolicies, { search: !!activeSearchProvider(ctx.search()), library: library.ready() })));
app.put("/api/tools/:name/policy", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { policy?: string } | null;
  const name = c.req.param("name");
  if (!body?.policy || !["auto", "ask", "deny"].includes(body.policy) || !/^[A-Za-z0-9_-]{1,64}$/.test(name)) return c.json({ error: "policy must be auto, ask or deny" }, 400);
  try {
    settings.apply("config", [{ path: ["tools", name], value: body.policy }]);
  } catch (err) {
    return c.json({ error: (err as Error).message }, 400);
  }
  return c.json(toolInfos(settings.config.toolPolicies, { search: !!activeSearchProvider(ctx.search()), library: library.ready() }));
});
app.post("/api/tool-approvals/:id", (c) => handleApproval(c, ctx));
app.post("/api/context", (c) => handleContext(c, ctx));
app.post("/api/conversations/:id/compact", (c) => handleCompact(c, ctx));

app.get("/api/models", async (c) => c.json(await providers.models(c.req.query("refresh") === "1")));

app.get("/api/conversations", (c) => c.json(store.listConversations()));

app.get("/api/conversations/:id", (c) => {
  const conversation = store.getConversation(c.req.param("id"));
  if (!conversation) return c.json({ error: "not found" }, 404);
  let origin: ConversationDetail["origin"] = null;
  if (conversation.branchedFrom) {
    const node = store.getNode(conversation.branchedFrom);
    const originConv = node ? store.getConversation(node.conversationId) : undefined;
    origin = node
      ? { conversationId: node.conversationId, title: originConv?.title ?? null, nodeId: node.id }
      : null;
  }
  const detail: ConversationDetail = { conversation, nodes: store.visibleNodes(conversation), origin };
  return c.json(detail);
});

app.patch("/api/conversations/:id", (c) => handlePatchConversation(c, ctx));

app.delete("/api/conversations/:id", (c) =>
  store.deleteConversation(c.req.param("id")) ? c.body(null, 204) : c.json({ error: "not found" }, 404),
);

app.get("/api/conversations/:id/usage", (c) => c.json(store.usageTotals(c.req.param("id"))));

app.post("/api/messages", (c) => handleSend(c, ctx));
app.post("/api/nodes/:id/edit", (c) => handleEdit(c, ctx));
app.post("/api/nodes/:id/retry", (c) => handleRetry(c, ctx));
app.post("/api/nodes/:id/branch", (c) => handleBranch(c, ctx));
app.post("/api/nodes/:id/steer", (c) => handleSteer(c, ctx));
app.post("/api/nodes/:id/check-citations", (c) => handleCheckCitations(c, ctx));

app.all("/api/*", (c) => c.json({ error: "not found" }, 404));

// Production: serve the built web app (pnpm start). In dev, Vite serves it and proxies /api here.
const webDist = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../web/dist");
if (process.env.NODE_ENV === "production" && existsSync(webDist)) {
  const root = relative(process.cwd(), webDist) || ".";
  app.use("/*", serveStatic({ root }));
  app.get("*", serveStatic({ root, path: "index.html" }));
}

const { host, port } = settings.config;
serve({ fetch: app.fetch, hostname: host, port }, (addr) => {
  console.log(`myllama ${VERSION} listening on http://${host}:${addr.port}  (home: ${HOME}, secrets: ${secrets.backend})`);
});

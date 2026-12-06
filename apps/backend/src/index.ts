// The server (ARCH.md §1, §10.2): the kernel everything shares, then the features in order
// (features/index.ts), each adding its routes, tools, hooks and services.
import { existsSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { DATA_DIR, FILE_NAMES, HOME, Settings, ensureDataDir } from "./config.ts";
import { Store } from "@myllama/store/db";
import { Documents } from "@myllama/documents/documents";
import { allFeatures } from "./features/index.ts";
import { loadFeatures, type Kernel } from "./kernel/feature.ts";
import { HookBus } from "@myllama/kernel/hooks";
import { mountServiceRoutes, ServiceRegistry } from "@myllama/kernel/services";
import { costOf } from "@myllama/stats/pricing";
import { modelCalls } from "./modelCalls.ts";
import { ProjectDocs } from "./projectDocs.ts";
import { Projects, PROJECTS_DIR } from "./projects.ts";
import { Providers } from "./providers.ts";
import { Secrets } from "./secrets.ts";
import { loopbackOnly, sizeLimit } from "./security.ts";
import { LINK_MINUTES, LaunchToken, launchTokenGuard, mountSessionRoutes, openOnStart } from "./launchToken.ts";
import { Stats } from "@myllama/stats/stats";
import { Scratch } from "@myllama/retrieval/scratch";
import { Workflows } from "@myllama/agents/workflows";
import { Uploads } from "@myllama/retrieval/uploads";
import { Worker } from "@myllama/retrieval/worker";
import { HttpError } from "@myllama/extension-api/http";

// the release version, kept in the root package.json (just release checks it matches the tag)
const VERSION: string = JSON.parse(readFileSync(fileURLToPath(new URL("../../../package.json", import.meta.url)), "utf8")).version;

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
const worker = new Worker(DATA_DIR, () => settings.config.workerEnabled);

// What every feature shares; the library, skills, MCP, research and the context service are set by
// their features as they start.
const kernel = {
  version: VERSION,
  settings,
  secrets,
  store,
  providers,
  projects: new Projects(),
  documents: new Documents(store.db),
  projectDocs: new ProjectDocs(PROJECTS_DIR),
  stats: new Stats(store.db),
  worker,
  uploads: new Uploads(store.db, DATA_DIR, worker),
  hooks: new HookBus(),
  services: new ServiceRegistry(),
  scratch: new Scratch(store.db),
  workflows: new Workflows(),
  provided: {},
} as Kernel;
// every model call, a chat's reply included: masked, within the budgets, counted (modelCalls.ts)
kernel.calls = modelCalls({ providers, store, hooks: kernel.hooks, budgets: () => kernel.stats.budgets(settings.config.budgets) });
// sound files you attach are transcribed by the voice extension when it runs (M31)
kernel.uploads.transcriber = () => kernel.provided.transcriber;

const app = new Hono();
// a route that throws HttpError (a body that doesn't fit, a chat not found) answers with its status
app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message }, err.status);
  console.error(err);
  return c.text("Internal Server Error", 500);
});
// in development the UI is Vite's port
const uiPort = process.env.NODE_ENV === "production" ? settings.config.port : Number(process.env.MYLLAMA_WEB_PORT) || 5173;
// requests from myllama's own pages only (its ports, not other pages on localhost), of a bounded size
app.use("*", loopbackOnly({ ports: () => [...new Set([uiPort, settings.config.port])] }));
app.use("*", sizeLimit);
// the launch token (M26): /api answers only browsers that opened myllama from its link
const launchToken = new LaunchToken(join(DATA_DIR, "launch-token"), settings.config.port);
const tokenOn = () => settings.config.launchToken;
app.use("*", launchTokenGuard(launchToken, tokenOn));
mountSessionRoutes(app, launchToken, tokenOn, { uiPorts: [...new Set([uiPort, settings.config.port])] });
const features = await loadFeatures(kernel, app, await allFeatures(), settings.config.disabledFeatures);
// turning a feature off in config.yaml takes effect at once (turning one on that didn't start needs a restart)
settings.on("change", () => features.setDisabled(settings.config.disabledFeatures));
// started after the features said which optional parts they need (GLiNER…)
worker.start();
mountServiceRoutes(app, kernel.services);
app.get("/api/features", (c) =>
  c.json(
    features.infos().map((f) => ({
      ...f,
      hooks: kernel.hooks
        .describe()
        .filter((h) => h.features.includes(f.id))
        .map((h) => h.hook),
    })),
  ),
);
app.all("/api/*", (c) => c.json({ error: "not found" }, 404));

let stopping = false;
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    void features.stop().finally(() => process.exit(0));
    // don't hang on a service that won't stop
    setTimeout(() => process.exit(0), 3000).unref();
  });
process.on("exit", () => worker.stop());

// Production: serve the built web app (pnpm start). In dev, Vite serves it and proxies /api here.
const webDist = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../frontend/dist");
if (process.env.NODE_ENV === "production" && existsSync(webDist)) {
  const root = relative(process.cwd(), webDist) || ".";
  app.use("/*", serveStatic({ root }));
  app.get("*", serveStatic({ root, path: "index.html" }));
}

const { host, port } = settings.config;
serve({ fetch: app.fetch, hostname: host, port }, (addr) => {
  console.log(`myllama ${VERSION} listening on http://${host}:${addr.port}  (home: ${HOME}, secrets: ${secrets.backend})`);
  // a one-time code (M28): the log may be read by others, the token stays in its file
  if (tokenOn())
    console.log(
      `open myllama (this link works once, for ${LINK_MINUTES.printed} minutes; later: just open): ${launchToken.link(uiPort, LINK_MINUTES.printed * 60_000)}`,
    );
  void openOnStart(launchToken, { uiPort, tokenOn: tokenOn(), enabled: settings.config.openBrowser });
});

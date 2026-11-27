import { existsSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import type { AppInfo, ConversationDetail } from "@myllama/core";
import { handleBranch, handleEdit, handlePatchConversation, handleRetry, handleSend } from "./chat.ts";
import { HOME, ensureDataDir, loadConfig } from "./config.ts";
import { Store } from "./db.ts";
import { Providers } from "./providers.ts";
import { loopbackOnly } from "./security.ts";

const VERSION = "0.1.0";

const config = loadConfig();
for (const w of config.warnings) console.warn(`[config] ${w}`);
ensureDataDir();
const store = new Store();
const providers = new Providers(config);
const ctx = { store, providers };

const app = new Hono();
app.use("*", loopbackOnly);

app.get("/api/info", async (c) => {
  const info: AppInfo = { version: VERSION, home: HOME, defaultModel: config.defaultModel, providers: await providers.statuses() };
  return c.json(info);
});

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

app.all("/api/*", (c) => c.json({ error: "not found" }, 404));

// Production: serve the built web app (pnpm start). In dev, Vite serves it and proxies /api here.
const webDist = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../web/dist");
if (process.env.NODE_ENV === "production" && existsSync(webDist)) {
  const root = relative(process.cwd(), webDist) || ".";
  app.use("/*", serveStatic({ root }));
  app.get("*", serveStatic({ root, path: "index.html" }));
}

serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (addr) => {
  console.log(`myllama ${VERSION} listening on http://${config.host}:${addr.port}  (home: ${HOME}, ollama: ${config.ollamaBaseUrl})`);
});

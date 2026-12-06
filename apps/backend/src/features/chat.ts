// Chats (DESIGN.md §2, §3): conversations, sending and the reply loop, tools and their policies, the
// context meter and compaction. Last in the list: it uses what the other features set up, and steps
// into them only through the hook bus.
import type { AppInfo, ConversationDetail } from "@myllama/core";
import { handleApproval, handleBranch, handleEdit, handlePatchConversation, handleRetry, handleSend, handleSteer } from "../chat/index.ts";
import type { ChatCtx } from "../chat/models.ts";
import { handleCheckCitations } from "../routes/citationRoutes.ts";
import { handleRewrite } from "../chat/rewrite.ts";
import { handleOpenOffer } from "../chat/offers.ts";
import { followAnswer, onRunningChange, runningAnswer, runningAnswers, runningIn, stopAnswer } from "../chat/running.ts";
import { broadcast } from "@myllama/kernel/events";
import { handleCompact, handleContext } from "../routes/compactRoutes.ts";
import { HOME, readGlobalAgentsMd } from "../config.ts";
import { ContextService } from "../context.ts";
import type { Feature, Kernel } from "../kernel/feature.ts";
import { promptVars, renderVars, stripComments } from "../projects.ts";
import type { PrivacyConv } from "@myllama/privacy/pseudonyms";
import { researchBudgetFrom } from "@myllama/research/research";
import { activeSearchProvider, searchSettings } from "../search.ts";
import { toolInfos } from "@myllama/tools/tools";

export function chatFeature(): Feature {
  let ctx: ChatCtx;
  return {
    id: "chat",
    title: "Chats",
    init(k: Kernel) {
      const { settings, secrets, hooks } = k;
      const privacy = (conv: PrivacyConv, providerId: string) => hooks.first("privacy", { conv, providerId });
      k.context = new ContextService({
        skills: k.skills,
        privacy,
        contribute: (scope) => hooks.collect("context", scope),
        store: k.store,
        providers: k.providers,
        projects: k.projects,
        documents: k.documents,
        projectDocs: k.projectDocs,
        stats: k.stats,
        files: k.uploads,
        config: () => settings.config,
        globalPrompt: () => {
          const text = readGlobalAgentsMd();
          return text ? renderVars(stripComments(text).trim(), promptVars({ userName: settings.config.userName })) || null : null;
        },
      });
      ctx = {
        store: k.store,
        providers: k.providers,
        calls: k.calls,
        projects: k.projects,
        documents: k.documents,
        projectDocs: k.projectDocs,
        uploads: k.uploads,
        library: k.library,
        skills: k.skills,
        mcp: k.mcp,
        hooks,
        scratch: k.scratch,
        workflows: k.workflows,
        privacy,
        context: k.context,
        // deep research comes from its extension, when that is on (M34)
        research: () => k.provided.research,
        search: () => searchSettings(settings, secrets),
        researchBudget: () => researchBudgetFrom(settings.data("config") as Record<string, unknown>),
        researchClarify: () => (settings.data("config") as { research?: { clarify?: unknown } }).research?.clarify !== "off",
        researchReviewPlan: () => ((settings.data("config") as { research?: { reviewPlan?: unknown } }).research?.reviewPlan ?? false) === true,
      };
    },
    routes(app, k) {
      const { store, providers, settings, hooks } = k;
      app.get("/api/info", async (c) => {
        const info: AppInfo = {
          version: k.version,
          home: HOME,
          defaultModel: settings.config.defaultModel,
          defaultEffort: settings.config.defaultEffort,
          providers: await providers.statuses(),
          search: { provider: activeSearchProvider(ctx.search()) },
        };
        return c.json(info);
      });
      const tools = () => toolInfos(settings.config.toolPolicies, { search: !!activeSearchProvider(ctx.search()) });
      app.get("/api/tools", (c) => c.json(tools()));
      app.put("/api/tools/:name/policy", async (c) => {
        const body = (await c.req.json().catch(() => null)) as { policy?: string } | null;
        const name = c.req.param("name");
        if (!body?.policy || !["auto", "ask", "deny"].includes(body.policy) || !/^[A-Za-z0-9_-]{1,64}$/.test(name))
          return c.json({ error: "policy must be auto, ask or deny" }, 400);
        try {
          settings.apply("config", [{ path: ["tools", name], value: body.policy }]);
        } catch (err) {
          return c.json({ error: (err as Error).message }, 400);
        }
        return c.json(tools());
      });
      app.post("/api/tool-approvals/:id", (c) => handleApproval(c, ctx));
      app.post("/api/context", (c) => handleContext(c, ctx));
      app.post("/api/conversations/:id/compact", (c) => handleCompact(c, ctx));
      app.get("/api/workflows", (c) => c.json(k.workflows.list(c.req.query("projectId") || null)));
      app.get("/api/models", async (c) => c.json(await providers.models(c.req.query("refresh") === "1")));
      app.get("/api/conversations", (c) => c.json(store.listConversations()));
      app.get("/api/conversations/:id", (c) => {
        const conversation = store.getConversation(c.req.param("id"));
        if (!conversation) return c.json({ error: "not found" }, 404);
        let origin: ConversationDetail["origin"] = null;
        if (conversation.branchedFrom) {
          const node = store.getNode(conversation.branchedFrom);
          const originConv = node ? store.getConversation(node.conversationId) : undefined;
          origin = node ? { conversationId: node.conversationId, title: originConv?.title ?? null, nodeId: node.id } : null;
        }
        const detail: ConversationDetail = {
          conversation,
          nodes: store.visibleNodes(conversation),
          origin,
          running: runningIn(conversation.id)?.nodeId ?? null,
        };
        return c.json(detail);
      });
      app.patch("/api/conversations/:id", (c) => handlePatchConversation(c, ctx));
      // answers run on the server (M33): which are running, follow one, stop one
      onRunningChange(() => broadcast({ type: "answers_changed" }));
      app.get("/api/answers/running", (c) => c.json(runningAnswers()));
      app.post("/api/answers/:id/follow", (c) => {
        const r = runningAnswer(c.req.param("id"));
        return r ? followAnswer(c, r) : c.json({ error: "that answer isn't running" }, 404);
      });
      app.post("/api/rewrite", (c) => handleRewrite(c, ctx));
      app.post("/api/nodes/:id/offers/:index/open", (c) => handleOpenOffer(c, ctx));
      app.post("/api/nodes/:id/stop", (c) => (stopAnswer(c.req.param("id")) ? c.json({ ok: true }) : c.json({ error: "that answer isn't running" }, 404)));
      app.delete("/api/conversations/:id", async (c) => {
        const conv = store.getConversation(c.req.param("id"));
        if (!conv || !store.deleteConversation(conv.id)) return c.json({ error: "not found" }, 404);
        // memory and the graph let go of what only this chat supported (M41)
        await hooks.emit("conversation_deleted", { conversationId: conv.id, projectId: conv.projectId ?? null });
        return c.body(null, 204);
      });
      app.get("/api/conversations/:id/usage", (c) => c.json(store.usageTotals(c.req.param("id"))));
      app.post("/api/messages", (c) => handleSend(c, ctx));
      app.post("/api/nodes/:id/edit", (c) => handleEdit(c, ctx));
      app.post("/api/nodes/:id/retry", (c) => handleRetry(c, ctx));
      app.post("/api/nodes/:id/branch", (c) => handleBranch(c, ctx));
      app.post("/api/nodes/:id/steer", (c) => handleSteer(c, ctx));
      // keep a message word for word through compaction (M21)
      app.put("/api/nodes/:id/keep", async (c) => {
        const body = (await c.req.json().catch(() => null)) as { kept?: unknown } | null;
        if (typeof body?.kept !== "boolean") return c.json({ error: "kept (true or false) is needed" }, 400);
        const node = store.getNode(c.req.param("id"));
        if (!node || (node.role !== "user" && node.role !== "assistant")) return c.json({ error: "message not found" }, 404);
        return c.json(store.setKept(node.id, body.kept));
      });
      app.post("/api/nodes/:id/check-citations", (c) => handleCheckCitations(c, ctx));
    },
  };
}

// Statistics endpoints (DESIGN.md §11.6, §9).
import type { Context, Hono } from "hono";
import { z } from "zod";
import { activePath, type StatsFilter } from "@myllama/core";
import type { Settings } from "../config.ts";
import type { Store } from "@myllama/store/db";
import { type Stats, toCsv } from "@myllama/stats/stats";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function filterFrom(c: Context): StatsFilter {
  const q = (k: string) => c.req.query(k) || undefined;
  const f: StatsFilter = { provider: q("provider"), model: q("model"), project: q("project"), kind: q("kind") };
  if (q("from") && DATE.test(q("from")!)) f.from = q("from");
  if (q("to") && DATE.test(q("to")!)) f.to = q("to");
  const billing = q("billing");
  if (billing === "api" || billing === "local" || billing === "subscription") f.billing = billing;
  return f;
}

const Budgets = z.object({
  budgets: z.array(
    z.object({
      scope: z.enum(["total", "provider", "project"]),
      id: z.string().min(1).optional(),
      period: z.enum(["day", "month"]),
      limitUsd: z.number().positive(),
    }),
  ),
});

export function mountStatsRoutes(app: Hono, d: { store: Store; stats: Stats; settings: Settings }): void {
  const { store, stats, settings } = d;

  app.get("/api/stats/overview", (c) => c.json(stats.overview(filterFrom(c), c.req.query("stackBy") === "model" ? "model" : "provider")));

  app.get("/api/stats/conversations/:id", (c) => {
    const conv = store.getConversation(c.req.param("id"));
    if (!conv) return c.json({ error: "conversation not found" }, 404);
    const nodes = store.visibleNodes(conv);
    const leaf = c.req.query("leaf") || conv.activeLeafId;
    const path = leaf ? activePath(nodes, leaf).map((n) => n.id) : [];
    const own = nodes.filter((n) => n.conversationId === conv.id).map((n) => n.id);
    const branches = (
      store.db
        .prepare("SELECT c.id FROM conversations c JOIN nodes n ON c.branched_from = n.id WHERE n.conversation_id = ? AND c.id != ?")
        .all(conv.id, conv.id) as Array<{ id: string }>
    ).map((r) => r.id);
    return c.json(stats.conversation(conv.id, path, own, branches));
  });

  app.get("/api/stats/export", (c) => {
    const rows = stats.events(filterFrom(c));
    const stamp = new Date().toISOString().slice(0, 10);
    if (c.req.query("format") === "json") {
      return c.body(JSON.stringify(rows, null, 2), 200, {
        "content-type": "application/json",
        "content-disposition": `attachment; filename="myllama-usage-${stamp}.json"`,
      });
    }
    return c.body(toCsv(rows), 200, { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="myllama-usage-${stamp}.csv"` });
  });

  app.get("/api/stats/budgets", (c) => c.json(stats.budgets(settings.config.budgets)));

  app.put("/api/stats/budgets", async (c) => {
    const parsed = Budgets.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") }, 400);
    for (const b of parsed.data.budgets) if (b.scope !== "total" && !b.id) return c.json({ error: `a ${b.scope} budget needs a ${b.scope}` }, 400);
    try {
      settings.apply("config", [parsed.data.budgets.length ? { path: ["budgets"], value: parsed.data.budgets } : { path: ["budgets"], delete: true }]);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
    return c.json(stats.budgets(settings.config.budgets));
  });
}

// The wiki's endpoints (ROAD.md M44), under /api/ext/knowledge-graph/wiki. A request names its graph
// with ?graph=… or a project with ?project=… (that project's graph, else the default one); a
// snapshot has no wiki of its own, so the graph's is used.
import { HttpError, withErrors } from "@myllama/extension-api/http";
import type { Context, Hono } from "hono";
import type { Wiki } from "../wiki.ts";

export function mountWikiRoutes(app: Hono, of: () => Wiki | null, graphOf: (c: Context) => string | null): void {
  const route = (fn: (c: Context, graph: string, wiki: Wiki) => Promise<unknown>) => (c: Context) =>
    withErrors<null>(async (c) => {
      const wiki = of();
      if (!wiki) throw new HttpError(503, "the wiki hasn't started");
      const graph = graphOf(c);
      if (!graph) throw new HttpError(404, "no such graph");
      return c.json(await fn(c, graph, wiki));
    })(c, null);

  app.get(
    "/wiki",
    route(async (_c, graph, wiki) => ({ graph, pages: wiki.list(graph), status: wiki.status() })),
  );
  app.get(
    "/wiki/pages/:entity",
    route(async (c, graph, wiki) => ({ page: wiki.page(graph, c.req.param("entity")!) })),
  );
  app.post(
    "/wiki/pages/:entity",
    route(async (c, graph, wiki) => {
      wiki.add(graph, c.req.param("entity")!);
      return { ok: true };
    }),
  );
  app.delete(
    "/wiki/pages/:entity",
    route(async (c, graph, wiki) => {
      wiki.remove(graph, c.req.param("entity")!);
      return { ok: true };
    }),
  );
  app.post(
    "/wiki/update",
    route(async (_c, graph, wiki) => {
      wiki.schedule(graph);
      return { status: wiki.status() };
    }),
  );
  app.post(
    "/wiki/stop",
    route(async (_c, _g, wiki) => {
      wiki.stop();
      return { status: wiki.status() };
    }),
  );
}

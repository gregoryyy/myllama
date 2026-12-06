// Reading the graph (ROAD.md M15), under /api/ext/knowledge-graph:
//   GET  /entities            ?q=&type=&limit=  entities
//   GET  /entities/:id        one entity with its relations and where it was found
//   GET  /merges              names that may be one thing;  POST /merges/:id { decision: merge|keep }
//   GET  /schema, PUT /schema { terms }  classes and predicates that steer extraction
//   POST /marks               { projectId?, texts }  the entities answers name (M43)
import { HttpError, parse } from "@myllama/extension-api/http";
import type { ExtensionContext } from "@myllama/extension-api/server";
import type { Hono } from "hono";
import { z } from "zod";
import { readProjectSelection } from "../basis.ts";
import { marksIn } from "../context.ts";
import type { Graphs } from "../graphs.ts";
import { fileNamer } from "../fileNames.ts";
import { sourceUrl } from "../sources.ts";
import type { GraphStore, Mention } from "../store.ts";
import type { Wiki } from "../wiki.ts";
import { type RequestKit, route } from "./kit.ts";

const Decide = z.object({ decision: z.enum(["merge", "keep"]) });
const Schema = z.object({
  terms: z
    .array(
      z.object({
        kind: z.enum(["class", "predicate"]),
        name: z.string().min(1).max(60),
        label: z.string().max(200).nullable().optional(),
        description: z.string().max(500).nullable().optional(),
        parent: z.string().max(60).nullable().optional(),
      }),
    )
    .max(2000),
});
const MarksBody = z.object({
  projectId: z.string().nullable().optional(),
  texts: z.array(z.object({ id: z.string(), text: z.string().max(100_000) })).max(200),
});

interface Deps {
  ctx: Pick<ExtensionContext, "library" | "home">;
  graphs: Pick<Graphs, "get" | "defaultId" | "usesOntology">;
  wiki: Wiki | null;
  /** the graph chats use */
  chatStore: () => GraphStore;
  /** a project's graph (its research selection, else the default) */
  projectStore: (projectId: string) => GraphStore | null;
  kit: RequestKit;
}

export function mountEntityRoutes(app: Hono, d: Deps): void {
  const { ctx, graphs, wiki, chatStore, projectStore } = d;
  const { pick, changed } = d.kit;
  const name = () => fileNamer(ctx);
  // the entities answers name, for marking them (M43): by answer, in the chat's graph
  app.post(
    "/marks",
    route(async (c) => {
      const b = await parse(c, MarksBody);
      const store = (b.projectId ? projectStore(b.projectId) : null) ?? chatStore();
      const info = graphs.get(b.projectId ? (readProjectSelection(ctx.home, b.projectId).graph ?? graphs.defaultId()) : graphs.defaultId()) ?? null;
      if (!store.stats().entities) return { graph: info?.id ?? null, marks: {} };
      const n = name();
      return { graph: info?.id ?? null, marks: Object.fromEntries(b.texts.map((t) => [t.id, marksIn(store, t.text, n)])) };
    }),
  );
  app.get(
    "/entities",
    route(async (c) => {
      const { store } = pick(c);
      const q = c.req.query("q") ?? "";
      const type = c.req.query("type") || undefined;
      const limit = Math.min(500, Number(c.req.query("limit")) || 200);
      return {
        entities: q.trim() ? store.search(q, { type, limit }) : store.entities({ type, limit }),
      };
    }),
  );
  app.get(
    "/entities/:id",
    route(async (c) => {
      const { store } = pick(c);
      const e = store.entity(c.req.param("id")!);
      if (!e) throw new HttpError(404, "no such entity");
      const n = name();
      const withFile = (m: Mention) => ({
        ...m,
        file: n(m.fileId),
        url: sourceUrl(m.fileId, m.page, m.quote),
      });
      return {
        entity: e,
        relations: store.neighbors(e.id, 200).map((r) => ({
          ...r,
          mentions: store.mentionsOf(r.id, 3).map(withFile),
        })),
        mentions: store.mentionsOf(e.id, 50).map(withFile),
      };
    }),
  );
  app.get(
    "/merges",
    route(async (c) => ({ merges: pick(c).store.merges() })),
  );
  app.post(
    "/merges/:id",
    route(async (c) => {
      const { store } = pick(c, true);
      const { decision } = await parse(c, Decide);
      const pair = store.merges().find((m) => m.id === Number(c.req.param("id")));
      const kept = store.decideMerge(Number(c.req.param("id")), decision);
      // a page of the one folded in goes to the one kept (M44)
      if (kept && pair && decision === "merge") wiki?.merged(pick(c).id, kept.id, kept.id === pair.a.id ? pair.b.id : pair.a.id);
      changed();
      return { kept };
    }),
  );
  app.get(
    "/schema",
    route(async (c) => ({ terms: pick(c).store.schema() })),
  );
  app.put(
    "/schema",
    route(async (c) => {
      const { id, store } = pick(c, true);
      const { terms } = await parse(c, Schema);
      store.setSchema(
        terms.map((t) => ({
          kind: t.kind,
          name: t.name,
          label: t.label ?? null,
          description: t.description ?? null,
          parent: t.parent ?? null,
        })),
      );
      // edited by hand: no longer a version of an imported ontology
      graphs.usesOntology(id, null);
      return { terms: store.schema() };
    }),
  );
}

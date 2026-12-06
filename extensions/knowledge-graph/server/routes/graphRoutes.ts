// The graph's summary, and the named graphs with their snapshots (ROAD.md M16), under
// /api/ext/knowledge-graph:
//   GET  /                    counts, types, the run's state, the schema
//   GET  /graphs                  graphs with their snapshots, imported ontologies, vaults, RDF formats
//   POST /graphs { name }  ·  PATCH /graphs/:id { name?, isDefault? }  ·  DELETE /graphs/:id
//   POST /graphs/:id/snapshots { label? }  ·  DELETE /graphs/:id/snapshots/:sid
import { HttpError, parse } from "@myllama/extension-api/http";
import type { ExtensionContext } from "@myllama/extension-api/server";
import type { Hono } from "hono";
import { z } from "zod";
import type { Graphs } from "../graphs.ts";
import type { ExtractionRuns } from "../job.ts";
import { vaults } from "../vault.ts";
import { type RequestKit, route } from "./kit.ts";

const NewGraph = z.object({ name: z.string().min(1).max(80) });
const EditGraph = z.object({ name: z.string().min(1).max(80).optional(), isDefault: z.literal(true).optional() });
const NewSnapshot = z.object({ label: z.string().max(120).optional() });

interface Deps {
  ctx: Pick<ExtensionContext, "library" | "provided">;
  graphs: Graphs;
  runs: Pick<ExtractionRuns, "status">;
  kit: RequestKit;
}

export function mountGraphRoutes(app: Hono, d: Deps): void {
  const { ctx, graphs, runs } = d;
  const { pick, idle, changed } = d.kit;
  app.get(
    "/",
    route(async (c) => {
      const { info, snap, store } = pick(c);
      return {
        ...store.stats(),
        types: store.typeTree(),
        run: runs.status(),
        schema: store.schema(),
        imported: store.importedCounts(),
        graph: info,
        snapshot: snap,
        readOnly: !!snap,
      };
    }),
  );

  app.get(
    "/graphs",
    route(async () => ({
      graphs: graphs.list(),
      default: graphs.defaultId(),
      ontologies: graphs.ontologies(),
      vaults: vaults(ctx.library),
      rdf: ctx.provided("rdf")?.formats ?? null,
    })),
  );
  app.post(
    "/graphs",
    route(async (c) => {
      const { name: n } = await parse(c, NewGraph);
      const g = graphs.create(n);
      changed();
      return { graph: g };
    }),
  );
  app.patch(
    "/graphs/:id",
    route(async (c) => {
      const id = c.req.param("id")!;
      if (!graphs.get(id)) throw new HttpError(404, "no such graph");
      const b = await parse(c, EditGraph);
      if (b.name) graphs.rename(id, b.name);
      if (b.isDefault) graphs.setDefault(id);
      changed();
      return { graph: graphs.get(id) };
    }),
  );
  app.delete(
    "/graphs/:id",
    route(async (c) => {
      const id = c.req.param("id")!;
      idle(id);
      try {
        graphs.remove(id);
      } catch (e) {
        throw new HttpError(409, (e as Error).message);
      }
      changed();
      return { ok: true };
    }),
  );
  app.post(
    "/graphs/:id/snapshots",
    route(async (c) => {
      const id = c.req.param("id")!;
      if (!graphs.get(id)) throw new HttpError(404, "no such graph");
      idle(id);
      const { label } = await parse(c, NewSnapshot);
      try {
        const snap = graphs.snapshot(id, label);
        changed();
        return { snapshot: snap };
      } catch (e) {
        throw new HttpError(409, (e as Error).message);
      }
    }),
  );
  app.delete(
    "/graphs/:id/snapshots/:sid",
    route(async (c) => {
      graphs.removeSnapshot(c.req.param("id")!, c.req.param("sid")!);
      changed();
      return { ok: true };
    }),
  );
}

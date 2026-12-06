// Imported ontologies and the one a graph uses (ROAD.md M16), under /api/ext/knowledge-graph:
//   POST /ontologies { name, file, content }  import (a new version of that name)  ·  DELETE /ontologies/:id/:version
//   POST /ontology { id, version } | { id: null }  use an ontology version in the graph (or none)
import { HttpError, parse } from "@myllama/extension-api/http";
import type { ExtensionContext } from "@myllama/extension-api/server";
import type { Hono } from "hono";
import { z } from "zod";
import type { Graphs } from "../graphs.ts";
import { applyOntology, formatOf, fromCsv, fromTriples } from "../ontology.ts";
import { type RequestKit, route } from "./kit.ts";

const Import = z.object({ name: z.string().min(1).max(120), file: z.string().min(1).max(200), content: z.string().min(1).max(20_000_000) });
const UseOntology = z.object({ id: z.string().max(60).nullable(), version: z.number().int().min(1).optional() });

interface Deps {
  ctx: Pick<ExtensionContext, "provided">;
  graphs: Graphs;
  kit: RequestKit;
}

export function mountOntologyRoutes(app: Hono, d: Deps): void {
  const { ctx, graphs } = d;
  const { pick, idle, changed } = d.kit;
  app.post(
    "/ontologies",
    route(async (c) => {
      const b = await parse(c, Import);
      const format = formatOf(b.file);
      if (!format) throw new HttpError(400, "not a format myllama reads: .ttl, .nt, .trig, .nq, .rdf, .owl, .xml, .jsonld, .json or .csv");
      let o;
      try {
        if (format === "csv") o = fromCsv(b.content);
        else {
          const rdf = ctx.provided("rdf");
          if (!rdf) throw new Error("RDF files need the RDF parsers extension (Settings → Services); CSV term lists work without it");
          o = fromTriples(await rdf.parse(b.content, format));
        }
      } catch (e) {
        throw new HttpError(400, `couldn't read ${b.file}: ${(e as Error).message}`);
      }
      if (!o.classes.length && !o.predicates.length && !o.terms.length) throw new HttpError(400, `no classes, properties or terms in ${b.file}`);
      return { ontology: graphs.addOntology(b.name, format, b.file, o) };
    }),
  );
  app.delete(
    "/ontologies/:id/:version",
    route(async (c) => {
      graphs.removeOntology(c.req.param("id")!, Number(c.req.param("version")));
      return { ok: true };
    }),
  );
  app.post(
    "/ontology",
    route(async (c) => {
      const { id, store } = pick(c, true);
      idle(id);
      const b = await parse(c, UseOntology);
      if (!b.id) {
        store.clearImported();
        store.setSchema([]);
        graphs.usesOntology(id, null);
        changed();
        return { entities: 0, relations: 0 };
      }
      const o = graphs.ontology(b.id, b.version ?? 0);
      if (!o) throw new HttpError(404, "no such ontology version");
      const n = applyOntology(store, o);
      graphs.usesOntology(id, { id: b.id, version: b.version! });
      changed();
      return n;
    }),
  );
}

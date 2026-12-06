// Documents and exports from the graph (ROAD.md M15), each saying which graph, snapshot and ontology
// it came from, under /api/ext/knowledge-graph:
//   POST /documents           { kind: glossary|taxonomy|graph, title?, types?, around?, limit? }  a canvas document
//   GET  /export              ?format=ttl|jsonld|csv|graphml
import { HttpError, parse, withErrors } from "@myllama/extension-api/http";
import type { ExtensionContext } from "@myllama/extension-api/server";
import type { Hono } from "hono";
import { z } from "zod";
import { sourceLine } from "../graphs.ts";
import { fileNamer } from "../fileNames.ts";
import { glossary, graphDoc, taxonomy, toCsv, toGraphMl, toJsonLd, toTurtle } from "../outputs.ts";
import { type RequestKit, route } from "./kit.ts";

const Doc = z.object({
  kind: z.enum(["glossary", "taxonomy", "graph"]),
  title: z.string().max(200).optional(),
  types: z.array(z.string().max(40)).max(50).optional(),
  around: z.string().max(40).optional(),
  limit: z.number().int().min(1).max(1000).optional(),
  projectId: z.string().max(200).optional(),
  /** the chat it opens beside (M43: the graph around an entity an answer names) */
  conversationId: z.string().max(80).optional(),
});

interface Deps {
  ctx: Pick<ExtensionContext, "library" | "projects" | "documents" | "documentChanged">;
  kit: RequestKit;
}

export function mountExportRoutes(app: Hono, d: Deps): void {
  const { ctx } = d;
  const { pick } = d.kit;
  const name = () => fileNamer(ctx);
  app.post(
    "/documents",
    route(async (c) => {
      const { id, info, snap, store } = pick(c);
      const o = await parse(c, Doc);
      if (!store.stats().entities) throw new HttpError(409, "the graph is empty; extract from some library files first");
      if (o.projectId && !ctx.projects.exists(o.projectId)) throw new HttpError(404, "no such project");
      const title = o.title ?? (o.kind === "glossary" ? "Glossary" : o.kind === "taxonomy" ? "Taxonomy" : "Knowledge graph");
      const from = `From the ${sourceLine(info, snap)}.`;
      const content =
        o.kind === "glossary"
          ? glossary(store, name(), title).replace(/^(# .*\n)/, `$1\n*${from}*\n`)
          : o.kind === "taxonomy"
            ? taxonomy(store, name(), title).replace(/^(# .*\n)/, `$1\n*${from}*\n`)
            : JSON.stringify(
                {
                  ...graphDoc(store, {
                    title,
                    // a type includes the narrower ones under it (M16)
                    types: o.types?.flatMap((t) => store.subtypes(t)),
                    around: o.around,
                    limit: o.limit,
                  }),
                  source: { graph: id, snapshot: snap?.id ?? null, description: from },
                },
                null,
                2,
              );
      const doc = ctx.documents.create({
        title,
        type: o.kind === "graph" ? "graph" : "markdown",
        content,
        projectId: o.projectId,
        conversationId: o.conversationId ?? null,
        author: "model",
      });
      ctx.documentChanged(doc.document.id, doc.version.id, content);
      return { id: doc.document.id };
    }),
  );
  const exportGraph = withErrors<null>(async (c) => {
    const { id, info, snap, store } = pick(c);
    const format = c.req.query("format") ?? "ttl";
    const from = `From the ${sourceLine(info, snap)}, exported ${new Date().toISOString().slice(0, 16).replace("T", " ")}.`;
    const base = `knowledge-graph-${id}${snap ? `-${snap.id}` : ""}`;
    const file = (body: string, ext: string, mime: string) =>
      new Response(body, {
        headers: {
          "content-type": `${mime}; charset=utf-8`,
          "content-disposition": `attachment; filename="${base}.${ext}"`,
        },
      });
    if (format === "ttl") return file(`# ${from}\n${toTurtle(store)}`, "ttl", "text/turtle");
    if (format === "jsonld") {
      const doc = JSON.parse(toJsonLd(store)) as Record<string, unknown>;
      return file(JSON.stringify({ ...doc, "http://www.w3.org/2000/01/rdf-schema#comment": from }, null, 2), "jsonld", "application/ld+json");
    }
    if (format === "graphml")
      return file(toGraphMl(store).replace(/(<graphml[^>]*>)/, `$1\n<!-- ${from.replace(/--/g, "–")} -->`), "graphml", "application/xml");
    if (format === "csv") {
      const t = toCsv(store);
      return file(`# ${from}\n# entities\n${t.entities}\n\n# relations\n${t.relations}\n`, "csv", "text/csv");
    }
    throw new HttpError(400, "format: ttl, jsonld, csv or graphml");
  });
  app.get("/export", (c) => exportGraph(c, null));
}

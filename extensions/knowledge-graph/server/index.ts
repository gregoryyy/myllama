// The knowledge graph (ROAD.md M15): entities and relations extracted from library files, each tied to
// where it was found; a glossary, a taxonomy and an interactive graph from them; and two tools that let
// a chat answer from the graph. Routes, under /api/ext/knowledge-graph:
//   GET  /                    counts, types, the run's state, the schema
//   GET  /files               indexed library files with how far extraction got in each
//   GET  /models              models to extract with, and the default
//   POST /run                 { fileIds, model?, maxMinutes? }  start extracting
//   POST /stop                stop the run (a new run continues where it stopped)
//   DELETE /files/:id         take a file out of the graph
//   POST /clear               empty the graph
//   GET  /entities            ?q=&type=&limit=  entities
//   GET  /entities/:id        one entity with its relations and where it was found
//   GET  /merges              names that may be one thing;  POST /merges/:id { decision: merge|keep }
//   GET  /schema, PUT /schema { terms }  classes and predicates that steer extraction
//   POST /documents           { kind: glossary|taxonomy|graph, title?, types?, around?, limit? }  a canvas document
//   GET  /export              ?format=ttl|jsonld|csv|graphml
import { libraryUrl, type WebSource } from "@myllama/core";
import { HttpError, parse, withErrors } from "@myllama/extension-api/http";
import { defineExtension, type BuiltIn, type ExtensionContext } from "@myllama/extension-api/server";
import type { Context } from "hono";
import { z } from "zod";
import { graphPart, namedIn, otherNames } from "./context.ts";
import { ExtractionRuns, pendingUpdates } from "./job.ts";
import { glossary, graphDoc, taxonomy, toCsv, toGraphMl, toJsonLd, toTurtle, type FileName } from "./outputs.ts";
import { GraphStore, type Mention } from "./store.ts";

let store: GraphStore;
let runs: ExtractionRuns;

/** "report.pdf" for a library file id. */
function fileNamer(ctx: Pick<ExtensionContext, "library">): FileName {
  const cache = new Map<number, string>();
  return (id) => {
    let n = cache.get(id);
    if (n === undefined) {
      const f = ctx.library.file(id);
      n = f ? (f.rel.split("/").pop() ?? f.rel) : `file ${id}`;
      cache.set(id, n);
    }
    return n;
  };
}

/** A mention as an answer source, numbered [n] in the chat's sources. */
function cite(m: Mention, name: FileName, sources: WebSource[]): number {
  const src: WebSource = {
    title: `${name(m.fileId)}${m.page ? `, p. ${m.page}` : ""}`,
    url: libraryUrl(m.fileId, m.page, m.quote),
    snippet: m.quote,
  };
  // one source per file and page: the first quote found there is where its link opens
  let n = sources.findIndex((s) => s.title === src.title && s.url.split("?")[0] === src.url.split("?")[0]) + 1;
  if (!n) {
    sources.push(src);
    n = sources.length;
  }
  return n;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export function graphTools(ctx: Pick<ExtensionContext, "library">, get: () => GraphStore): BuiltIn[] {
  const unavailable = () => (get().stats().entities ? undefined : "the knowledge graph is empty (extract from library files on the Knowledge graph page)");
  return [
    {
      local: true,
      unavailable,
      info: {
        name: "graph_search",
        title: "Graph search",
        description: "The model looks up entities in the knowledge graph built from your library, with sources.",
      },
      def: {
        name: "graph_search",
        description:
          "Find entities (people, organizations, concepts, methods, terms…) in the knowledge graph extracted from the user's library, by name or words of their description, optionally of one type. Returns each entity's type, description, other names and numbered sources [n]. Use graph_neighbors next to see how an entity relates to others.",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "a name or a few words" },
            type: {
              type: "string",
              description: "only entities of this type (optional)",
            },
          },
          required: ["query"],
        },
      },
      async run(args, tc) {
        const query = str(args.query);
        if (!query)
          return {
            content: "Missing query.",
            summary: "Graph search without a query",
            isError: true,
          };
        const g = get();
        const name = fileNamer(ctx);
        const found = g.search(query, {
          type: str(args.type) || undefined,
          limit: 8,
        });
        const lines = found.map((e) => {
          const refs = g.mentionsOf(e.id, 3).map((m) => `[${cite(m, name, tc.sources)}]`);
          const aka = e.aliases.filter((a) => a !== e.label);
          const rels = g.neighbors(e.id, 100).length;
          return `- ${e.label} (${e.type})${aka.length ? `, also called ${aka.join(", ")}` : ""}: ${e.description ?? "no description"} — ${e.mentions} mention${e.mentions === 1 ? "" : "s"}, ${rels} relation${rels === 1 ? "" : "s"} ${refs.join("")}`;
        });
        return {
          content: lines.length
            ? `Entities in the knowledge graph:\n${lines.join("\n")}`
            : `Nothing in the knowledge graph matches "${query}". Try other words, or library_search for the text.`,
          summary: `Searched the knowledge graph for “${query}” · ${found.length} entit${found.length === 1 ? "y" : "ies"}`,
        };
      },
    },
    {
      local: true,
      unavailable,
      info: {
        name: "graph_neighbors",
        title: "Graph neighbours",
        description: "The model reads how an entity relates to others in the knowledge graph, with the quotes as sources.",
      },
      def: {
        name: "graph_neighbors",
        description:
          "The relations of one entity in the knowledge graph (e.g. X is_a Y, X uses Z), each with the quote from the library that states it as a numbered source [n]. Give the entity's name as graph_search returned it.",
        parameters: {
          type: "object",
          properties: {
            entity: { type: "string", description: "the entity's name" },
          },
          required: ["entity"],
        },
      },
      async run(args, tc) {
        const g = get();
        const asked = str(args.entity);
        const e = g.findByName(asked) ?? g.search(asked, { limit: 1 })[0] ?? null;
        if (!e)
          return {
            content: `No entity called "${asked}" in the knowledge graph. Use graph_search to find it.`,
            summary: `No entity “${asked}” in the graph`,
            isError: true,
          };
        const name = fileNamer(ctx);
        const ns = g.neighbors(e.id, 30);
        const lines = ns.map((n) => {
          const refs = g.mentionsOf(n.id, 2).map((m) => `[${cite(m, name, tc.sources)}]`);
          const fact = n.direction === "out" ? `${e.label} ${n.predicate.replace(/_/g, " ")} ${n.other.label}` : `${n.other.label} ${n.predicate.replace(/_/g, " ")} ${e.label}`;
          return `- ${fact}${n.confidence < 1 ? " (no quote found)" : ""} ${refs.join("")}`;
        });
        return {
          content: `${e.label} (${e.type})${e.description ? `: ${e.description}` : ""}\n${lines.length ? `Relations:\n${lines.join("\n")}` : "No relations to other entities yet."}`,
          summary: `Read the graph around “${e.label}” · ${ns.length} relation${ns.length === 1 ? "" : "s"}`,
        };
      },
    },
  ];
}

const Update = z.object({
  model: z.string().max(200).optional(),
  /** also the library files not in the graph yet */
  includeNew: z.boolean().optional(),
  /** read every file in the graph again from the start (after a new schema or model) */
  all: z.boolean().optional(),
});
const Run = z.object({
  fileIds: z.array(z.number().int()).min(1).max(5000),
  model: z.string().max(200).optional(),
  maxMinutes: z
    .number()
    .min(1)
    .max(24 * 60)
    .optional(),
});
const Decide = z.object({ decision: z.enum(["merge", "keep"]) });
const Schema = z.object({
  terms: z
    .array(
      z.object({
        kind: z.enum(["class", "predicate"]),
        name: z.string().min(1).max(60),
        label: z.string().max(200).nullable().optional(),
        description: z.string().max(500).nullable().optional(),
      }),
    )
    .max(500),
});
const Doc = z.object({
  kind: z.enum(["glossary", "taxonomy", "graph"]),
  title: z.string().max(200).optional(),
  types: z.array(z.string().max(40)).max(50).optional(),
  around: z.string().max(40).optional(),
  limit: z.number().int().min(1).max(1000).optional(),
  projectId: z.string().max(200).optional(),
});

export default defineExtension({
  init(ctx) {
    store = new GraphStore(ctx.db);
    runs = new ExtractionRuns(ctx, store);
  },
  hooks: (ctx) => ({
    // with the library on, a chat can also answer from the graph (when there is one)
    offer_tools: (s) => {
      if (!s.want.has("library_search") || !store.stats().entities) return;
      s.want.add("graph_search");
      s.want.add("graph_neighbors");
    },
    // …and every turn gets what the graph knows about the things its message names, whatever the model
    context: (s) => {
      if (!s.library || !s.query?.trim() || !store.stats().entities) return null;
      return { graph: graphPart(store, namedIn(store, s.query), fileNamer(ctx)) };
    },
    // library searches look for the other names of what they ask about
    expand_query: (s) => (store?.stats().entities ? otherNames(store, s.query) : []),
  }),
  tools: (ctx) => graphTools(ctx, () => store),
  stop: () => runs?.stop(),
  routes(app, ctx) {
    const name = () => fileNamer(ctx);
    // a handler whose result is sent as JSON (HttpErrors as JSON errors)
    const route = (fn: (c: Context) => Promise<unknown>) => (c: Context) => withErrors<null>(async (c) => c.json(await fn(c)))(c, null);

    app.get(
      "/",
      route(async () => ({
        ...store.stats(),
        types: store.types(),
        run: runs.status(),
        schema: store.schema(),
      })),
    );
    app.get(
      "/files",
      route(async () => {
        const states = new Map(store.files().map((f) => [f.fileId, f]));
        return {
          files: ctx.library.files({ status: "indexed", limit: 5000 }).map((f) => {
            const st = states.get(f.id);
            return {
              id: f.id,
              rel: f.rel,
              root: f.root,
              title: f.title ?? null,
              pages: f.pages ?? null,
              pieces: st?.pieces ?? null,
              done: st?.done ?? null,
            };
          }),
        };
      }),
    );
    app.get(
      "/models",
      route(async () => {
        const models = (await ctx.models.list()).filter((m) => m.capabilities.chat && !m.capabilities.embedding);
        return {
          default: (await runs.defaultModel())?.ref ?? null,
          models: models.map((m) => ({
            ref: m.ref,
            name: m.displayName,
            local: ctx.models.billing(m.provider) === "local",
          })),
        };
      }),
    );
    app.post(
      "/run",
      route(async (c) => {
        const body = await parse(c, Run);
        try {
          return await runs.start(body);
        } catch (e) {
          throw new HttpError(409, (e as Error).message);
        }
      }),
    );
    // update: drop files gone from the library, read changed and unfinished ones (and new ones, or all again)
    app.get(
      "/updates",
      route(async () => pendingUpdates(store, ctx.library)),
    );
    app.post(
      "/update",
      route(async (c) => {
        const body = await parse(c, Update);
        if (runs.running()) throw new HttpError(409, "an extraction is already running");
        const u = pendingUpdates(store, ctx.library);
        for (const id of u.removed) store.forgetFile(id);
        const fileIds = [...(body.all ? [...u.current, ...u.changed, ...u.unfinished] : [...u.changed, ...u.unfinished]), ...(body.includeNew ? u.fresh : [])];
        if (u.removed.length) ctx.broadcast({ type: "graph_changed" });
        if (!fileIds.length) return { removed: u.removed.length, run: null };
        try {
          return { removed: u.removed.length, run: await runs.start({ fileIds, model: body.model, force: body.all }) };
        } catch (e) {
          throw new HttpError(409, (e as Error).message);
        }
      }),
    );
    app.post(
      "/stop",
      route(async () => {
        runs.stop();
        return { ok: true };
      }),
    );
    app.delete(
      "/files/:id",
      route(async (c) => {
        if (runs.running()) throw new HttpError(409, "wait until the extraction has finished, or stop it");
        store.forgetFile(Number(c.req.param("id")));
        ctx.broadcast({ type: "graph_changed" });
        return { ok: true };
      }),
    );
    app.post(
      "/clear",
      route(async () => {
        if (runs.running()) throw new HttpError(409, "wait until the extraction has finished, or stop it");
        store.clear();
        ctx.broadcast({ type: "graph_changed" });
        return { ok: true };
      }),
    );
    app.get(
      "/entities",
      route(async (c) => {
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
        const e = store.entity(c.req.param("id")!);
        if (!e) throw new HttpError(404, "no such entity");
        const n = name();
        const withFile = (m: Mention) => ({
          ...m,
          file: n(m.fileId),
          url: libraryUrl(m.fileId, m.page, m.quote),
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
      route(async () => ({ merges: store.merges() })),
    );
    app.post(
      "/merges/:id",
      route(async (c) => {
        const { decision } = await parse(c, Decide);
        const kept = store.decideMerge(Number(c.req.param("id")), decision);
        ctx.broadcast({ type: "graph_changed" });
        return { kept };
      }),
    );
    app.get(
      "/schema",
      route(async () => ({ terms: store.schema() })),
    );
    app.put(
      "/schema",
      route(async (c) => {
        const { terms } = await parse(c, Schema);
        store.setSchema(
          terms.map((t) => ({
            kind: t.kind,
            name: t.name,
            label: t.label ?? null,
            description: t.description ?? null,
          })),
        );
        return { terms: store.schema() };
      }),
    );
    app.post(
      "/documents",
      route(async (c) => {
        const o = await parse(c, Doc);
        if (!store.stats().entities) throw new HttpError(409, "the graph is empty; extract from some library files first");
        if (o.projectId && !ctx.projects.exists(o.projectId)) throw new HttpError(404, "no such project");
        const title = o.title ?? (o.kind === "glossary" ? "Glossary" : o.kind === "taxonomy" ? "Taxonomy" : "Knowledge graph");
        const content =
          o.kind === "glossary"
            ? glossary(store, name(), title)
            : o.kind === "taxonomy"
              ? taxonomy(store, name(), title)
              : JSON.stringify(
                  graphDoc(store, {
                    title,
                    types: o.types,
                    around: o.around,
                    limit: o.limit,
                  }),
                  null,
                  2,
                );
        const doc = ctx.documents.create({
          title,
          type: o.kind === "graph" ? "graph" : "markdown",
          content,
          projectId: o.projectId,
          author: "model",
        });
        ctx.documentChanged(doc.document.id, doc.version.id, content);
        return { id: doc.document.id };
      }),
    );
    const exportGraph = withErrors<null>(async (c) => {
      const format = c.req.query("format") ?? "ttl";
      const file = (body: string, ext: string, mime: string) =>
        new Response(body, {
          headers: {
            "content-type": `${mime}; charset=utf-8`,
            "content-disposition": `attachment; filename="knowledge-graph.${ext}"`,
          },
        });
      if (format === "ttl") return file(toTurtle(store), "ttl", "text/turtle");
      if (format === "jsonld") return file(toJsonLd(store), "jsonld", "application/ld+json");
      if (format === "graphml") return file(toGraphMl(store), "graphml", "application/xml");
      if (format === "csv") {
        const t = toCsv(store);
        return file(`# entities\n${t.entities}\n\n# relations\n${t.relations}\n`, "csv", "text/csv");
      }
      throw new HttpError(400, "format: ttl, jsonld, csv or graphml");
    });
    app.get("/export", (c) => exportGraph(c, null));
  },
});

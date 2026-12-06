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
// Every route takes ?graph=<id>&snapshot=<id> (M16): which named graph, and a read-only snapshot of
// it; without them, the graph chats use. Graphs, snapshots, ontologies and vaults:
//   GET  /graphs                  graphs with their snapshots, imported ontologies, vaults, RDF formats
//   POST /graphs { name }  ·  PATCH /graphs/:id { name?, isDefault? }  ·  DELETE /graphs/:id
//   POST /graphs/:id/snapshots { label? }  ·  DELETE /graphs/:id/snapshots/:sid
//   POST /ontologies { name, file, content }  import (a new version of that name)  ·  DELETE /ontologies/:id/:version
import { Sources, sourceTitle, sourceUrl, setSources } from "./sources.ts";
//   POST /ontology { id, version } | { id: null }  use an ontology version in the graph (or none)
//   POST /vault/read { root }  ·  POST /vault/propose { root, folder, entityIds?, limit? }  ·  POST /vault/write { root, folder, notes }
import type { GraphChoice, GraphSelection, WebSource } from "@myllama/core";
import { HttpError, parse, withErrors } from "@myllama/extension-api/http";
import {
  defineExtension,
  type BuiltIn,
  type ContextContribution,
  type ContextScope,
  type ExtensionContext,
  type FactsPart,
  type GraphBasis,
  type GraphSetup,
} from "@myllama/extension-api/server";
import type { Context } from "hono";
import { z } from "zod";
import { globToRegExp, projectFile, readProjectSelection, selectBasis, Selection, writeProjectSelection } from "./basis.ts";
import { aboutIn, graphPart, marksIn, namedIn, otherNames } from "./context.ts";
import { Graphs, LIBRARY, type GraphInfo, type SnapshotInfo } from "./graphs.ts";
import { ChatFeed } from "./feed.ts";
import { ExtractionRuns, pendingUpdates } from "./job.ts";
import { applyOntology, formatOf, fromCsv, fromTriples } from "./ontology.ts";
import { glossary, graphDoc, places, taxonomy, toCsv, toGraphMl, toJsonLd, toTurtle, type FileName } from "./outputs.ts";
import { GraphStore, type Mention } from "./store.ts";
import { proposeNotes, readNotes, vaults, writeNotes } from "./vault.ts";
import { Wiki } from "./wiki.ts";
import { mountWikiRoutes } from "./wikiRoutes.ts";

let graphs: Graphs;
let runs: ExtractionRuns;
let feed: ChatFeed | null = null;
let wiki: Wiki | null = null;
let sources: Sources | null = null;

/** A deleted chat's facts leave every graph, with what only they supported (M41); wiki pages keep their text. */
function forgetChat(ctx: ExtensionContext, conversationId: string): boolean {
  const id = sources?.idOf(`chat:${conversationId}`) ?? null;
  if (id == null || !sources) return false;
  for (const g of graphs.list()) graphs.store(g.id).forgetFile(id);
  sources.remove(id);
  ctx.broadcast({ type: "graph_changed" });
  return true;
}
/** the graph chats use (with the Library on) */
const chatStore = () => graphs.store(graphs.defaultId());

/** "report.pdf" for a library file id; a chat's or document's title for another source. */
function fileNamer(ctx: Pick<ExtensionContext, "library">): FileName {
  const cache = new Map<number, string>();
  return (id) => {
    let n = cache.get(id);
    if (n === undefined) {
      const f = id >= 0 ? ctx.library.file(id) : null;
      n = sourceTitle(id) ?? (f ? (f.rel.split("/").pop() ?? f.rel) : `file ${id}`);
      cache.set(id, n);
    }
    return n;
  };
}

/** A mention as an answer source, numbered [n] in the chat's sources. */
function cite(m: Mention, name: FileName, sources: WebSource[]): number {
  const src: WebSource = {
    title: `${name(m.fileId)}${m.page ? `, p. ${m.page}` : ""}`,
    url: sourceUrl(m.fileId, m.page, m.quote),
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
              description: "only entities of this type or a narrower one under it (optional)",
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
          const fact =
            n.direction === "out"
              ? `${e.label} ${n.predicate.replace(/_/g, " ")} ${n.other.label}`
              : `${n.other.label} ${n.predicate.replace(/_/g, " ")} ${e.label}`;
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
        parent: z.string().max(60).nullable().optional(),
      }),
    )
    .max(2000),
});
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
const NewGraph = z.object({ name: z.string().min(1).max(80) });
const EditGraph = z.object({ name: z.string().min(1).max(80).optional(), isDefault: z.literal(true).optional() });
const NewSnapshot = z.object({ label: z.string().max(120).optional() });
const Import = z.object({ name: z.string().min(1).max(120), file: z.string().min(1).max(200), content: z.string().min(1).max(20_000_000) });
const UseOntology = z.object({ id: z.string().max(60).nullable(), version: z.number().int().min(1).optional() });
const VaultRead = z.object({ root: z.string().min(1).max(1000) });
const VaultPropose = z.object({
  root: z.string().min(1).max(1000),
  folder: z.string().min(1).max(300),
  entityIds: z.array(z.string().max(40)).max(500).optional(),
  limit: z.number().int().min(1).max(500).optional(),
});
const VaultWrite = z.object({
  root: z.string().min(1).max(1000),
  folder: z.string().min(1).max(300),
  notes: z.array(z.object({ path: z.string().min(1).max(500), before: z.string().nullable(), after: z.string().max(200_000) })).max(500),
});

/** "Library", "Deal room, snapshot 2026-12-01 10:30, ontology FIBO v2": where a document or export came from. */
export function sourceLine(g: GraphInfo, snap: SnapshotInfo | null): string {
  const onto = snap ? snap.ontology : g.ontology;
  return [`knowledge graph “${g.name}”`, snap ? `snapshot ${snap.label}` : null, onto ? `ontology ${onto.name} v${onto.version}` : null]
    .filter(Boolean)
    .join(", ");
}

/**
 * A project's own graph (M27): a graph of this name (reused if it exists) with the ontology imported
 * and in use, made the project's research basis, and the files extracted into it.
 */
async function setupProjectGraph(ctx: ExtensionContext, o: GraphSetup): Promise<{ graphId: string }> {
  if (runs.running()) throw new Error("an extraction is already running; wait for it or stop it on the Knowledge graph page");
  const info = graphs.list().find((g) => g.name === o.graph.trim()) ?? graphs.create(o.graph);
  if (o.ontology) {
    const format = formatOf(o.ontology.file);
    if (!format) throw new Error(`${o.ontology.file}: not a format myllama reads`);
    let parsed;
    if (format === "csv") parsed = fromCsv(o.ontology.content);
    else {
      const rdf = ctx.provided("rdf");
      if (!rdf) throw new Error("RDF ontologies need the RDF parsers extension; CSV term lists work without it");
      parsed = fromTriples(await rdf.parse(o.ontology.content, format));
    }
    const v = graphs.addOntology(o.ontology.name, format, o.ontology.file, parsed);
    applyOntology(graphs.store(info.id), parsed);
    graphs.usesOntology(info.id, { id: v.id, version: v.version });
  }
  writeProjectSelection(ctx.home, o.projectId, { ...(o.basis ?? {}), graph: info.id, snapshot: null });
  if (o.fileIds.length) await runs.start({ fileIds: o.fileIds, model: o.model ?? undefined, graph: info.id });
  ctx.broadcast({ type: "graph_changed" });
  return { graphId: info.id };
}

/** The graph a chat's confirmed facts and documents go into (M43): its project's (never a snapshot), else the default one. */
function writableGraph(ctx: ExtensionContext, projectId: string | null): { id: string; store: GraphStore } | null {
  const sel = projectId ? readProjectSelection(ctx.home, projectId) : {};
  const info = (sel.graph ? graphs.get(sel.graph) : null) ?? graphs.get(graphs.defaultId());
  return info ? { id: info.id, store: graphs.store(info.id) } : null;
}

/** The graph (or snapshot) a project's research uses: its default's, else the one chats use. */
/**
 * A turn's graph part: with the Library on, what the message names in the project's graph. In an
 * assistant project (M45) always, with what its words find too. The graphs of the projects it reads
 * (M45) come as facts under their own headings, each graph once.
 */
function graphContext(ctx: ExtensionContext, s: ContextScope): ContextContribution | null {
  if (!s.query?.trim()) return null;
  const assistant = !!(s.projectId && ctx.projects.info(s.projectId)?.assistant?.on);
  if (!s.library && !assistant) return null;
  const pick = (st: GraphStore) => (assistant ? aboutIn(st, s.query!) : namedIn(st, s.query!));
  const name = fileNamer(ctx);
  const own = projectGraph(ctx, s.projectId) ?? { key: graphs.defaultId(), store: chatStore() };
  const graph = own.store.stats().entities ? graphPart(own.store, pick(own.store), name, assistant ? 2000 : 800, true, assistant) : null;
  const facts: FactsPart[] = [];
  const seen = new Set([own.key]);
  for (const pid of s.projectId ? ctx.projects.reads(s.projectId) : []) {
    const g = projectGraph(ctx, pid);
    if (!g || seen.has(g.key) || !g.store.stats().entities) continue;
    seen.add(g.key);
    const part = graphPart(g.store, pick(g.store), name, assistant ? 1000 : 600, false, assistant);
    if (part)
      facts.push({
        title: `Knowledge graph of the project "${ctx.projects.info(pid)?.name ?? pid}"`,
        text: part.text,
        items: part.items,
        sources: part.sources,
        entities: part.entities,
      });
  }
  return graph || facts.length ? { graph, facts } : null;
}

/** A project's graph (its research selection, else the default) and a key that tells graphs apart. */
function projectGraph(ctx: ExtensionContext, projectId: string | null): { key: string; store: GraphStore } | null {
  const sel = projectId ? readProjectSelection(ctx.home, projectId) : {};
  const info = (sel.graph ? graphs.get(sel.graph) : null) ?? graphs.get(graphs.defaultId());
  if (!info) return null;
  const snap = sel.snapshot ? (info.snapshots.find((x) => x.id === sel.snapshot) ?? null) : null;
  return { key: `${info.id}@${snap?.id ?? ""}`, store: graphs.store(info.id, snap?.id ?? null) };
}

function projectStore(ctx: ExtensionContext, projectId: string | null): GraphStore | null {
  return projectGraph(ctx, projectId)?.store ?? null;
}

/**
 * The graph part a research question starts from: the run's choice, else the project's default, else
 * (outside projects) what the question names in the graph chats use.
 */
function basisFor(ctx: ExtensionContext, question: string, projectId: string | null, choice: GraphChoice): GraphBasis | null {
  if (choice === "none") return null;
  const sel: GraphSelection = choice === "default" ? (projectId ? readProjectSelection(ctx.home, projectId) : {}) : choice;
  const info = (sel.graph ? graphs.get(sel.graph) : null) ?? graphs.get(graphs.defaultId());
  if (!info) return null;
  const snap = sel.snapshot ? (info.snapshots.find((x) => x.id === sel.snapshot) ?? null) : null;
  const store = graphs.store(info.id, snap?.id ?? null);
  if (!store.stats().entities) return null;
  const globs = (sel.files ?? []).map(globToRegExp);
  const files = globs.length
    ? new Set(
        ctx.library
          .files({ status: "indexed", limit: 20_000 })
          .filter((f) => globs.some((g) => g.test(f.rel)))
          .map((f) => f.id),
      )
    : null;
  const from = sourceLine(info, snap);
  const b = selectBasis(store, question, sel, { fileName: fileNamer(ctx), files, from });
  return b ? { ...b, from } : null;
}

const MarksBody = z.object({
  projectId: z.string().nullable().optional(),
  texts: z.array(z.object({ id: z.string(), text: z.string().max(100_000) })).max(200),
});

export default defineExtension({
  init(ctx) {
    graphs = new Graphs(ctx.db, ctx.dataDir, new GraphStore(ctx.db));
    const src = new Sources(ctx.db);
    sources = src;
    setSources(src);
    // chats deleted while this was off leave the graph now
    setTimeout(() => {
      try {
        for (const key of src.keys("chat")) if (!ctx.chats.getConversation(key.slice(5))) forgetChat(ctx, key.slice(5));
      } catch (e) {
        console.warn(`[knowledge-graph] ${(e as Error).message}`);
      }
    }, 0);
    // deep research starts from a part of a graph (M17)
    ctx.provide("knowledgeGraph", {
      basis: (question, o) => basisFor(ctx, question, o.projectId, o.choice ?? "default"),
      named: (text, o) => {
        const store = projectStore(ctx, o.projectId);
        return store?.stats().entities ? namedIn(store, text, o.max ?? 8).map((e) => e.label) : [];
      },
      setup: (o) => setupProjectGraph(ctx, o),
      fromChat: (o) => {
        feed?.fromChat(o);
        // the pages of what a chat confirmed follow (M44)
        const g = writableGraph(ctx, o.projectId);
        if (g) wiki?.schedule(g.id);
      },
      extraction: () => {
        const r = runs.status();
        return { status: r.status, graph: r.graph, done: r.done, total: r.total, errors: r.errors, note: r.note };
      },
      entities: (projectId, o) => {
        const store = projectStore(ctx, projectId);
        if (!store) return [];
        const name = fileNamer(ctx);
        const types = o.types?.length ? [...new Set(o.types.flatMap((t) => store.subtypes(t)))] : null;
        const list = types ? types.flatMap((t) => store.entities({ type: t, limit: o.limit ?? 50 })) : store.entities({ limit: o.limit ?? 50 });
        return [...new Map(list.map((e) => [e.id, e])).values()]
          .sort((a, b) => b.mentions - a.mentions)
          .slice(0, o.limit ?? 50)
          .map((e) => ({
            label: e.label,
            type: e.type,
            description: e.description,
            places: places(store, e.id, 2).map((m) => ({
              title: `${name(m.fileId)}${m.page ? `, p. ${m.page}` : ""}`,
              url: sourceUrl(m.fileId, m.page, m.quote),
              snippet: m.quote,
            })),
          }));
      },
    });
    runs = new ExtractionRuns(
      ctx,
      (id) => graphs.store(id),
      (id, model) => graphs.usedModel(id, model),
      // the wiki's pages follow what a run added (M44)
      (id) => wiki?.schedule(id),
    );
    wiki = new Wiki(ctx, {
      open: (id) => (graphs.get(id) ? graphs.store(id) : null),
      model: async (id) => graphs.get(id)?.model ?? (await runs.defaultModel())?.ref ?? null,
      name: () => fileNamer(ctx),
      busy: () => runs.running(),
    });
    feed = new ChatFeed(ctx, runs, src, (pid) => writableGraph(ctx, pid));
  },
  hooks: (ctx) => ({
    conversation_deleted: ({ conversationId }) => void forgetChat(ctx, conversationId),
    // with the library on, a chat can also answer from the graph (when there is one)
    offer_tools: (s) => {
      if (!s.want.has("library_search") || !chatStore().stats().entities) return;
      s.want.add("graph_search");
      s.want.add("graph_neighbors");
    },
    // …and every turn gets what the graph knows about the things its message names, whatever the model
    context: (s) => graphContext(ctx, s),
    // a chat's attached documents and the canvas documents an answer wrote feed its graph (M43)
    after_answer: ({ conversation, nodeId }) => {
      try {
        feed?.afterAnswer(conversation, nodeId);
      } catch (e) {
        console.warn(`[knowledge-graph] ${(e as Error).message}`);
      }
    },
    // library searches look for the other names of what they ask about
    expand_query: (s) => {
      const store = graphs ? chatStore() : null;
      return store?.stats().entities ? otherNames(store, s.query) : [];
    },
  }),
  tools: (ctx) => graphTools(ctx, chatStore),
  stop: () => {
    feed?.stop();
    wiki?.stop();
    runs?.stop();
    graphs?.closeAll();
  },
  routes(app, ctx) {
    const name = () => fileNamer(ctx);
    // a handler whose result is sent as JSON (HttpErrors as JSON errors)
    const route = (fn: (c: Context) => Promise<unknown>) => (c: Context) => withErrors<null>(async (c) => c.json(await fn(c)))(c, null);
    /** the graph (and snapshot) a request is about; `write`: refuse a snapshot */
    const pick = (c: Context, write = false) => {
      const id = c.req.query("graph") || graphs.defaultId();
      const info = graphs.get(id);
      if (!info) throw new HttpError(404, "no such graph");
      const sid = c.req.query("snapshot") || null;
      const snap = sid ? (info.snapshots.find((x) => x.id === sid) ?? null) : null;
      if (sid && !snap) throw new HttpError(404, "no such snapshot");
      if (write && snap) throw new HttpError(409, "a snapshot can't be changed; switch to the graph itself");
      return { id, info, snap, store: graphs.store(id, sid) };
    };
    const idle = (graph?: string) => {
      if (runs.running() && (!graph || runs.status().graph === graph)) throw new HttpError(409, "wait until the extraction has finished, or stop it");
    };
    const changed = () => ctx.broadcast({ type: "graph_changed" });
    // the model-kept wiki (M44): a project's graph, else the one named, else the default
    mountWikiRoutes(
      app,
      () => wiki,
      (c) => {
        const pid = c.req.query("project");
        const id = pid ? (writableGraph(ctx, pid)?.id ?? null) : c.req.query("graph") || graphs.defaultId();
        return id && graphs.get(id) ? id : null;
      },
    );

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

    // ---------- graphs, snapshots, ontologies (M16)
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
    // the entities answers name, for marking them (M43): by answer, in the chat's graph
    app.post(
      "/marks",
      route(async (c) => {
        const b = await parse(c, MarksBody);
        const store = (b.projectId ? projectStore(ctx, b.projectId) : null) ?? chatStore();
        const info = graphs.get(b.projectId ? (readProjectSelection(ctx.home, b.projectId).graph ?? graphs.defaultId()) : graphs.defaultId()) ?? null;
        if (!store.stats().entities) return { graph: info?.id ?? null, marks: {} };
        const n = name();
        return { graph: info?.id ?? null, marks: Object.fromEntries(b.texts.map((t) => [t.id, marksIn(store, t.text, n)])) };
      }),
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

    // ---------- extraction
    app.get(
      "/files",
      route(async (c) => {
        const { store } = pick(c);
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
        const { id } = pick(c, true);
        const body = await parse(c, Run);
        try {
          return await runs.start({ ...body, graph: id });
        } catch (e) {
          throw new HttpError(409, (e as Error).message);
        }
      }),
    );
    // update: drop files gone from the library, read changed and unfinished ones (and new ones, or all again)
    app.get(
      "/updates",
      route(async (c) => pendingUpdates(pick(c).store, ctx.library)),
    );
    app.post(
      "/update",
      route(async (c) => {
        const { id, store } = pick(c, true);
        const body = await parse(c, Update);
        if (runs.running()) throw new HttpError(409, "an extraction is already running");
        const u = pendingUpdates(store, ctx.library);
        for (const f of u.removed) store.forgetFile(f);
        // vault notes that changed are read again without a model
        if (u.vault.length) readNotes(store, u.vault.map((f) => ctx.library.file(f)!).filter(Boolean), (f) => ctx.library.fileText(f));
        const fileIds = [...(body.all ? [...u.current, ...u.changed, ...u.unfinished] : [...u.changed, ...u.unfinished]), ...(body.includeNew ? u.fresh : [])];
        if (u.removed.length || u.vault.length) changed();
        if (!fileIds.length) return { removed: u.removed.length, vault: u.vault.length, run: null };
        try {
          return { removed: u.removed.length, vault: u.vault.length, run: await runs.start({ fileIds, model: body.model, force: body.all, graph: id }) };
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
        const { id, store } = pick(c, true);
        idle(id);
        store.forgetFile(Number(c.req.param("id")));
        changed();
        return { ok: true };
      }),
    );
    app.post(
      "/clear",
      route(async (c) => {
        const { id, store } = pick(c, true);
        idle(id);
        store.clear();
        graphs.usesOntology(id, null);
        changed();
        return { ok: true };
      }),
    );

    // ---------- what deep research in a project starts from (M17)
    const project = (c: Context) => {
      const pid = c.req.param("pid")!;
      if (!ctx.projects.exists(pid)) throw new HttpError(404, "no such project");
      return pid;
    };
    app.get(
      "/projects/:pid/basis",
      route(async (c) => {
        const pid = project(c);
        return { selection: readProjectSelection(ctx.home, pid), file: projectFile(pid) };
      }),
    );
    app.put(
      "/projects/:pid/basis",
      route(async (c) => {
        const pid = project(c);
        const { selection } = await parse(c, z.object({ selection: Selection }));
        if (selection.graph && !graphs.get(selection.graph)) throw new HttpError(400, `no graph "${selection.graph}"`);
        return { selection: writeProjectSelection(ctx.home, pid, selection), file: projectFile(pid) };
      }),
    );
    // what a question would start from, with a project's default or a selection being edited
    app.post(
      "/basis/preview",
      route(async (c) => {
        const b = await parse(
          c,
          z.object({ question: z.string().min(1).max(4000), projectId: z.string().max(80).nullable().optional(), selection: Selection.optional() }),
        );
        if (b.projectId && !ctx.projects.exists(b.projectId)) throw new HttpError(404, "no such project");
        return { basis: basisFor(ctx, b.question, b.projectId ?? null, b.selection ?? "default") };
      }),
    );

    // ---------- reading the graph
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

    // ---------- documents and exports, each saying which graph, snapshot and ontology it came from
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

    // ---------- Obsidian vaults (M16)
    const vaultOf = (root: string) => {
      const v = vaults(ctx.library).find((x) => x.root === root);
      if (!v) throw new HttpError(404, "not a vault in the library (a library folder with an .obsidian folder)");
      return v;
    };
    const notesOf = (root: string) =>
      ctx.library.files({ status: "indexed", limit: 20000 }).filter((f) => f.root === root && f.rel.toLowerCase().endsWith(".md"));
    app.post(
      "/vault/read",
      route(async (c) => {
        const { id, store } = pick(c, true);
        idle(id);
        const { root } = await parse(c, VaultRead);
        vaultOf(root);
        const r = readNotes(store, notesOf(root), (f) => ctx.library.fileText(f));
        store.suggestMerges();
        changed();
        return r;
      }),
    );
    app.post(
      "/vault/propose",
      route(async (c) => {
        const { store } = pick(c);
        const b = await parse(c, VaultPropose);
        vaultOf(b.root);
        const inVault = new Map(notesOf(b.root).map((f) => [f.id, f.rel.split("/").pop()!.replace(/\.md$/i, "")]));
        const noteNames = new Set([...inVault.values()].map((n) => n.toLowerCase()));
        const pickEntities = b.entityIds?.length
          ? b.entityIds.map((e) => store.entity(e)).filter((e): e is NonNullable<typeof e> => !!e)
          : store
              .entities({ limit: 5000 })
              .filter((e) => e.type !== "tag" && !noteNames.has(e.label.toLowerCase()))
              .slice(0, b.limit ?? 20);
        try {
          return { proposals: proposeNotes(store, b.root, b.folder, pickEntities, name(), inVault) };
        } catch (e) {
          throw new HttpError(400, (e as Error).message);
        }
      }),
    );
    app.post(
      "/vault/write",
      route(async (c) => {
        const b = await parse(c, VaultWrite);
        vaultOf(b.root);
        try {
          return writeNotes(b.root, b.folder, b.notes);
        } catch (e) {
          throw new HttpError(400, (e as Error).message);
        }
      }),
    );
  },
});

export { LIBRARY };

// The knowledge graph (ROAD.md M15): entities and relations extracted from library files, each tied to
// where it was found; a glossary, a taxonomy and an interactive graph from them; and two tools that let
// a chat answer from the graph (tools.ts). Its routes, under /api/ext/knowledge-graph, are in routes/:
// the graphs and snapshots, ontologies, extraction, entities and merges, documents and exports,
// Obsidian vaults, the wiki, and what a project's research starts from.
// Every route takes ?graph=<id>&snapshot=<id> (M16): which named graph, and a read-only snapshot of
// it; without them, the graph chats use.
import type { GraphChoice, GraphSelection } from "@myllama/core";
import {
  defineExtension,
  type ContextContribution,
  type ContextScope,
  type ExtensionContext,
  type FactsPart,
  type GraphBasis,
  type GraphSetup,
} from "@myllama/extension-api/server";
import { basisGlob, readProjectSelection, selectBasis, writeProjectSelection } from "./basis.ts";
import { aboutIn, graphPart, namedIn, otherNames } from "./context.ts";
import { ChatFeed } from "./feed.ts";
import { Graphs, LIBRARY, sourceLine } from "./graphs.ts";
import { ExtractionRuns } from "./job.ts";
import { applyOntology, formatOf, fromCsv, fromTriples } from "./ontology.ts";
import { fileNamer } from "./fileNames.ts";
import { places } from "./outputs.ts";
import { mountBasisRoutes } from "./routes/basisRoutes.ts";
import { mountEntityRoutes } from "./routes/entityRoutes.ts";
import { mountExportRoutes } from "./routes/exportRoutes.ts";
import { mountExtractionRoutes } from "./routes/extractionRoutes.ts";
import { mountGraphRoutes } from "./routes/graphRoutes.ts";
import { requestKit } from "./routes/kit.ts";
import { mountOntologyRoutes } from "./routes/ontologyRoutes.ts";
import { mountVaultRoutes } from "./routes/vaultRoutes.ts";
import { mountWikiRoutes } from "./routes/wikiRoutes.ts";
import { Sources, setSources, sourceUrl } from "./sources.ts";
import { GraphStore } from "./store.ts";
import { graphTools } from "./tools.ts";
import { Wiki } from "./wiki.ts";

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
  const globs = (sel.files ?? []).map(basisGlob);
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
    const kit = requestKit(graphs, runs, ctx);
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
    mountGraphRoutes(app, { ctx, graphs, runs, kit });
    mountOntologyRoutes(app, { ctx, graphs, kit });
    mountExtractionRoutes(app, { ctx, graphs, runs, kit });
    mountBasisRoutes(app, { ctx, graphs, basisFor: (question, projectId, choice) => basisFor(ctx, question, projectId, choice) });
    mountEntityRoutes(app, { ctx, graphs, wiki, chatStore, projectStore: (projectId) => projectStore(ctx, projectId), kit });
    mountExportRoutes(app, { ctx, kit });
    mountVaultRoutes(app, { ctx, kit });
  },
});

export { LIBRARY };

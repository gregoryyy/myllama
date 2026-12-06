// Agent memory (docs/research/agent-memory.md, milestone A): a long-term store of items, entities,
// relations and typed attributes; a budgeted card of what this turn's message touches (the `context`
// hook's `recalled` part, after the stable prefix), and tools the model writes and reads it with.
// memory.md (the `memory` extension) stays the core memory, sent whole. After each answer a local
// model suggests memories from the turn (M39, extract.ts); they wait in the inbox (proposals.ts).
//   GET  /api/ext/agent-memory                        entities, items, relations and the log
//   GET  /api/ext/agent-memory/evidence/:id            where a record came from
//   POST /api/ext/agent-memory/forget/:id              archive a record (and what rests only on it)
//   GET  /api/ext/agent-memory/archived                archived items, with why (M41)
//   POST /api/ext/agent-memory/restore/:id             make an archived item current again
//   POST /api/ext/agent-memory/decay                   archive what has faded now (also daily)
//   GET  /api/ext/agent-memory/export?format=json      everything as JSON (format=jsonld: what is current, as JSON-LD)
//   GET  /api/ext/agent-memory/proposals               suggestions (?status=pending, ?conversationId=)
//   GET  /api/ext/agent-memory/proposals/turns/:cid    a chat's suggestions counted by answer
//   POST /api/ext/agent-memory/proposals/:id/accept    {text?, keep?: "new" | "both"}
//   POST /api/ext/agent-memory/proposals/:id/reject    (a contradiction: keep the old memory)
//   POST /api/ext/agent-memory/proposals/:id/undo      take back a kept suggestion
//   POST /api/ext/agent-memory/proposals/accept-all    every pending one that isn't a contradiction
//   GET  /api/ext/agent-memory/extraction              the queue (?wait=1: when it's empty)
//   GET  /api/ext/agent-memory/episodes                what happened in chats (?projectId=), and the queue (M40)
//   POST /api/ext/agent-memory/episodes/:cid           write a chat's episode now (what it said since the last one)
import { defineExtension, type BuiltIn, type ExtensionContext } from "@myllama/extension-api/server";
import type { Hono } from "hono";
import { HttpError, withErrors } from "@myllama/extension-api/http";
import type { MemoryBackend, Where } from "./backend.ts";
import { Episodes } from "./episodes.ts";
import { Extractor, keepsAtOnce } from "./extract.ts";
import { Forgetting } from "./forgetting.ts";
import { Proposals, factsOf, type ProposalStatus } from "./proposals.ts";
import { AgentMemory, ITEM_KINDS, SEED_RELATIONS, dated, isoDate } from "./store.ts";

/** tokens the per-turn card may use */
export const CARD_BUDGET = 1500;

let backend: MemoryBackend;
let proposals: Proposals | null = null;
let extractor: Extractor | null = null;
let episodes: Episodes | null = null;
let forgetting: Forgetting | null = null;
let fading: ReturnType<typeof setInterval> | null = null;
const DAY_MS = 86_400_000;
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const strs = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean) : typeof v === "string" && v.trim() ? [v.trim()] : []);
/** the projects each project reads (M45), set at init */
let readsOf: (projectId: string) => string[] = () => [];
const whereOf = (tc: { projectId?: string | null; conversationId?: string | null }, withReads = true): Where => ({
  projectId: tc.projectId ?? null,
  conversationId: tc.conversationId ?? null,
  ...(tc.projectId && withReads ? { reads: readsOf(tc.projectId) } : {}),
});
const SCOPE = {
  type: "string",
  enum: ["user", "project", "chat"],
  description: "user: all chats (default); project: this project's chats; chat: only this chat",
};

/** The backend this installation uses: the built-in SQLite store (a library-backed one would be picked here). */
export function createBackend(ctx: Pick<ExtensionContext, "db" | "broadcast">): MemoryBackend {
  return new AgentMemory(ctx.db, () => ctx.broadcast({ type: "memory_changed" }));
}

function fail(e: unknown, what: string) {
  return { content: `Couldn't ${what}: ${(e as Error).message}`, summary: `Memory: couldn't ${what}`, isError: true };
}

/** The tools, for whatever the backend can do. */
export function memoryTools(get: () => MemoryBackend, enabled: () => boolean): BuiltIn[] {
  const off = () => (enabled() ? undefined : "Memory is turned off (Settings → Memory).");
  const tools: BuiltIn[] = [
    {
      local: true,
      unavailable: off,
      info: {
        name: "memorize",
        title: "Agent memory",
        description: "The model keeps a fact, preference or decision in long-term memory, recalled when a later message touches it.",
      },
      def: {
        name: "memorize",
        description:
          "Keep something in long-term memory, recalled in later chats when a message touches it (unlike `remember`, which is always shown: use memorize for details that matter only sometimes). " +
          "One self-contained sentence; list the people, projects, organizations or things it is about in `about`. To correct an older memory, pass its id in `replaces`.",
        parameters: {
          type: "object",
          properties: {
            text: { type: "string", description: "one self-contained sentence" },
            kind: { type: "string", enum: ITEM_KINDS, description: "fact (default), preference, profile, episode, lesson, procedure or decision" },
            about: { type: "array", items: { type: "string" }, description: "names of what it is about (entities)" },
            scope: SCOPE,
            importance: { type: "number", description: "0-10, default 5" },
            replaces: { type: "string", description: "id of an item this corrects (i_…)" },
            quote: { type: "string", description: "the user's words it rests on, if any" },
          },
          required: ["text"],
        },
      },
      async run(args, tc) {
        const text = str(args.text);
        if (!text) return { content: "Missing text.", summary: "Nothing to memorize", isError: true };
        try {
          const r = get().memorize(
            {
              text,
              kind: args.kind,
              about: strs(args.about),
              scope: args.scope,
              importance: args.importance,
              replaces: str(args.replaces) || null,
              quote: str(args.quote) || null,
            },
            whereOf(tc),
          );
          const about = r.about.length ? ` about ${r.about.map((e) => e.name).join(", ")}` : "";
          return r.added
            ? { content: `Saved [${r.item.id}]${about}.`, summary: `Memorized: ${text}` }
            : { content: `Already in memory [${r.item.id}].`, summary: `Already memorized: ${text}` };
        } catch (e) {
          return fail(e, "memorize");
        }
      },
    },
    {
      local: true,
      unavailable: off,
      info: { name: "recall", title: "Agent memory", description: "The model searches long-term memory." },
      def: {
        name: "recall",
        description:
          "Search long-term memory for facts and the things they are about. Memory relevant to the message is already shown as “Recalled memory”; use this to look further.",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "words to look for" },
            kind: { type: "string", enum: ITEM_KINDS },
            as_of: { type: "string", description: "a date (YYYY-MM-DD): what was true then, including memories later corrected" },
            limit: { type: "number", description: "default 10" },
          },
          required: ["query"],
        },
      },
      async run(args, tc) {
        const query = str(args.query);
        if (!query) return { content: "Missing query.", summary: "Nothing to recall", isError: true };
        const asOf = isoDate(args.as_of);
        try {
          const r = get().recall(query, whereOf(tc), { kind: args.kind, limit: typeof args.limit === "number" ? args.limit : 10, asOf });
          get().used?.(r.items.map((i) => i.id));
          const lines = [
            ...r.entities.map((e) => `- ${e.name} (${e.type}) [${e.id}]${e.summary ? `: ${e.summary}` : ""}`),
            ...r.items.map((i) => `- ${dated(i)} [${i.id}]${i.status === "superseded" ? " (later corrected)" : ""}`),
          ];
          return {
            content: lines.length ? lines.join("\n") : "Nothing in memory matches.",
            summary: `Recalled “${query}” · ${r.items.length + r.entities.length}`,
          };
        } catch (e) {
          return fail(e, "recall");
        }
      },
    },
    {
      local: true,
      unavailable: off,
      info: { name: "forget", title: "Agent memory", description: "The model archives a memory, a thing or a relation." },
      def: {
        name: "forget",
        description: "Archive a memory (i_…), a thing and its relations (e_…) or one relation (r_…), when the user asks you to forget it or it is wrong.",
        parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
      },
      async run(args, tc) {
        const id = str(args.id);
        const name = id ? get().forget(id, whereOf(tc)) : null;
        return name
          ? { content: `Forgot ${name}.`, summary: `Forgot ${name}` }
          : { content: `Nothing to forget under ${id || "(no id)"}.`, summary: "Nothing to forget", isError: true };
      },
    },
  ];
  const b = get();
  if (b.relate)
    tools.push({
      local: true,
      unavailable: off,
      info: { name: "relate", title: "Agent memory", description: "The model connects two things in long-term memory (works_on, depends_on, decided…)." },
      def: {
        name: "relate",
        description:
          `Record a relation between two things in long-term memory: src —rel→ dst. Names are matched to known things (or create them); ids work too. Common relations: ${SEED_RELATIONS.join(", ")}; others are fine. ` +
          "`single` when the relation holds one value at a time (lives_in, works_at): the old one is closed, not lost.",
        parameters: {
          type: "object",
          properties: {
            src: { type: "string" },
            rel: { type: "string" },
            dst: { type: "string" },
            src_type: { type: "string", description: "person, org, project, place, document, concept, task… (for a new thing)" },
            dst_type: { type: "string" },
            single: { type: "boolean" },
            valid_from: { type: "string", description: "since when (YYYY-MM-DD), default now" },
            scope: SCOPE,
          },
          required: ["src", "rel", "dst"],
        },
      },
      async run(args, tc) {
        try {
          const r = get().relate!(
            {
              src: str(args.src),
              rel: str(args.rel),
              dst: str(args.dst),
              srcType: str(args.src_type) || undefined,
              dstType: str(args.dst_type) || undefined,
              single: args.single === true,
              validFrom: args.valid_from,
              scope: args.scope,
            },
            whereOf(tc),
          );
          const line = `${r.edge.srcName} —${r.edge.rel}→ ${r.edge.dstName}`;
          return {
            content: r.added ? `Saved [${r.edge.id}]${r.closed ? ` (closed ${r.closed} earlier)` : ""}.` : "Already known.",
            summary: `Related: ${line}`,
          };
        } catch (e) {
          return fail(e, "relate");
        }
      },
    });
  if (b.setAttr)
    tools.push({
      local: true,
      unavailable: off,
      info: { name: "set_attr", title: "Agent memory", description: "The model keeps a typed value on a thing (end date, budget, version…)." },
      def: {
        name: "set_attr",
        description:
          "Keep a value on a thing in long-term memory (contract end_date = 2026-12-31, budget = 2000 EUR). Dates as YYYY-MM-DD, amounts with their currency. A new value closes the old one, which stays in history.",
        parameters: {
          type: "object",
          properties: {
            entity: { type: "string" },
            key: { type: "string" },
            value: { type: "string" },
            type: { type: "string", enum: ["text", "number", "date", "money"] },
            entity_type: { type: "string" },
            valid_from: { type: "string" },
            scope: SCOPE,
          },
          required: ["entity", "key", "value"],
        },
      },
      async run(args, tc) {
        try {
          const t = str(args.type);
          const r = get().setAttr!(
            {
              entity: str(args.entity),
              key: str(args.key),
              value: str(args.value),
              type: t === "text" || t === "number" || t === "date" || t === "money" ? t : undefined,
              entityType: str(args.entity_type) || undefined,
              validFrom: args.valid_from,
              scope: args.scope,
            },
            // a value goes on the chat's own things, never on a project it only reads (M45)
            whereOf(tc, false),
          );
          return { content: `Saved${r.previous ? ` (was ${r.previous})` : ""}.`, summary: `${r.attr.entity}: ${r.attr.key} = ${r.attr.value}` };
        } catch (e) {
          return fail(e, "set the value");
        }
      },
    });
  if (b.query)
    tools.push({
      local: true,
      unavailable: off,
      info: { name: "query_memory", title: "Agent memory", description: "The model asks long-term memory a structured question." },
      def: {
        name: "query_memory",
        description:
          "Ask long-term memory a structured question. One of: `entity` (everything about it), `type` (all things of a type), `rel` (+ optional `target`: who/what has that relation), or `attr` with `op` (eq, ne, lt, le, gt, ge, contains, exists) and `value` (e.g. type=contract, attr=end_date, op=lt, value=2027-01-01). `as_of` asks what was true at a date.",
        parameters: {
          type: "object",
          properties: {
            entity: { type: "string" },
            type: { type: "string" },
            rel: { type: "string" },
            target: { type: "string" },
            attr: { type: "string" },
            op: { type: "string" },
            value: { type: "string" },
            as_of: { type: "string" },
            limit: { type: "number" },
          },
        },
      },
      async run(args, tc) {
        try {
          const r = get().query!(
            {
              entity: str(args.entity) || undefined,
              type: str(args.type) || undefined,
              rel: str(args.rel) || undefined,
              target: str(args.target) || undefined,
              attr: str(args.attr) || undefined,
              op: str(args.op) || undefined,
              value: args.value === undefined ? undefined : String(args.value),
              asOf: args.as_of,
              limit: typeof args.limit === "number" ? args.limit : undefined,
            },
            whereOf(tc),
          );
          return { content: r.text, summary: `Queried memory (${r.kind}) · ${r.rows.length}` };
        } catch (e) {
          return fail(e, "query memory");
        }
      },
    });
  return tools;
}

export default defineExtension({
  init(ctx) {
    readsOf = (pid) => ctx.projects.reads(pid);
    backend = createBackend(ctx);
    // suggestions need the built-in store (a library backend would bring its own write path)
    if (backend instanceof AgentMemory) {
      const file = () => ctx.provided("memoryFile");
      // what you accept from a chat goes into the knowledge graph too (M43): one extraction for both
      const toGraph = (p: Parameters<typeof factsOf>[0]) => {
        // a learned API you accepted: its tools are offered from now on (M46)
        if (p.kind === "api") ctx.provided("apiProfiles")?.decided(p.data.name, "accepted");
        const f = factsOf(p);
        if (f) ctx.provided("knowledgeGraph")?.fromChat({ projectId: p.projectId, conversationId: p.conversationId!, nodeId: p.nodeId, ...f });
      };
      proposals = new Proposals(ctx.db, backend, () => ctx.broadcast({ type: "memory_changed" }), file, toGraph);
      const kept = proposals;
      apiDecided = (name) => ctx.provided("apiProfiles")?.decided(name, "rejected");
      // learned APIs (M46) wait in the inbox like any suggestion
      ctx.provide("memoryInbox", {
        proposeApi: (profile, w) => {
          if (!ctx.config().memoryEnabled) return null;
          const against = kept.lastApiItem(profile.name);
          const s = {
            kind: "api" as const,
            data: profile,
            source: "model_inferred" as const,
            bearing: against ? ("updates" as const) : ("new" as const),
            against,
            quote: null,
            date: null,
          };
          const p = kept.add(s, { ...w, nodeId: null }, keepsAtOnce(ctx.config().memoryExtract.confirm, s));
          return { id: p.id, status: p.status === "accepted" ? "accepted" : "pending" };
        },
      });
      extractor = new Extractor(ctx, backend, proposals, file);
      // what happened in a chat, once it is compacted or has gone quiet (M40)
      episodes = new Episodes(ctx, backend, proposals);
      episodes.start();
      // forgetting (M41): chats deleted while this was off go now; what has faded is archived daily
      const f = new Forgetting(ctx.db, backend, () => ctx.broadcast({ type: "memory_changed" }));
      forgetting = f;
      setTimeout(() => {
        try {
          for (const cid of f.orphans((id) => !!ctx.chats.getConversation(id))) f.forgetChat(cid);
          f.decay();
        } catch (e) {
          console.warn(`[agent-memory] forgetting: ${(e as Error).message}`);
        }
      }, 0);
      fading = setInterval(() => f.decay(), DAY_MS);
      fading.unref?.();
    }
  },
  stop: () => {
    episodes?.stop();
    if (fading) clearInterval(fading);
    fading = null;
  },
  hooks: (ctx) => ({
    context: (s) => {
      if (!ctx.config().memoryEnabled) return null;
      try {
        return { recalled: backend.card(s.query, whereOf(s), CARD_BUDGET, { preview: s.preview }) };
      } catch {
        return null; // a broken memory store shouldn't stop the chat
      }
    },
    after_answer: ({ conversation, nodeId, text }) => {
      const cfg = ctx.config();
      // queued, not awaited: the answer is saved and shown first
      if (extractor && cfg.memoryEnabled && cfg.memoryExtract.enabled && text.trim()) extractor.enqueue(conversation, nodeId, text);
    },
    // the part of a chat about to be summarized gets its episode first (queued, not awaited)
    before_compact: ({ conversationId }) => episodes?.enqueue(conversationId),
    // a deleted chat takes along what only it supported (M41); messages a branch still shows stay
    conversation_deleted: ({ conversationId }) => {
      if (forgetting) forgetting.forgetChat(conversationId, keptByBranches(ctx, conversationId));
    },
    offer_tools: (s) => {
      if (!ctx.config().memoryEnabled) return;
      for (const t of memoryTools(
        () => backend,
        () => true,
      ))
        s.want.add(t.def.name);
    },
  }),
  tools: (ctx) =>
    memoryTools(
      () => backend,
      () => ctx.config().memoryEnabled,
    ),
  routes: (app) => {
    const get = withErrors<null>(async (c) => {
      if (!backend.overview) throw new HttpError(404, `the ${backend.name} backend has no overview`);
      const pid = c.req.query("projectId") || null;
      return c.json({ backend: backend.name, ...(backend.overview(pid ? { projectId: pid, conversationId: null } : null) as object) });
    });
    const evidence = withErrors<null>(async (c) => c.json({ evidence: backend.evidenceOf?.(c.req.param("id") ?? "") ?? [] }));
    const forget = withErrors<null>(async (c) => {
      const name = backend.forget(c.req.param("id") ?? "", { projectId: null, conversationId: null });
      if (!name) throw new HttpError(404, "nothing to forget");
      return c.json({ forgot: name });
    });
    mountProposalRoutes(app);
    mountForgettingRoutes(app);
    app.get("/", (c) => get(c, null));
    app.get("/evidence/:id", (c) => evidence(c, null));
    app.post("/forget/:id", (c) => forget(c, null));
  },
});

const STATUSES: ProposalStatus[] = ["pending", "accepted", "rejected"];
/** tells the API tools a learned API was turned down (M46) */
let apiDecided: ((name: string) => void) | null = null;

/** The inbox's endpoints. */
function mountProposalRoutes(app: Hono): void {
  const need = () => {
    if (!proposals || !extractor) throw new HttpError(404, `the ${backend.name} backend takes no suggestions`);
    return { proposals, extractor };
  };
  const list = withErrors<null>(async (c) => {
    const { proposals: p, extractor: x } = need();
    const status = c.req.query("status");
    return c.json({
      proposals: p.list({
        status: STATUSES.includes(status as ProposalStatus) ? (status as ProposalStatus) : undefined,
        conversationId: c.req.query("conversationId") || undefined,
        nodeId: c.req.query("nodeId") || undefined,
      }),
      pending: p.pendingCount(),
      extraction: x.status(),
    });
  });
  const turns = withErrors<null>(async (c) => c.json({ turns: need().proposals.byTurn(c.req.param("cid") ?? "") }));
  const act = withErrors<"accept" | "reject" | "undo">(async (c, what) => {
    const { proposals: p } = need();
    const id = c.req.param("id") ?? "";
    if (!p.get(id)) throw new HttpError(404, "no such suggestion");
    if (what === "accept") {
      const body = (await c.req.json().catch(() => ({}))) as { text?: unknown; keep?: unknown };
      return c.json(
        p.accept(id, {
          text: typeof body.text === "string" ? body.text : undefined,
          keep: body.keep === "both" ? "both" : body.keep === "new" ? "new" : undefined,
        }),
      );
    }
    const done = what === "reject" ? p.reject(id) : p.undo(id);
    // a learned API turned down (or taken back) is no longer offered (M46)
    if (done.kind === "api" && done.status === "rejected") apiDecided?.(done.data.name);
    return c.json(done);
  });
  const acceptAll = withErrors<null>(async (c) => {
    const { proposals: p } = need();
    const pending = p.list({ status: "pending", limit: 1000 }).filter((x) => x.bearing !== "contradicts");
    for (const x of pending) p.accept(x.id);
    return c.json({ accepted: pending.length });
  });
  const extraction = withErrors<null>(async (c) => {
    const { extractor: x } = need();
    if (c.req.query("wait")) await Promise.race([x.settled(), new Promise((r) => setTimeout(r, 10 * 60_000))]);
    return c.json(x.status());
  });
  app.get("/proposals", (c) => list(c, null));
  app.get("/proposals/turns/:cid", (c) => turns(c, null));
  app.post("/proposals/accept-all", (c) => acceptAll(c, null));
  app.post("/proposals/:id/accept", (c) => act(c, "accept"));
  app.post("/proposals/:id/reject", (c) => act(c, "reject"));
  app.post("/proposals/:id/undo", (c) => act(c, "undo"));
  app.get("/extraction", (c) => extraction(c, null));
  const listEpisodes = withErrors<null>(async (c) => {
    const { episodes: e } = needEpisodes();
    if (c.req.query("wait")) await Promise.race([e.settled(), new Promise((r) => setTimeout(r, 10 * 60_000))]);
    const pid = c.req.query("projectId") || null;
    const mem = backend as AgentMemory;
    return c.json({ episodes: mem.itemsOfKind(["episode"], { projectId: pid, conversationId: null }, 100), status: e.status() });
  });
  const writeEpisode = withErrors<null>(async (c) => {
    const { episodes: e } = needEpisodes();
    return c.json({ written: await e.write(c.req.param("cid") ?? ""), status: e.status() });
  });
  app.get("/episodes", (c) => listEpisodes(c, null));
  app.post("/episodes/:cid", (c) => writeEpisode(c, null));
}

function needEpisodes(): { episodes: Episodes } {
  if (!episodes) throw new HttpError(404, `the ${backend.name} backend keeps no episodes`);
  return { episodes };
}

/** A deleted chat's messages that living branches still show: node id → the branch. */
export function keptByBranches(ctx: Pick<ExtensionContext, "chats">, conversationId: string): Map<string, string> {
  const kept = new Map<string, string>();
  for (const c of ctx.chats.listConversations()) {
    if (!c.branchedFrom || c.id === conversationId) continue;
    for (const n of ctx.chats.ancestors(c.branchedFrom)) if (n.conversationId === conversationId && !kept.has(n.id)) kept.set(n.id, c.id);
  }
  return kept;
}

/** Archive, restore, decay and export (M41). */
function mountForgettingRoutes(app: Hono): void {
  const need = () => {
    if (!forgetting) throw new HttpError(404, `the ${backend.name} backend has no archive`);
    return forgetting;
  };
  const archived = withErrors<null>(async (c) => c.json({ archived: need().archived() }));
  const restore = withErrors<null>(async (c) => {
    need();
    if (!(backend as AgentMemory).restore(c.req.param("id") ?? "", { projectId: null, conversationId: null }))
      throw new HttpError(404, "nothing archived with that id");
    return c.json({ restored: true });
  });
  const decay = withErrors<null>(async (c) => c.json({ archived: need().decay() }));
  const exportStore = withErrors<null>(async (c) => {
    const f = need();
    const ld = c.req.query("format") === "jsonld";
    const day = new Date().toISOString().slice(0, 10);
    c.header("Content-Disposition", `attachment; filename="agent-memory-${day}.${ld ? "jsonld" : "json"}"`);
    c.header("Content-Type", ld ? "application/ld+json" : "application/json");
    return c.body(JSON.stringify(ld ? f.toJsonLd() : f.toJson(), null, 2));
  });
  app.get("/archived", (c) => archived(c, null));
  app.post("/restore/:id", (c) => restore(c, null));
  app.post("/decay", (c) => decay(c, null));
  app.get("/export", (c) => exportStore(c, null));
}

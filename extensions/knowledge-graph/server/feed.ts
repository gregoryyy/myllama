// The graph fed from chats (ROAD.md M43). Two ways in, one extractor for each kind of source:
// - what you confirm from a chat: the memory suggestions you accept (agent-memory, M39) arrive as
//   things and relations through `fromChat`, cited to the chat; no second reading of the chat;
// - a chat's attached documents and the canvas documents an answer writes: read by the graph's own
//   extraction (M15), like library files, each cited as its own source. They wait in a queue until no
//   other extraction runs.
// Facts land in the chat's graph: its project's (the research basis), else the default one; a graph
// with nothing in it yet isn't started from a chat.
import { createHash } from "node:crypto";
import type { Conversation } from "@myllama/core";
import type { ChatFacts, ExtensionContext } from "@myllama/extension-api/server";
import type { ExtractionRuns } from "./job.ts";
import type { SourceKind, Sources } from "./sources.ts";
import { normPredicate, normType, type GraphStore } from "./store.ts";

/** the canvas types worth reading for things and relations (prose and tables, not code or drawings) */
const READ_TYPES = new Set(["markdown", "html", "csv"]);
/** shorter than this, a text holds too little to read */
const MIN_CHARS = 200;

/** A number for a quote, so one fact cited twice is one mention. */
const at = (s: string) => Number.parseInt(createHash("sha1").update(s).digest("hex").slice(0, 8), 16);

/** Put confirmed chat facts into a graph, cited to a source; returns how many things and relations are new. */
export function addFacts(store: GraphStore, sourceId: number, f: Pick<ChatFacts, "entities" | "relations" | "quote">): { entities: number; relations: number } {
  const before = store.stats();
  const quote = f.quote.replace(/\s+/g, " ").trim().slice(0, 400);
  const pos = at(quote);
  const byName = new Map<string, string>();
  const thing = (name: string, type?: string) => {
    let id = byName.get(name.toLowerCase());
    if (!id) {
      id = store.resolve(name, { type: type ? normType(type) : undefined }).id;
      byName.set(name.toLowerCase(), id);
      store.mention({ kind: "entity", targetId: id, fileId: sourceId, start: pos, end: pos, page: null, quote });
    }
    return id;
  };
  for (const e of f.entities) if (e.name.trim()) thing(e.name.trim(), e.type);
  for (const r of f.relations) {
    if (!r.src.trim() || !r.dst.trim() || !r.rel.trim()) continue;
    const s = thing(r.src.trim());
    const t = thing(r.dst.trim());
    if (s === t) continue;
    const rel = store.relate(s, normPredicate(r.rel), t, 1);
    if (rel) store.mention({ kind: "relation", targetId: rel.id, fileId: sourceId, start: pos, end: pos, page: null, quote });
  }
  const after = store.stats();
  return { entities: after.entities - before.entities, relations: after.relations - before.relations };
}

/** a text an answer brought in, before it has a source */
interface Candidate {
  key: string;
  kind: SourceKind;
  title: string;
  url: string;
  text: string;
}

interface Pending {
  graph: string;
  texts: Array<{ id: number; title: string; text: string }>;
}

export class ChatFeed {
  private queue: Pending[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly ctx: ExtensionContext,
    private readonly runs: ExtractionRuns,
    private readonly sources: Sources,
    /** the graph a chat feeds: its project's, else the default one (id and writable store) */
    private readonly graphOf: (projectId: string | null) => { id: string; store: GraphStore } | null,
  ) {}

  /** What you confirmed in a chat, into its graph now. */
  fromChat(o: ChatFacts): void {
    const g = this.graphOf(o.projectId);
    if (!g) return;
    const conv = this.ctx.chats.getConversation(o.conversationId);
    const src = this.sources.get(
      `chat:${o.conversationId}`,
      "chat",
      `chat “${conv?.title ?? "untitled"}”`,
      `/c/${o.conversationId}${o.nodeId ? `?node=${o.nodeId}` : ""}`,
    );
    const added = addFacts(g.store, src.id, o);
    if (added.entities || added.relations) this.ctx.broadcast({ type: "graph_changed" });
  }

  /** After an answer: the documents attached to its message, and the canvas documents it wrote, for extraction. */
  afterAnswer(conversation: Conversation, nodeId: string): void {
    const g = this.graphOf(conversation.projectId ?? null);
    // a graph nobody built isn't started from a chat
    if (!g?.store.stats().entities) return;
    // a source is made only for a text long enough to read
    const texts = [...this.attachments(conversation, nodeId), ...this.documents(conversation, nodeId)]
      .filter((t) => t.text.length >= MIN_CHARS)
      .map((t) => ({ id: this.sources.get(t.key, t.kind, t.title, t.url).id, title: t.title, text: t.text }))
      .filter((t) => this.changed(t.id, t.text));
    if (!texts.length) return;
    this.queue.push({ graph: g.id, texts });
    this.pump();
  }

  /** Documents attached to the message this answer replies to. */
  private attachments(conversation: Conversation, nodeId: string): Candidate[] {
    const node = this.ctx.chats.getNode(nodeId);
    const user = node?.parentId ? this.ctx.chats.getNode(node.parentId) : null;
    if (!user) return [];
    return user.content.flatMap((p) => {
      if (p.type !== "attachment" || p.file.kind !== "document") return [];
      const text = this.ctx.uploads.text(p.file.sha);
      if (!text) return [];
      return [{ key: `upload:${p.file.sha}`, kind: "attachment" as const, title: p.file.name, url: `/c/${conversation.id}?node=${user.id}`, text }];
    });
  }

  /** Canvas documents (prose, tables) whose newest version this answer wrote. */
  private documents(conversation: Conversation, nodeId: string): Candidate[] {
    return this.ctx.documents.list(conversation.id).flatMap((d) => {
      if (!READ_TYPES.has(d.type)) return [];
      const v = this.ctx.documents.versionMeta(d.currentVersionId);
      if (v?.nodeId !== nodeId) return [];
      return [{ key: `doc:${d.id}`, kind: "document" as const, title: d.title, url: `/d/${d.id}`, text: this.ctx.documents.content(d.currentVersionId) }];
    });
  }

  /** A text not read before as it is now (an unchanged document isn't read again). */
  private changed(id: number, text: string): boolean {
    const h = createHash("sha256").update(text).digest("hex");
    if (this.sources.readSha(id) === h) return false;
    this.sources.setSha(id, h);
    return true;
  }

  queued(): number {
    return this.queue.reduce((n, p) => n + p.texts.length, 0);
  }

  /** Start the next one when no extraction runs (a library run goes first). */
  private pump(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.next(), 5000);
    void this.next();
  }

  private async next(): Promise<void> {
    if (this.runs.running()) return;
    const job = this.queue.shift();
    if (!job) {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      return;
    }
    try {
      await this.runs.start({ fileIds: [], texts: job.texts, graph: job.graph, maxMinutes: 30 });
    } catch (e) {
      console.warn(`[knowledge-graph] reading chat documents: ${(e as Error).message}`);
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.queue = [];
  }
}

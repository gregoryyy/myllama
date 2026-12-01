// The extraction run (ROAD.md M15): library files, piece by piece, in the background. One run at a
// time; it can be stopped, keeps a time budget, and a new run continues each file where it stopped.
import { createHash } from "node:crypto";
import type { ChatEvent, ChatRequest, ModelInfo, Usage } from "@myllama/core";
import type { ExtensionContext } from "@myllama/extension-api/server";
import { pickDetectionModel } from "@myllama/privacy/nameFinder";
import { privacyChat } from "@myllama/privacy/pseudonyms";
import { usageEvent } from "@myllama/stats/usage";
import { around, extractionPrompt, findQuote, occurrences, pageAt, parseExtraction, pieces, type Piece } from "./extract.ts";
import { namedIn } from "./context.ts";
import { vaultSha } from "./vault.ts";
import { nameKey, normPredicate, normType, type Entity, type GraphStore } from "./store.ts";

export interface RunRequest {
  fileIds: number[];
  /** a model ref; default: a local model of 7–15B */
  model?: string;
  /** stop after this many minutes (default 120) */
  maxMinutes?: number;
  /** read the files again from the start, even unchanged ones (after a new schema or model) */
  force?: boolean;
  /** the named graph to extract into (M16); default the library's graph */
  graph?: string;
  /** texts that aren't library files (M43: a chat's attachments, canvas documents), by their source id (negative) */
  texts?: Array<{ id: number; title: string; text: string }>;
}

/** What an update of the graph would do, by library file id. */
export interface Updates {
  /** in the graph, but the file's text changed since */
  changed: number[];
  /** in the graph, but a run stopped before its end */
  unfinished: number[];
  /** in the graph, but no longer in the library */
  removed: number[];
  /** indexed in the library, not in the graph */
  fresh: number[];
  /** in the graph and up to date */
  current: number[];
  /** notes read from a vault (no model) whose text changed: read again the same way */
  vault: number[];
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/** Compares the graph's files with the library: what changed, what a run left unfinished, what's gone and what's new. */
export function pendingUpdates(store: GraphStore, library: ExtensionContext["library"]): Updates {
  const out: Updates = { changed: [], unfinished: [], removed: [], fresh: [], current: [], vault: [] };
  const known = new Set<number>();
  for (const st of store.files()) {
    // chats, attachments and canvas documents (M43) aren't library files
    if (st.fileId < 0) continue;
    known.add(st.fileId);
    const f = library.file(st.fileId);
    if (!f) {
      out.removed.push(st.fileId);
      continue;
    }
    // a file being indexed again is left alone until it is
    if (f.status !== "indexed") continue;
    const text = library.fileText(st.fileId);
    if (text === null) continue;
    if (st.sha.startsWith("vault:")) {
      if (vaultSha(text) !== st.sha) out.vault.push(st.fileId);
      else out.current.push(st.fileId);
    } else if (sha(text) !== st.sha || pieces(text).length !== st.pieces) out.changed.push(st.fileId);
    else if (st.done < st.pieces) out.unfinished.push(st.fileId);
    else out.current.push(st.fileId);
  }
  for (const f of library.files({ status: "indexed", limit: 5000 })) if (!known.has(f.id)) out.fresh.push(f.id);
  return out;
}

export interface RunState {
  status: "idle" | "running" | "done" | "stopped" | "error";
  /** the graph it extracts into (M16) */
  graph: string | null;
  model: string | null;
  files: number;
  fileIndex: number;
  file: string | null;
  piece: number;
  pieces: number;
  /** pieces done in this run, over all files */
  done: number;
  /** pieces in this run still to do, over all files */
  total: number;
  added: { entities: number; relations: number };
  errors: string[];
  startedAt: string | null;
  finishedAt: string | null;
  note: string | null;
}

const IDLE: RunState = {
  status: "idle",
  graph: null,
  model: null,
  files: 0,
  fileIndex: 0,
  file: null,
  piece: 0,
  pieces: 0,
  done: 0,
  total: 0,
  added: { entities: 0, relations: 0 },
  errors: [],
  startedAt: null,
  finishedAt: null,
  note: null,
};

type Chat = (req: ChatRequest, signal: AbortSignal) => AsyncIterable<ChatEvent>;

/** What one piece adds to the graph: entities found in it by name, relations between them. */
export function ingest(
  store: GraphStore,
  fileId: number,
  text: string,
  piece: Piece,
  reply: string,
  schemaOnly: { classes: Set<string>; predicates: Set<string> },
): { entities: number; relations: number } {
  const got = parseExtraction(reply);
  const before = store.stats();
  const found = new Map<string, Entity>();
  for (const e of got.entities) {
    const type = normType(e.type);
    if (schemaOnly.classes.size && !schemaOnly.classes.has(type)) continue;
    // grounding: a name that isn't in the text is the model's, not the document's
    const names = [e.name, ...e.aliases];
    const at = names.flatMap((n) => occurrences(piece.text, n, 5));
    if (!at.length) continue;
    const ent = store.resolve(e.name, {
      type,
      description: e.description,
      aliases: e.aliases.filter((a) => occurrences(piece.text, a, 1).length),
    });
    for (const o of at.slice(0, 5)) {
      const start = piece.start + o.start;
      const end = piece.start + o.end;
      store.mention({
        kind: "entity",
        targetId: ent.id,
        fileId,
        start,
        end,
        page: pageAt(text, start),
        quote: around(text, start, end),
      });
    }
    for (const n of names) found.set(nameKey(n), ent);
  }
  for (const r of got.relations) {
    const predicate = normPredicate(r.predicate);
    if (schemaOnly.predicates.size && !schemaOnly.predicates.has(predicate)) continue;
    const s = found.get(nameKey(r.source));
    const t = found.get(nameKey(r.target));
    if (!s || !t || s.id === t.id) continue;
    // a relation is sure when its quote is in the text; without one it counts half
    const q = r.evidence ? findQuote(piece.text, r.evidence) : null;
    const rel = store.relate(s.id, predicate, t.id, q ? 1 : 0.5);
    if (!rel) continue;
    const at = q ?? occurrences(piece.text, s.label, 1)[0] ?? { start: 0, end: 0 };
    const start = piece.start + at.start;
    const end = piece.start + at.end;
    store.mention({
      kind: "relation",
      targetId: rel.id,
      fileId,
      start,
      end,
      page: pageAt(text, start),
      quote: q ? text.slice(start, end).replace(/\s+/g, " ") : around(text, start, end),
    });
  }
  const after = store.stats();
  return {
    entities: after.entities - before.entities,
    relations: after.relations - before.relations,
  };
}

export class ExtractionRuns {
  private state: RunState = { ...IDLE };
  private abort: AbortController | null = null;
  private lastBroadcast = 0;

  constructor(
    private readonly ctx: ExtensionContext,
    /** a graph's store, by id (M16) */
    private readonly open: (graph: string) => GraphStore,
    /** a run started on a graph with a model (the graph records it) */
    private readonly onStart?: (graph: string, modelRef: string) => void,
  ) {}

  status(): RunState {
    return this.state;
  }

  running(): boolean {
    return this.state.status === "running";
  }

  stop(): void {
    this.abort?.abort();
  }

  /** The model a run uses when none is named: a local one of 7–15B (like name detection). */
  async defaultModel(): Promise<ModelInfo | null> {
    const models = await this.ctx.models.list();
    return pickDetectionModel(models, (m) => this.ctx.models.billing(m.provider) === "local", null);
  }

  /** Start a run in the background; the state says how it goes. */
  async start(req: RunRequest): Promise<RunState> {
    if (this.running()) throw new Error("an extraction is already running");
    const ref = req.model || (await this.defaultModel())?.ref;
    if (!ref) throw new Error("no local model to extract with; pull one in Settings → Models or choose a model");
    const rm = await this.ctx.models.resolve(ref);
    const graph = req.graph ?? "library";
    const store = this.open(graph);
    const library = req.fileIds.map((id) => this.ctx.library.file(id)).filter((f) => f && f.status === "indexed");
    const files: Array<{ id: number; rel: string; title: string | null; text: string | null }> = [
      ...library.flatMap((f) => (f ? [{ id: f.id, rel: f.rel, title: f.title ?? null, text: this.ctx.library.fileText(f.id) }] : [])),
      ...(req.texts ?? []).map((t) => ({ id: t.id, rel: t.title, title: t.title, text: t.text })),
    ];
    if (!files.length) throw new Error("none of these files is indexed");
    const texts = new Map<number, { text: string; pieces: Piece[]; from: number; sha: string; again: boolean }>();
    let total = 0;
    for (const f of files) {
      const text = f.text;
      if (!text) continue;
      const ps = pieces(text);
      const h = sha(text);
      // a text that changed is read again from the start (a document has a new version)
      const was = store.fileState(f.id);
      const again = !!req.force || (f.id < 0 && !!was && was.sha !== h);
      // read again from the start: what the file gave before is dropped when its turn comes, not now,
      // so a stopped run leaves the files it didn't reach as they were
      const from = again ? 0 : store.beginFile(f.id, h, ps.length).done;
      texts.set(f.id, { text, pieces: ps, from, sha: h, again });
      total += ps.length - from;
    }
    this.abort = new AbortController();
    const signal = this.abort.signal;
    const deadline = Date.now() + (req.maxMinutes ?? 120) * 60_000;
    this.state = {
      ...IDLE,
      status: "running",
      graph,
      model: ref,
      files: files.length,
      total,
      startedAt: new Date().toISOString(),
      errors: [],
    };
    this.changed(true);
    this.onStart?.(graph, ref);
    const local = this.ctx.models.billing(rm.providerId) === "local";
    // online models see names masked, as in chats (masking decides per provider)
    const chat: Chat = local ? (r, s) => rm.provider.chat(r, s) : privacyChat(this.ctx.privacy.forRequest(null, rm.providerId), (r, s) => rm.provider.chat(r, s));
    const opts = this.ctx.models.options(ref);
    const schema = store.schema();
    const schemaOnly = {
      classes: new Set(schema.filter((t) => t.kind === "class").map((t) => t.name)),
      predicates: new Set(schema.filter((t) => t.kind === "predicate").map((t) => t.name)),
    };

    const work = async () => {
      for (const [i, f] of files.entries()) {
        const t = texts.get(f.id);
        if (!t) {
          this.state.errors.push(`${f.rel}: no text`);
          continue;
        }
        if (t.again) {
          store.forgetFile(f.id);
          store.beginFile(f.id, t.sha, t.pieces.length);
        }
        Object.assign(this.state, {
          fileIndex: i + 1,
          file: f.rel,
          pieces: t.pieces.length,
          piece: t.from,
        });
        for (let p = t.from; p < t.pieces.length; p++) {
          if (signal.aborted) return "stopped";
          if (Date.now() > deadline) return "the time budget is used up";
          if (!local) {
            const blocked = this.ctx.budgets.blocked(rm.providerId, null);
            if (blocked) return blocked;
          }
          const piece = t.pieces[p]!;
          try {
            const reply = await this.ask(chat, rm, ref, extractionPrompt(
                piece.text,
                schema,
                f.title ?? f.rel,
                // an imported vocabulary's terms this piece names (M16): their names and types steer the model
                namedIn(store, piece.text, 20).filter((e) => e.imported),
              ), opts, signal);
            const added = ingest(store, f.id, t.text, piece, reply, schemaOnly);
            this.state.added.entities += added.entities;
            this.state.added.relations += added.relations;
          } catch (e) {
            if (signal.aborted) return "stopped";
            this.state.errors.push(`${f.rel}, part ${p + 1}: ${(e as Error).message}`);
            if (this.state.errors.length > 20) return "too many errors";
          }
          store.pieceDone(f.id, p + 1);
          this.state.piece = p + 1;
          this.state.done++;
          this.changed();
        }
      }
      return null;
    };

    void work()
      .then((why) => {
        store.suggestMerges();
        this.state.status = why === "stopped" ? "stopped" : why ? "error" : "done";
        this.state.note = why && why !== "stopped" ? why : null;
      })
      .catch((e: unknown) => {
        this.state.status = "error";
        this.state.note = (e as Error).message;
      })
      .finally(() => {
        this.state.finishedAt = new Date().toISOString();
        this.abort = null;
        this.changed(true);
      });
    return this.state;
  }

  private async ask(
    chat: Chat,
    rm: { modelId: string; providerId: string; model: ModelInfo },
    ref: string,
    prompt: string,
    opts: { numCtx?: number; keepAlive?: string },
    signal: AbortSignal,
  ): Promise<string> {
    let text = "";
    let usage: Usage | null = null;
    for await (const ev of chat(
      {
        model: rm.modelId,
        messages: [{ role: "user", content: prompt }],
        effort: "off",
        options: { temperature: 0, numCtx: opts.numCtx, maxOutputTokens: 4096 },
        keepAlive: opts.keepAlive,
      },
      signal,
    )) {
      if (ev.type === "text_delta") text += ev.text;
      else if (ev.type === "usage") usage = ev.usage;
      else if (ev.type === "done" && ev.stopReason === "error") throw new Error(ev.error ?? "the model failed");
    }
    if (usage)
      this.ctx.chats.insertUsage(
        usageEvent(
          {
            provider: rm.providerId,
            modelRef: ref,
            kind: "extraction",
            billing: this.ctx.models.billing(rm.providerId),
            contextWindow: rm.model.contextWindow,
          },
          usage,
          { contextUsedAtSend: usage.inputTokens },
        ),
      );
    return text;
  }

  /** Tell the browser (at most twice a second while running). */
  private changed(now = false): void {
    if (!now && Date.now() - this.lastBroadcast < 500) return;
    this.lastBroadcast = Date.now();
    this.ctx.broadcast({ type: "graph_changed" });
  }
}

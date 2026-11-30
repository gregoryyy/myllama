// The extraction run (ROAD.md M15): library files, piece by piece, in the background. One run at a
// time; it can be stopped, keeps a time budget, and a new run continues each file where it stopped.
import { createHash } from "node:crypto";
import type { ChatEvent, ChatRequest, ModelInfo, Usage } from "@myllama/core";
import type { ExtensionContext } from "@myllama/extension-api/server";
import { pickDetectionModel } from "@myllama/privacy/nameFinder";
import { privacyChat } from "@myllama/privacy/pseudonyms";
import { usageEvent } from "@myllama/stats/usage";
import { around, extractionPrompt, findQuote, occurrences, pageAt, parseExtraction, pieces, type Piece } from "./extract.ts";
import { nameKey, normPredicate, normType, type Entity, type GraphStore } from "./store.ts";

export interface RunRequest {
  fileIds: number[];
  /** a model ref; default: a local model of 7–15B */
  model?: string;
  /** stop after this many minutes (default 120) */
  maxMinutes?: number;
}

export interface RunState {
  status: "idle" | "running" | "done" | "stopped" | "error";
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
    private readonly store: GraphStore,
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
    const files = req.fileIds.map((id) => this.ctx.library.file(id)).filter((f) => f && f.status === "indexed");
    if (!files.length) throw new Error("none of these files is indexed");
    const texts = new Map<number, { text: string; pieces: Piece[]; from: number }>();
    let total = 0;
    for (const f of files) {
      const text = this.ctx.library.fileText(f!.id);
      if (!text) continue;
      const ps = pieces(text);
      const st = this.store.beginFile(f!.id, createHash("sha256").update(text).digest("hex"), ps.length);
      texts.set(f!.id, { text, pieces: ps, from: st.done });
      total += ps.length - st.done;
    }
    this.abort = new AbortController();
    const signal = this.abort.signal;
    const deadline = Date.now() + (req.maxMinutes ?? 120) * 60_000;
    this.state = {
      ...IDLE,
      status: "running",
      model: ref,
      files: files.length,
      total,
      startedAt: new Date().toISOString(),
      errors: [],
    };
    this.changed(true);
    const local = this.ctx.models.billing(rm.providerId) === "local";
    // online models see names masked, as in chats (masking decides per provider)
    const chat: Chat = local ? (r, s) => rm.provider.chat(r, s) : privacyChat(this.ctx.privacy.forRequest(null, rm.providerId), (r, s) => rm.provider.chat(r, s));
    const opts = this.ctx.models.options(ref);
    const schema = this.store.schema();
    const schemaOnly = {
      classes: new Set(schema.filter((t) => t.kind === "class").map((t) => t.name)),
      predicates: new Set(schema.filter((t) => t.kind === "predicate").map((t) => t.name)),
    };

    const work = async () => {
      for (const [i, f] of files.entries()) {
        const t = texts.get(f!.id);
        if (!t) {
          this.state.errors.push(`${f!.rel}: no text`);
          continue;
        }
        Object.assign(this.state, {
          fileIndex: i + 1,
          file: f!.rel,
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
            const reply = await this.ask(chat, rm, ref, extractionPrompt(piece.text, schema, f!.title ?? f!.rel), opts, signal);
            const added = ingest(this.store, f!.id, t.text, piece, reply, schemaOnly);
            this.state.added.entities += added.entities;
            this.state.added.relations += added.relations;
          } catch (e) {
            if (signal.aborted) return "stopped";
            this.state.errors.push(`${f!.rel}, part ${p + 1}: ${(e as Error).message}`);
            if (this.state.errors.length > 20) return "too many errors";
          }
          this.store.pieceDone(f!.id, p + 1);
          this.state.piece = p + 1;
          this.state.done++;
          this.changed();
        }
      }
      return null;
    };

    void work()
      .then((why) => {
        this.store.suggestMerges();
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

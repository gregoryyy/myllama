// Deep research jobs (DESIGN.md §8): a run belongs to an assistant answer but not to the request that
// started it. It keeps going when the browser goes away, saves a checkpoint after the plan and after
// every sub-question, and can be resumed after a stop, a budget limit, a plan review or a restart.
// The report is written into a canvas document; the answer in the chat is its short direct answer.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { clampEffort } from "@myllama/core";
import type {
  ClarifyAnswer,
  ContentPart,
  Conversation,
  GraphChoice,
  ResearchState,
  ResearchStep,
  ServerChatEvent,
  StopReason,
  Usage,
  WebSource,
} from "@myllama/core";
import { CanvasWriter } from "@myllama/documents/canvasWriter";
import type { DatabaseSync } from "node:sqlite";
import type { ChatStore, GraphBasis, ResearchJobInput, ResearchRunner, ResolvedModel, ServerEvent } from "@myllama/extension-api/server";
import type { Documents } from "@myllama/documents/documents";
import { privacyChat, stripPlaceholders, type NameMap, type PrivacyParts } from "@myllama/privacy/pseudonyms";
import { usageEvent } from "@myllama/stats/usage";
import { runResearch, type ResearchCheckpoint, type ResearchDeps, type ResearchOut } from "@myllama/research/research";

export type JobModel = ResolvedModel;

/** What a job was started with (stored, so it can be resumed). */
export type JobInput = ResearchJobInput;

interface JobRow {
  nodeId: string;
  conversationId: string;
  modelRef: string;
  input: JobInput;
  checkpoint: ResearchCheckpoint | null;
  status: "running" | "paused" | "finished";
}

export interface ResearchJobsDeps {
  store: ChatStore;
  /** the database, for the research_jobs table */
  db: DatabaseSync;
  broadcast: (ev: ServerEvent) => void;
  documents: Documents;
  dataDir: string;
  resolve(ref: string): Promise<JobModel>;
  /** the provider type ("anthropic", "claude-code"…) and billing of a provider id */
  billing(providerId: string): "local" | "api" | "subscription";
  options(ref: string): { keepAlive?: string; numCtx?: number; temperature?: number; maxOutputTokens?: number };
  search: ResearchDeps["search"];
  /** the library's best passages for a query (runs whose chat uses the library) */
  library?: NonNullable<ResearchDeps["library"]>;
  fetchPage: ResearchDeps["fetchPage"];
  /** the part of a knowledge graph a run starts from (M17; the knowledge-graph extension), or null */
  graphBasis?(question: string, projectId: string | null, choice: GraphChoice | undefined): GraphBasis | null;
  /** a Stats budget that covers this provider/project is used up */
  budgetBlock(providerId: string, projectId: string | null): string | null;
  /** the current name map (pseudonymization); null when no names are listed */
  names?: (parts: PrivacyParts, conversationId?: string) => NameMap | null;
  /** a canvas document changed (other windows, project files) */
  documentChanged(id: string, versionId: string, content: string): void;
}

/** At most this many research runs go at once; the others wait (a local model answers one request at a time anyway). */
const MAX_RUNNING = 2;

interface Live {
  abort: AbortController;
  listeners: Set<(e: ServerChatEvent) => void>;
  /** for late subscribers: the last state, sources and the report text so far */
  state: ResearchState | null;
  sources: ServerChatEvent | null;
  text: string;
  done: Promise<void>;
}

const RUNNING: ResearchState["status"][] = ["planning", "researching", "writing"];

/** A title for the report: the question, cut at a word. */
export function reportTitle(question: string): string {
  const q = question.replace(/\s+/g, " ").trim();
  return q.length <= 90 ? q : `${q.slice(0, 90).replace(/\s+\S*$/, "")}…`;
}

/**
 * Drops canvas tags a model may wrap its report in (it is written into a document already). Holds back
 * a trailing "<…" that may still become a tag.
 */
export class TagFilter {
  private buf = "";
  feed(text: string): string {
    this.buf += text;
    this.buf = this.buf.replace(/<\/?document\b[^>]*>\n?/g, "");
    const lt = this.buf.lastIndexOf("<");
    const hold = lt >= 0 && !this.buf.slice(lt).includes(">") && this.buf.length - lt < 200 ? lt : this.buf.length;
    const out = this.buf.slice(0, hold);
    this.buf = this.buf.slice(hold);
    return out;
  }
  end(): string {
    const out = this.buf.replace(/<\/?document\b[^>]*>\n?/g, "");
    this.buf = "";
    return out;
  }
}

/** The report's first paragraph (its direct answer), for the chat. */
export function directAnswer(report: string): string {
  const body = report.replace(/^\s*#\s[^\n]*\n+/, "");
  const cut = body.search(/\n#{1,3}\s/);
  const first = (cut >= 0 ? body.slice(0, cut) : body).trim();
  return first.length > 2000 ? `${first.slice(0, 2000).replace(/\s+\S*$/, "")}…` : first;
}

export function sourcesSection(sources: WebSource[]): string {
  return sources.length ? `\n\n## Sources\n\n${sources.map((s, i) => `${i + 1}. [${s.title.replace(/[[\]]/g, "")}](${s.url})`).join("\n")}\n` : "";
}

export class ResearchJobs implements ResearchRunner {
  private live = new Map<string, Live>();

  constructor(private readonly d: ResearchJobsDeps) {}

  // ----- storage

  private row(nodeId: string): JobRow | null {
    const r = this.d.db.prepare("SELECT * FROM research_jobs WHERE node_id = ?").get(nodeId) as Record<string, string | null> | undefined;
    if (!r) return null;
    return {
      nodeId: r.node_id!,
      conversationId: r.conversation_id!,
      modelRef: r.model_ref!,
      input: JSON.parse(r.input!) as JobInput,
      checkpoint: r.checkpoint ? (JSON.parse(r.checkpoint) as ResearchCheckpoint) : null,
      status: r.status as JobRow["status"],
    };
  }

  private save(row: Pick<JobRow, "nodeId"> & Partial<JobRow>): void {
    const t = new Date().toISOString();
    if (row.input) {
      this.d.db
        .prepare(
          `INSERT INTO research_jobs (node_id, conversation_id, model_ref, input, checkpoint, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(node_id) DO UPDATE SET input = excluded.input, checkpoint = excluded.checkpoint, status = excluded.status, updated_at = excluded.updated_at`,
        )
        .run(
          row.nodeId,
          row.conversationId!,
          row.modelRef!,
          JSON.stringify(row.input),
          row.checkpoint ? JSON.stringify(row.checkpoint) : null,
          row.status ?? "running",
          t,
          t,
        );
      return;
    }
    if (row.checkpoint !== undefined)
      this.d.db
        .prepare("UPDATE research_jobs SET checkpoint = ?, updated_at = ? WHERE node_id = ?")
        .run(row.checkpoint ? JSON.stringify(row.checkpoint) : null, t, row.nodeId);
    if (row.status) this.d.db.prepare("UPDATE research_jobs SET status = ?, updated_at = ? WHERE node_id = ?").run(row.status, t, row.nodeId);
  }

  // ----- control

  isRunning(nodeId: string): boolean {
    return this.live.has(nodeId);
  }

  /** Start a job for a new assistant answer. */
  start(args: { conversation: Conversation; nodeId: string; model: JobModel; input: JobInput }): void {
    let input = args.input;
    // a run with the library on starts from a part of the knowledge graph (M17), chosen once and kept for resuming
    if (input.library && input.graphBasis === undefined) {
      let basis: GraphBasis | null = null;
      try {
        basis = this.d.graphBasis?.(input.question, args.conversation.projectId ?? null, input.graph) ?? null;
      } catch {
        // a graph that can't be read leaves the run as it was before M17
      }
      input = { ...input, graphBasis: basis, ...(basis ? { sourcesLabel: `Knowledge graph + ${input.sourcesLabel}` } : {}) };
    }
    this.save({ nodeId: args.nodeId, conversationId: args.conversation.id, modelRef: args.model.ref, input, checkpoint: null, status: "running" });
    this.launch(args.nodeId, args.model);
  }

  /**
   * Continue a stopped, limited, interrupted or paused job: `plan` replaces the sub-questions (plan review),
   * `answers` answer the clarifying questions ([] skips them; M14).
   */
  async resume(nodeId: string, plan?: Array<{ question: string; query?: string }>, answers?: ClarifyAnswer[]): Promise<void> {
    if (this.live.has(nodeId)) return;
    const row = this.row(nodeId);
    if (!row) throw new Error("there is no research run for this answer");
    if (row.status === "finished") {
      const node = this.d.store.getNode(nodeId);
      const st = node?.content.find((p): p is Extract<ContentPart, { type: "research" }> => p.type === "research")?.state;
      if (st?.status === "done" && !st.limited) throw new Error("this research is finished");
    }
    let cp = row.checkpoint;
    if (plan?.length) {
      const old = cp?.steps ?? [];
      const steps: ResearchStep[] = plan
        .map((p) => ({ question: p.question.trim(), query: (p.query?.trim() || p.question.trim()).slice(0, 200) }))
        .filter((p) => p.question)
        .map((p) => {
          // an unchanged sub-question keeps its notes
          const i = old.findIndex((o) => o.question === p.question && o.status === "done");
          return i >= 0 ? { ...old[i]! } : { ...p, status: "pending" as const, sources: 0 };
        });
      const results = steps.map((s) => {
        const i = old.findIndex((o) => o.question === s.question && o.status === "done");
        return i >= 0 ? (cp?.results[i] ?? null) : null;
      });
      cp = { steps, results, elapsedMs: cp?.elapsedMs ?? 0, spentUsd: cp?.spentUsd ?? 0, tokens: cp?.tokens ?? { input: 0, output: 0 } };
    }
    // a resumed job gets its time budget again for the remaining work; plan review happens once, so only
    // a job that has no plan yet (it paused for clarifying questions) still stops to review one
    if (cp) cp = { ...cp, elapsedMs: 0 };
    let input: JobInput = { ...row.input, reviewPlan: cp?.steps.length || plan?.length ? false : row.input.reviewPlan };
    // the questions are asked once: answered or skipped, the run goes on to planning
    if (answers || row.input.answers) {
      const st = this.d.store.getNode(nodeId)?.content.find((p): p is Extract<ContentPart, { type: "research" }> => p.type === "research")?.state;
      input = { ...input, clarify: false, questions: row.input.questions ?? st?.clarify?.questions ?? [], answers: answers ?? row.input.answers };
    }
    this.save({ nodeId, conversationId: row.conversationId, modelRef: row.modelRef, input, checkpoint: cp, status: "running" });
    this.launch(nodeId, await this.d.resolve(row.modelRef));
  }

  stop(nodeId: string): boolean {
    const l = this.live.get(nodeId);
    if (!l) return false;
    l.abort.abort();
    return true;
  }

  /** Add a message to a running job (steering): the steps after it and the report take it into account. */
  steer(nodeId: string, text: string): boolean {
    const l = this.live.get(nodeId);
    const row = this.row(nodeId);
    if (!l || !row) return false;
    const input = { ...row.input, added: [...(row.input.added ?? []), text] };
    this.save({ ...row, input });
    if (l.state) {
      l.state = { ...l.state, added: input.added };
      for (const fn of l.listeners) fn({ type: "research", state: l.state });
    }
    return true;
  }

  /** Live events of a running job (the state so far first). Returns null when it isn't running. */
  subscribe(nodeId: string, fn: (e: ServerChatEvent) => void): { unsubscribe: () => void; done: Promise<void> } | null {
    const l = this.live.get(nodeId);
    if (!l) return null;
    if (l.state) fn({ type: "research", state: l.state });
    if (l.sources) fn(l.sources);
    l.listeners.add(fn);
    return { unsubscribe: () => l.listeners.delete(fn), done: l.done };
  }

  /** At startup: jobs the server stopped in the middle of continue on their own. */
  async resumeInterrupted(): Promise<void> {
    const rows = this.d.db.prepare("SELECT node_id FROM research_jobs WHERE status = 'running'").all() as Array<{ node_id: string }>;
    for (const { node_id } of rows) {
      const node = this.d.store.getNode(node_id);
      if (!node) {
        this.save({ nodeId: node_id, status: "finished" });
        continue;
      }
      try {
        await this.resume(node_id);
      } catch (err) {
        // the model may be gone: leave it resumable by hand
        this.save({ nodeId: node_id, status: "paused" });
        const content = node.content.map((p) =>
          p.type === "research" ? { ...p, state: { ...p.state, status: "interrupted" as const, error: (err as Error).message } } : p,
        );
        this.d.store.finishNode(node_id, { content, stopReason: "error", error: `Research was interrupted: ${(err as Error).message}` });
      }
    }
  }

  // ----- the run

  /** Runs going now; the rest wait for a turn (M17: a branch of questions starts many at once). */
  private running = 0;
  private waiting: Array<() => void> = [];

  /** A turn to run: at once while fewer than MAX_RUNNING run, else when one ends; false when stopped while waiting. */
  private turn(signal: AbortSignal): Promise<boolean> {
    if (this.running < MAX_RUNNING) {
      this.running++;
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const go = () => {
        signal.removeEventListener("abort", stop);
        this.running++;
        resolve(true);
      };
      const stop = () => {
        this.waiting = this.waiting.filter((w) => w !== go);
        resolve(false);
      };
      this.waiting.push(go);
      signal.addEventListener("abort", stop, { once: true });
    });
  }

  private release(): void {
    this.running--;
    this.waiting.shift()?.();
  }

  /** Show a job as waiting for its turn (or, stopped while waiting, as stopped). */
  private showWaiting(nodeId: string, live: Live, status: "queued" | "stopped"): void {
    const row = this.row(nodeId);
    const node = this.d.store.getNode(nodeId);
    if (!row || !node) return;
    const prev = node.content.find((p): p is Extract<ContentPart, { type: "research" }> => p.type === "research")?.state;
    const state: ResearchState = { ...(prev ?? { mode: row.input.mode, steps: [], startedAt: new Date().toISOString(), sources: 0 }), status };
    live.state = state;
    const content: ContentPart[] = [...node.content.filter((p) => p.type !== "research"), { type: "research", state }];
    if (status === "stopped") {
      this.save({ nodeId, status: "paused" });
      this.d.store.finishNode(nodeId, { content, stopReason: "aborted" });
    } else this.d.store.setNodeContent(nodeId, content);
    for (const fn of live.listeners) fn({ type: "research", state });
    const conversation = this.d.store.getConversation(row.conversationId);
    if (conversation) this.d.broadcast({ type: "research_changed", conversationId: conversation.id, nodeId });
  }

  private launch(nodeId: string, m: JobModel): void {
    const abort = new AbortController();
    let resolveDone!: () => void;
    const live: Live = { abort, listeners: new Set(), state: null, sources: null, text: "", done: new Promise((r) => (resolveDone = r)) };
    this.live.set(nodeId, live);
    void (async () => {
      if (this.running >= MAX_RUNNING) this.showWaiting(nodeId, live, "queued");
      if (!(await this.turn(abort.signal))) return this.showWaiting(nodeId, live, "stopped");
      try {
        await this.run(nodeId, m, live);
      } finally {
        this.release();
      }
    })()
      .catch((err: unknown) => {
        console.error(`research job ${nodeId} failed:`, err);
      })
      .finally(() => {
        this.live.delete(nodeId);
        resolveDone();
      });
  }

  private async run(nodeId: string, m: JobModel, live: Live): Promise<void> {
    const { store } = this.d;
    const row = this.row(nodeId)!;
    const node = store.getNode(nodeId);
    const conversation = store.getConversation(row.conversationId);
    if (!node || !conversation) {
      this.save({ nodeId, status: "finished" });
      return;
    }
    const input = row.input;
    // a resumed run writes a new version of the report it wrote before
    const prevDoc = node.content.find((p): p is Extract<ContentPart, { type: "research" }> => p.type === "research")?.state.documentId;
    const report = new ReportRun({ jobs: this, d: this.d, nodeId, conversation, model: m, live, input, prevDoc });
    const runs = runResearch(
      {
        question: input.question,
        context: input.context,
        system: input.system,
        mode: input.mode,
        effort: input.effort,
        budget: input.budget,
        checkpoint: row.checkpoint,
        reviewPlan: input.reviewPlan,
        web: input.web,
        clarify: input.clarify,
        questions: input.questions,
        answers: input.answers,
        graph: input.graphBasis ?? null,
      },
      this.researchDeps(nodeId, conversation, m, input),
      live.abort.signal,
    );
    for await (const out of runs) await report.handle(out);
    await report.finish();
  }

  /** What a run needs from the server: the model (masked when online), search, pages, cost, budgets, steering. */
  private researchDeps(nodeId: string, conversation: Conversation, m: JobModel, input: JobInput): ResearchDeps {
    const { store } = this.d;
    const billing = this.d.billing(m.providerId);
    const hide = input.privacy ?? (input.pseudonymize ? { names: true, mask: true } : null);
    const pseudo = hide && billing !== "local" ? (this.d.names?.(hide, conversation.id) ?? null) : null;
    const opts = this.d.options(m.ref);
    return {
      llm: (req, signal) =>
        privacyChat(pseudo, (r, s) => m.provider.chat(r, s))(
          {
            model: m.modelId,
            messages: req.messages,
            effort: clampEffort(m.model.capabilities.effortLevels, req.effort ?? input.effort),
            nativeWebSearch: req.nativeWebSearch || undefined,
            keepAlive: opts.keepAlive,
            options: { numCtx: opts.numCtx, temperature: opts.temperature, maxOutputTokens: opts.maxOutputTokens },
          },
          signal,
        ),
      // no names to the search provider
      search: pseudo ? (q, s) => this.d.search(stripPlaceholders(pseudo.pseudonymize(q)), s) : this.d.search,
      // the library is on this machine: a masked model's query gets its real names back
      ...(input.library && this.d.library ? { library: (q: string, s: AbortSignal) => this.d.library!(pseudo ? pseudo.restore(q) : q, s) } : {}),
      fetchPage: this.d.fetchPage,
      cost: (u) =>
        billing === "api"
          ? (store.pricer?.({
              conversationId: conversation.id,
              nodeId,
              provider: m.providerId,
              modelRef: m.ref,
              kind: "research",
              billing,
              inputTokens: u.inputTokens,
              outputTokens: u.outputTokens,
              cacheReadTokens: u.cacheReadTokens,
              cacheWriteTokens: u.cacheWriteTokens,
              estimated: false,
            }) ?? null)
          : null,
      blocked: () => (billing === "api" ? this.d.budgetBlock(m.providerId, conversation.projectId ?? null) : null),
      added: () => this.row(nodeId)?.input.added ?? [],
    };
  }

  /** for ReportRun: the job's saved row and saving it */
  rowOf(nodeId: string) {
    return this.row(nodeId);
  }
  saveRow(r: Parameters<ResearchJobs["save"]>[0]): void {
    this.save(r);
  }
}

/**
 * One run's output turned into the answer: the research card and sources (saved as they change, so other
 * windows see progress), usage, checkpoints, the report streamed into a canvas document, the notes file,
 * and finally the answer node with its short direct answer.
 */
class ReportRun {
  private state: ResearchState | null = null;
  private found: WebSource[] = [];
  private readonly total: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
  private readonly started = performance.now();
  private firstTextAt: number | undefined;
  private report = "";
  private docOpen = false;
  private readonly heading: string;
  private readonly tags = new TagFilter();
  private readonly writer: CanvasWriter;
  private saved = 0;
  private stopReason: StopReason = "end";
  private error: string | undefined;
  private paused = false;
  private readonly billing: ReturnType<ResearchJobs["d"]["billing"]>;

  constructor(
    private readonly r: {
      jobs: ResearchJobs;
      d: ResearchJobs["d"];
      nodeId: string;
      conversation: Conversation;
      model: JobModel;
      live: Live;
      input: JobInput;
      prevDoc: string | undefined;
    },
  ) {
    this.heading = reportTitle(r.input.question);
    this.billing = r.d.billing(r.model.providerId);
    const store = r.d.store;
    this.writer = new CanvasWriter({
      documents: r.d.documents,
      conversationId: r.conversation.id,
      nodeId: r.nodeId,
      modelRef: r.model.ref,
      pathIds: new Set([r.nodeId]),
      send: async (e) => this.emit(e),
      onCreate: (id) => {
        const cur = store.getConversation(r.conversation.id);
        if (cur && !cur.openDocuments?.includes(id)) store.updateConversation(cur.id, { openDocuments: [...(cur.openDocuments ?? []), id] }, { touch: false });
      },
      onChange: (id, versionId, content) => r.d.documentChanged(id, versionId, content),
    });
  }

  private emit(e: ServerChatEvent): void {
    for (const fn of this.r.live.listeners) fn(e);
  }

  /** the research card and sources */
  private parts(): ContentPart[] {
    const out: ContentPart[] = [];
    if (this.state) out.push({ type: "research", state: this.state });
    if (this.found.length) out.push({ type: "sources", query: this.r.input.question, provider: this.r.input.sourcesLabel, results: this.found });
    return out;
  }

  /** progress is saved on the answer (at most once a second unless forced) so other windows and a reload see it */
  private persist(force = false): void {
    if (!force && Date.now() - this.saved < 1000) return;
    this.saved = Date.now();
    this.r.d.store.setNodeContent(this.r.nodeId, [...this.parts(), ...this.writer.parts.filter((p) => p.type === "document")]);
    this.r.d.broadcast({ type: "research_changed", conversationId: this.r.conversation.id, nodeId: this.r.nodeId });
  }

  async handle(out: ResearchOut): Promise<void> {
    switch (out.type) {
      case "state":
        return this.onState(out.state);
      case "sources":
        this.found = out.sources;
        this.r.live.sources = { type: "search", status: "done", query: this.r.input.question, provider: this.r.input.sourcesLabel, results: this.found };
        return this.emit(this.r.live.sources);
      case "checkpoint":
        return this.r.jobs.saveRow({ nodeId: this.r.nodeId, checkpoint: out.checkpoint });
      case "text":
        return this.onText(out.text);
      case "usage":
        return this.onUsage(out.usage);
      case "done":
        return this.onDone(out);
    }
  }

  private onState(next: ResearchState): void {
    const added = this.r.jobs.rowOf(this.r.nodeId)?.input.added;
    this.state = added?.length ? { ...next, added } : next;
    this.r.live.state = this.state;
    this.emit({ type: "research", state: this.state });
    this.persist(!RUNNING.includes(next.status));
  }

  private async onText(text: string): Promise<void> {
    this.firstTextAt ??= performance.now();
    if (!this.docOpen) {
      this.docOpen = true;
      const id = this.r.prevDoc && this.r.d.documents.get(this.r.prevDoc) ? ` id="${this.r.prevDoc}"` : "";
      const title = `Research: ${this.heading}`;
      await this.writer.feed(`<document${id} title="${title.replace(/"/g, "'")}" type="markdown">\n# ${this.heading}\n\n`);
    }
    const clean = this.tags.feed(text);
    this.report += clean;
    this.r.live.text += clean;
    if (clean) await this.writer.feed(clean);
    this.persist();
  }

  private onUsage(u: Usage): void {
    this.total.inputTokens += u.inputTokens;
    this.total.outputTokens += u.outputTokens;
    this.total.cacheReadTokens = (this.total.cacheReadTokens ?? 0) + (u.cacheReadTokens ?? 0);
    const { conversation, nodeId, model: m } = this.r;
    this.r.d.store.insertUsage(
      usageEvent(
        {
          conversationId: conversation.id,
          nodeId,
          provider: m.providerId,
          modelRef: m.ref,
          kind: "research",
          billing: this.billing,
          contextWindow: m.model.contextWindow,
        },
        u,
        { contextUsedAtSend: u.inputTokens },
      ),
    );
  }

  private onDone(out: Extract<ResearchOut, { type: "done" }>): void {
    this.paused = !!out.paused;
    if (!out.ok && !this.paused) {
      this.stopReason = out.error === "stopped" ? "aborted" : "error";
      this.error = out.error === "stopped" ? undefined : out.error;
      if (this.state?.status === "stopped" && this.state.limited) {
        this.stopReason = "aborted";
        this.error = this.state.error;
      }
    }
    if (out.notes && this.state) this.saveNotes(out.notes);
  }

  /** the run's notes as a Markdown file next to the data (a convenience: failures are ignored) */
  private saveNotes(notes: string): void {
    try {
      const dir = join(this.r.d.dataDir, "research");
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${this.r.nodeId}.md`);
      writeFileSync(file, notes, "utf8");
      this.state = { ...(this.state as ResearchState), notesPath: file };
    } catch {
      /* notes are a convenience */
    }
  }

  /** Close the report document (with its sources), point the chat to it, and finish the answer. */
  async finish(): Promise<void> {
    const { d, nodeId } = this.r;
    if (this.docOpen) {
      const rest = this.tags.end();
      this.report += rest;
      if (rest) await this.writer.feed(rest);
      if (this.stopReason === "end") await this.writer.feed(sourcesSection(this.found));
      await this.writer.feed("\n</document>");
    }
    await this.writer.finish();
    const doc = this.writer.parts.find((p): p is Extract<ContentPart, { type: "document" }> => p.type === "document");
    if (this.state && doc) this.state = { ...this.state, documentId: doc.ref.documentId };
    const content: ContentPart[] = [...this.parts(), ...this.writer.parts.filter((p) => p.type === "document")];
    const answer = directAnswer(this.report);
    if (answer)
      content.push({
        type: "text",
        text: `${answer}\n\n*The full report${this.stopReason === "end" ? "" : " (unfinished)"} is in the canvas: “${this.heading}”.*`,
      });
    this.total.durationMs = Math.round(performance.now() - this.started);
    if (this.firstTextAt !== undefined) this.total.ttftMs = Math.round(this.firstTextAt - this.started);
    if (this.error) this.emit({ type: "done", stopReason: this.stopReason, error: this.error });
    const finished = d.store.finishNode(nodeId, {
      content,
      usage: this.total.outputTokens ? this.total : undefined,
      stopReason: this.paused ? "end" : this.stopReason,
      error: this.error,
    });
    this.r.jobs.saveRow({ nodeId, status: this.paused || this.state?.status !== "done" || this.state.limited ? "paused" : "finished" });
    const conversation = d.store.getConversation(this.r.conversation.id) ?? this.r.conversation;
    this.emit({ type: "final", node: finished, conversation });
    d.broadcast({ type: "research_changed", conversationId: conversation.id, nodeId });
  }
}

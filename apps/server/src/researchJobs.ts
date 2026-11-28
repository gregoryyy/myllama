// Deep research jobs (DESIGN.md §5.3): a run belongs to an assistant answer but not to the request that
// started it. It keeps going when the browser goes away, saves a checkpoint after the plan and after
// every sub-question, and can be resumed after a stop, a budget limit, a plan review or a restart.
// The report is written into a canvas document; the answer in the chat is its short direct answer.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { clampEffort } from "@myllama/core";
import type { ChatMessage, ContentPart, Conversation, Effort, ModelInfo, Provider, ResearchState, ResearchStep, ServerChatEvent, StopReason, Usage, WebSource } from "@myllama/core";
import { CanvasWriter } from "./canvasWriter.ts";
import type { Store } from "./db.ts";
import type { Documents } from "./documents.ts";
import { broadcast } from "./events.ts";
import { privacyChat, stripPlaceholders, type NameMap, type PrivacyParts } from "./pseudonyms.ts";
import { usageEvent } from "./usage.ts";
import { runResearch, type ResearchBudget, type ResearchCheckpoint, type ResearchDeps } from "./research.ts";

export interface JobModel {
  provider: Provider;
  providerId: string;
  modelId: string;
  model: ModelInfo;
  ref: string;
}

/** What a job was started with (stored, so it can be resumed). */
export interface JobInput {
  question: string;
  context: ChatMessage[];
  system: string | null;
  mode: "native" | "myllama";
  effort?: Effort;
  budget: ResearchBudget;
  reviewPlan: boolean;
  sourcesLabel: string;
  /** what the chat hides from this (non-local) model */
  privacy?: PrivacyParts;
  /** jobs saved before masking had its own switch: names and identifiers */
  pseudonymize?: boolean;
  /** what the user added while it ran (steering), kept so a resumed run still knows */
  added?: string[];
}

interface JobRow {
  nodeId: string;
  conversationId: string;
  modelRef: string;
  input: JobInput;
  checkpoint: ResearchCheckpoint | null;
  status: "running" | "paused" | "finished";
}

export interface ResearchJobsDeps {
  store: Store;
  documents: Documents;
  dataDir: string;
  resolve(ref: string): Promise<JobModel>;
  /** the provider type ("anthropic", "claude-code"…) and billing of a provider id */
  billing(providerId: string): "local" | "api" | "subscription";
  options(ref: string): { keepAlive?: string; numCtx?: number; temperature?: number; maxOutputTokens?: number };
  search: ResearchDeps["search"];
  fetchPage: ResearchDeps["fetchPage"];
  /** a Stats budget that covers this provider/project is used up */
  budgetBlock(providerId: string, projectId: string | null): string | null;
  /** the current name map (pseudonymization); null when no names are listed */
  names?: (parts: PrivacyParts, conversationId?: string) => NameMap | null;
  /** a canvas document changed (other windows, project files) */
  documentChanged(id: string, versionId: string, content: string): void;
}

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

export class ResearchJobs {
  private live = new Map<string, Live>();

  constructor(private readonly d: ResearchJobsDeps) {}

  // ----- storage

  private row(nodeId: string): JobRow | null {
    const r = this.d.store.db.prepare("SELECT * FROM research_jobs WHERE node_id = ?").get(nodeId) as Record<string, string | null> | undefined;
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
      this.d.store.db
        .prepare(
          `INSERT INTO research_jobs (node_id, conversation_id, model_ref, input, checkpoint, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(node_id) DO UPDATE SET input = excluded.input, checkpoint = excluded.checkpoint, status = excluded.status, updated_at = excluded.updated_at`,
        )
        .run(row.nodeId, row.conversationId!, row.modelRef!, JSON.stringify(row.input), row.checkpoint ? JSON.stringify(row.checkpoint) : null, row.status ?? "running", t, t);
      return;
    }
    if (row.checkpoint !== undefined)
      this.d.store.db.prepare("UPDATE research_jobs SET checkpoint = ?, updated_at = ? WHERE node_id = ?").run(row.checkpoint ? JSON.stringify(row.checkpoint) : null, t, row.nodeId);
    if (row.status) this.d.store.db.prepare("UPDATE research_jobs SET status = ?, updated_at = ? WHERE node_id = ?").run(row.status, t, row.nodeId);
  }

  // ----- control

  isRunning(nodeId: string): boolean {
    return this.live.has(nodeId);
  }

  /** Start a job for a new assistant answer. */
  start(args: { conversation: Conversation; nodeId: string; model: JobModel; input: JobInput }): void {
    this.save({ nodeId: args.nodeId, conversationId: args.conversation.id, modelRef: args.model.ref, input: args.input, checkpoint: null, status: "running" });
    this.launch(args.nodeId, args.model);
  }

  /** Continue a stopped, limited, interrupted or plan-review job; `plan` replaces the sub-questions. */
  async resume(nodeId: string, plan?: Array<{ question: string; query?: string }>): Promise<void> {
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
    // a resumed job gets its time budget again for the remaining work; plan review only happens once
    if (cp) cp = { ...cp, elapsedMs: 0 };
    const input = { ...row.input, reviewPlan: false };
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
    const rows = this.d.store.db.prepare("SELECT node_id FROM research_jobs WHERE status = 'running'").all() as Array<{ node_id: string }>;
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

  private launch(nodeId: string, m: JobModel): void {
    const abort = new AbortController();
    let resolveDone!: () => void;
    const live: Live = { abort, listeners: new Set(), state: null, sources: null, text: "", done: new Promise((r) => (resolveDone = r)) };
    this.live.set(nodeId, live);
    void this.run(nodeId, m, live)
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
    let conversation = store.getConversation(row.conversationId);
    if (!node || !conversation) {
      this.save({ nodeId, status: "finished" });
      return;
    }
    const input = row.input;
    // a resumed run writes a new version of the report it wrote before
    const prevDoc = node.content.find((p): p is Extract<ContentPart, { type: "research" }> => p.type === "research")?.state.documentId;
    const emit = (e: ServerChatEvent) => {
      for (const fn of live.listeners) fn(e);
    };
    const billing = this.d.billing(m.providerId);
    const hide = input.privacy ?? (input.pseudonymize ? { names: true, mask: true } : null);
    const pseudo = hide && billing !== "local" ? (this.d.names?.(hide, conversation.id) ?? null) : null;
    const opts = this.d.options(m.ref);
    // the answer's parts: the research card, sources, the report document, then the direct answer
    let state: ResearchState | null = null;
    let found: WebSource[] = [];
    const total: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
    const started = performance.now();
    let firstTextAt: number | undefined;
    let report = "";
    let docOpen = false;
    const heading = reportTitle(input.question);
    const title = `Research: ${heading}`;
    const tags = new TagFilter();
    const writer = new CanvasWriter({
      documents: this.d.documents,
      conversationId: conversation.id,
      nodeId,
      modelRef: m.ref,
      pathIds: new Set([nodeId]),
      send: async (e) => emit(e),
      onCreate: (id) => {
        const cur = store.getConversation(conversation!.id);
        if (cur && !cur.openDocuments?.includes(id)) store.updateConversation(cur.id, { openDocuments: [...(cur.openDocuments ?? []), id] }, { touch: false });
      },
      onChange: (id, versionId, content) => this.d.documentChanged(id, versionId, content),
    });
    const parts = (): ContentPart[] => {
      const out: ContentPart[] = [];
      if (state) out.push({ type: "research", state });
      if (found.length) out.push({ type: "sources", query: input.question, provider: input.sourcesLabel, results: found });
      return out;
    };
    // progress is saved on the answer so other windows and a reload see it
    let saved = 0;
    const persist = (force = false) => {
      if (!force && Date.now() - saved < 1000) return;
      saved = Date.now();
      store.setNodeContent(nodeId, [...parts(), ...writer.parts.filter((p) => p.type === "document")]);
      broadcast({ type: "research_changed", conversationId: conversation!.id, nodeId });
    };

    const runs = runResearch(
      { question: input.question, context: input.context, system: input.system, mode: input.mode, effort: input.effort, budget: input.budget, checkpoint: row.checkpoint, reviewPlan: input.reviewPlan },
      {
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
        fetchPage: this.d.fetchPage,
        cost: (u) =>
          billing === "api"
            ? (store.pricer?.({
                conversationId: conversation!.id,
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
        blocked: () => (billing === "api" ? this.d.budgetBlock(m.providerId, conversation!.projectId ?? null) : null),
        added: () => this.row(nodeId)?.input.added ?? [],
      },
      live.abort.signal,
    );

    let stopReason: StopReason = "end";
    let error: string | undefined;
    let paused = false;
    for await (const out of runs) {
      if (out.type === "state") {
        const added = this.row(nodeId)?.input.added;
        state = added?.length ? { ...out.state, added } : out.state;
        live.state = state;
        emit({ type: "research", state });
        persist(!RUNNING.includes(out.state.status));
      } else if (out.type === "sources") {
        found = out.sources;
        live.sources = { type: "search", status: "done", query: input.question, provider: input.sourcesLabel, results: found };
        emit(live.sources);
      } else if (out.type === "checkpoint") {
        this.save({ nodeId, checkpoint: out.checkpoint });
      } else if (out.type === "text") {
        firstTextAt ??= performance.now();
        if (!docOpen) {
          docOpen = true;
          const id = prevDoc && this.d.documents.get(prevDoc) ? ` id="${prevDoc}"` : "";
          await writer.feed(`<document${id} title="${title.replace(/"/g, "'")}" type="markdown">\n# ${heading}\n\n`);
        }
        const clean = tags.feed(out.text);
        report += clean;
        live.text += clean;
        if (clean) await writer.feed(clean);
        persist();
      } else if (out.type === "usage") {
        total.inputTokens += out.usage.inputTokens;
        total.outputTokens += out.usage.outputTokens;
        total.cacheReadTokens = (total.cacheReadTokens ?? 0) + (out.usage.cacheReadTokens ?? 0);
        store.insertUsage(
          usageEvent(
            { conversationId: conversation.id, nodeId, provider: m.providerId, modelRef: m.ref, kind: "research", billing, contextWindow: m.model.contextWindow },
            out.usage,
            { contextUsedAtSend: out.usage.inputTokens },
          ),
        );
      } else if (out.type === "done") {
        paused = !!out.paused;
        if (!out.ok && !paused) {
          stopReason = out.error === "stopped" ? "aborted" : "error";
          error = out.error === "stopped" ? undefined : out.error;
          if (state?.status === "stopped" && state.limited) {
            stopReason = "aborted";
            error = state.error;
          }
        }
        if (out.notes && state) {
          try {
            const dir = join(this.d.dataDir, "research");
            mkdirSync(dir, { recursive: true });
            const file = join(dir, `${nodeId}.md`);
            writeFileSync(file, out.notes, "utf8");
            state = { ...(state as ResearchState), notesPath: file };
          } catch {
            /* notes are a convenience */
          }
        }
      }
    }

    // close the report document, with its sources, and point the chat to it
    if (docOpen) {
      const rest = tags.end();
      report += rest;
      if (rest) await writer.feed(rest);
      if (stopReason === "end") await writer.feed(sourcesSection(found));
      await writer.feed("\n</document>");
    }
    await writer.finish();
    const doc = writer.parts.find((p): p is Extract<ContentPart, { type: "document" }> => p.type === "document");
    if (state && doc) state = { ...(state as ResearchState), documentId: doc.ref.documentId };
    const content: ContentPart[] = [...parts(), ...writer.parts.filter((p) => p.type === "document")];
    const answer = directAnswer(report);
    if (answer) content.push({ type: "text", text: `${answer}\n\n*The full report${stopReason === "end" ? "" : " (unfinished)"} is in the canvas: “${heading}”.*` });
    total.durationMs = Math.round(performance.now() - started);
    if (firstTextAt !== undefined) total.ttftMs = Math.round(firstTextAt - started);
    if (error) emit({ type: "done", stopReason, error });
    const finished = store.finishNode(nodeId, { content, usage: total.outputTokens ? total : undefined, stopReason: paused ? "end" : stopReason, error });
    this.save({ nodeId, status: paused || state?.status !== "done" || state.limited ? "paused" : "finished" });
    conversation = store.getConversation(conversation.id) ?? conversation;
    emit({ type: "final", node: finished, conversation });
    broadcast({ type: "research_changed", conversationId: conversation.id, nodeId });
  }
}

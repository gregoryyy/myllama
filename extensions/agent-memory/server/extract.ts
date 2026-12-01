// Memory extraction (M39): after each answer a local model reads the turn and suggests what's worth
// keeping — facts, preferences and decisions as sentences, relations between things, typed values —
// each with the user's words it rests on and the date it became true. It sees what memory already
// holds on the subject, so it can say that a suggestion updates or contradicts a memory.
// Suggestions go to the inbox (proposals.ts); runs are queued one at a time, in the background.
import { nodeText, type ChatEvent, type ChatMessage, type Conversation } from "@myllama/core";
import type { ExtensionContext } from "@myllama/extension-api/server";
import { pickDetectionModel } from "@myllama/privacy/nameFinder";
import type { Bearing, Proposals, Suggestion } from "./proposals.ts";
import { ITEM_KINDS, isoDate, normRel, selfName, type AgentMemory, type ItemKind, type Scope, type Where } from "./store.ts";

/** One exchange, as the extractor reads it. */
export interface Turn {
  user: string;
  answer: string;
  /** the day it happened (YYYY-MM-DD) */
  date: string;
  inProject: boolean;
}

/** A memory the extractor is shown, so it can say a suggestion updates or contradicts it. */
export interface Known {
  id: string;
  text: string;
  date: string | null;
}

const USER_MAX = 6000;
const ANSWER_MAX = 3000;
const LIMITS = { memories: 8, values: 6, relations: 6 };

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** The messages that ask a model for a turn's memories. */
export function extractPrompt(turn: Turn, known: Known[]): ChatMessage[] {
  const system = [
    "You keep a long-term memory for the user. From the exchange below, pick what is worth remembering in later, unrelated chats:",
    "facts about the user and the people, projects, organisations, places and things in their life; their preferences; decisions and plans; dates, deadlines and amounts.",
    "Leave out general knowledge, what the assistant explained or looked up, questions, small talk, and what matters only to this chat.",
    "Most exchanges hold nothing worth keeping: then return empty lists.",
    "",
    `Each memory is one self-contained sentence that makes sense without the chat: names instead of pronouns, "the user" for the user, absolute dates instead of "yesterday" or "next week". The exchange happened on ${turn.date}; if the conversation states its own date, use that one.`,
    "",
    "Answer with JSON only, in this shape:",
    '{"memories":[{"text":"…","kind":"fact|preference|profile|decision","about":["names of what it is about"],"said_by":"user|inferred","quote":"the user\'s exact words it rests on","date":"YYYY-MM-DD it became true, if known","scope":"user|project","existing":"the id of a memory below it concerns, or null","relation":"new|same|updates|contradicts","importance":5}],',
    ' "values":[{"entity":"…","entity_type":"contract","key":"end_date","value":"2026-12-31","quote":"…"}],',
    ' "relations":[{"src":"…","rel":"works_at","dst":"…","single":true,"quote":"…"}]}',
    "",
    "said_by: user when the user said it; inferred when you concluded it. relation, set against the memories below: same — it already says this, or less (it will be skipped); updates — the facts changed since that memory (moved, changed jobs, a new deadline), so it is no longer true; contradicts — it conflicts with one and it isn't clear which is right; new — otherwise, including when both can be true.",
    turn.inProject
      ? "scope: project for what belongs to this project's work, user for what is about the user in general."
      : "scope: user.",
    "values: typed facts about a thing (dates as YYYY-MM-DD, amounts with their currency). relations: lower_snake_case; single when it holds one value at a time (lives_in, works_at).",
  ].join("\n");
  const memory = known.length ? known.map((k) => `- [${k.id}]${k.date ? ` (${k.date})` : ""} ${k.text}`).join("\n") : "(nothing yet)";
  const user = `Memories already kept on this subject:\n${memory}\n\nThe exchange:\n\nUser: ${clip(turn.user, USER_MAX)}\n\nAssistant: ${clip(turn.answer, ANSWER_MAX)}`;
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

const squash = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[“”„"'’‘`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
const str = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
/** A name as memory keeps it ("the user" for the user). */
export const who = (v: unknown) => selfName(str(v));
const strs = (v: unknown) => (Array.isArray(v) ? [...new Set(v.map(who).filter(Boolean))].slice(0, 6) : []);

/** The JSON object in a reply (after any thinking, inside any fence), or null. */
export function jsonOf(text: string): Record<string, unknown> | null {
  const t = text.replace(/<think>[\s\S]*?<\/think>/g, "");
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    const v = JSON.parse(t.slice(a, b + 1)) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Where a quote is from: the user's words, the answer, or nowhere (made up). Only a quote found in
 * what the user wrote lets a suggestion count as said by the user.
 */
export function quoteFrom(quote: string, turn: Turn): "user" | "answer" | null {
  const q = squash(quote);
  if (q.length < 3) return null;
  if (squash(turn.user).includes(q)) return "user";
  if (squash(turn.answer).includes(q)) return "answer";
  return null;
}

type Raw = Record<string, unknown>;
const list = (v: unknown, n: number): Raw[] => (Array.isArray(v) ? v.filter((x): x is Raw => !!x && typeof x === "object").slice(0, n) : []);

/** quote, source and date, checked against the turn */
function grounding(r: Raw, turn: Turn): { quote: string | null; source: "user_said" | "model_inferred"; date: string | null } {
  const raw = str(r.quote);
  const from = raw ? quoteFrom(raw, turn) : null;
  const said = from === "user" && str(r.said_by) !== "inferred";
  const d = str(r.date);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(d) && isoDate(d) ? d : null;
  return { quote: from ? raw : null, source: said ? "user_said" : "model_inferred", date };
}

function memoryOf(r: Raw, turn: Turn, known: Set<string>): Suggestion | null {
  const text = str(r.text);
  if (!text || text.length > 400) return null;
  let bearing = (["new", "updates", "contradicts", "same"].includes(str(r.relation)) ? str(r.relation) : "new") as Bearing | "same";
  const existing = str(r.existing);
  const against = known.has(existing) ? existing : null;
  if (!against && bearing !== "new") bearing = "new";
  if (bearing === "same") return null;
  const kind: ItemKind = ITEM_KINDS.includes(str(r.kind) as ItemKind) ? (str(r.kind) as ItemKind) : "fact";
  const scope: Scope = turn.inProject && str(r.scope) === "project" ? "project" : "user";
  const imp = typeof r.importance === "number" ? Math.round(Math.min(10, Math.max(1, r.importance))) : 5;
  return { kind: "item", data: { text, kind, about: strs(r.about), scope, importance: imp }, bearing, against: bearing === "new" ? null : against, ...grounding(r, turn) };
}

function valueOf(r: Raw, turn: Turn): Suggestion | null {
  const entity = who(r.entity);
  const key = normRel(str(r.key));
  const value = str(r.value);
  if (!entity || !key || !value || value.length > 200) return null;
  return { kind: "value", data: { entity, key, value, entityType: str(r.entity_type) || undefined }, bearing: "new", against: null, ...grounding(r, turn) };
}

function relationOf(r: Raw, turn: Turn): Suggestion | null {
  const src = who(r.src);
  const rel = normRel(str(r.rel));
  const dst = who(r.dst);
  if (!src || !rel || !dst || rel === "about") return null;
  return { kind: "relation", data: { src, rel, dst, single: r.single === true, srcType: str(r.src_type) || undefined, dstType: str(r.dst_type) || undefined }, bearing: "new", against: null, ...grounding(r, turn) };
}

/** The suggestions in a model's reply: checked, without repeats, at most a few of each kind. */
export function parseExtraction(text: string, turn: Turn, knownIds: Iterable<string>): Suggestion[] {
  const j = jsonOf(text);
  if (!j) return [];
  const known = new Set(knownIds);
  const out: Suggestion[] = [];
  const seen = new Set<string>();
  const push = (s: Suggestion | null) => {
    if (!s) return;
    const key = `${s.kind}:${squash(s.kind === "item" ? s.data.text : JSON.stringify(s.data))}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(s);
  };
  for (const r of list(j.memories, LIMITS.memories)) push(memoryOf(r, turn, known));
  for (const r of list(j.values, LIMITS.values)) push(valueOf(r, turn));
  for (const r of list(j.relations, LIMITS.relations)) push(relationOf(r, turn));
  return out;
}

/** Whether a suggestion is kept without asking, by Settings → Memory → Confirm suggestions. */
export function keepsAtOnce(confirm: "all" | "inferred" | "none", s: Suggestion): boolean {
  if (s.bearing === "contradicts") return false;
  if (confirm === "none") return true;
  return confirm === "inferred" && s.source === "user_said";
}

/** Too little to hold a memory ("thanks", "ok, go on"). */
export const tooShort = (s: string) => s.replace(/\s+/g, " ").trim().length < 12;

interface Job {
  conversation: Conversation;
  nodeId: string;
  answer: string;
}

/** The extraction queue: one turn at a time, after the answer, never in its way. */
export class Extractor {
  private queue: Job[] = [];
  private running: Job | null = null;
  private idle: Array<() => void> = [];
  /** the last failure, for the inbox ("the model isn't there") */
  lastError: string | null = null;

  constructor(
    private readonly ctx: ExtensionContext,
    private readonly mem: AgentMemory,
    private readonly proposals: Proposals,
  ) {}

  enqueue(conversation: Conversation, nodeId: string, answer: string): void {
    this.queue.push({ conversation, nodeId, answer });
    void this.next();
  }

  status(): { queued: number; running: boolean; lastError: string | null } {
    return { queued: this.queue.length, running: !!this.running, lastError: this.lastError };
  }

  /** Resolves when nothing is queued or running (the memory evaluation waits for this). */
  settled(): Promise<void> {
    if (!this.running && !this.queue.length) return Promise.resolve();
    return new Promise((r) => this.idle.push(r));
  }

  private async next(): Promise<void> {
    if (this.running) return;
    const job = this.queue.shift();
    if (!job) {
      for (const r of this.idle.splice(0)) r();
      return;
    }
    this.running = job;
    try {
      await this.run(job);
      this.lastError = null;
    } catch (e) {
      this.lastError = (e as Error).message;
      console.warn(`[agent-memory] extraction: ${this.lastError}`);
    } finally {
      this.running = null;
      void this.next();
    }
  }

  /** The local model that reads turns: the one set, else the chat's when local, else a small local one. */
  private async model(chatModel: string | null): Promise<string | null> {
    const { models } = this.ctx;
    const set = this.ctx.config().memoryExtract.model;
    const local = async (ref: string) => {
      try {
        return models.billing((await models.resolve(ref)).providerId) === "local";
      } catch {
        return false;
      }
    };
    if (set) {
      if (!(await local(set))) throw new Error(`${set} isn't a local model (memory suggestions use local models only)`);
      return set;
    }
    if (chatModel && (await local(chatModel))) return chatModel;
    const all = await models.list();
    return pickDetectionModel(all, (m) => models.billing(m.provider) === "local", null)?.ref ?? null;
  }

  private async run(job: Job): Promise<void> {
    const cfg = this.ctx.config();
    if (!cfg.memoryEnabled || !cfg.memoryExtract.enabled) return;
    const node = this.ctx.chats.getNode(job.nodeId);
    const parent = node?.parentId ? this.ctx.chats.getNode(node.parentId) : null;
    if (!node || !parent || parent.role !== "user") return;
    const user = nodeText(parent);
    if (tooShort(user)) return;
    const turn: Turn = { user, answer: job.answer, date: parent.createdAt.slice(0, 10), inProject: !!job.conversation.projectId };
    const w: Where = { projectId: job.conversation.projectId ?? null, conversationId: job.conversation.id };
    const ref = await this.model(node.modelRef ?? null);
    if (!ref) throw new Error("no local model to suggest memories with");
    const known = this.mem.recall(`${user}\n${job.answer.slice(0, 1500)}`, w, { limit: 12 }).items.map((i) => ({ id: i.id, text: i.text, date: (i.validFrom ?? i.createdAt).slice(0, 10) }));
    const reply = await this.ask(ref, extractPrompt(turn, known));
    const found = parseExtraction(reply, turn, known.map((k) => k.id));
    for (const s of found) this.proposals.add(s, { ...w, nodeId: job.nodeId }, keepsAtOnce(cfg.memoryExtract.confirm, s));
  }

  private async ask(ref: string, messages: ChatMessage[]): Promise<string> {
    const m = await this.ctx.models.resolve(ref);
    const opts = this.ctx.models.options(m.ref);
    let text = "";
    let error: string | undefined;
    const events: AsyncIterable<ChatEvent> = m.provider.chat(
      { model: m.modelId, messages, effort: "off", keepAlive: opts.keepAlive, options: { numCtx: opts.numCtx, temperature: 0, maxOutputTokens: 2000 } },
      AbortSignal.timeout(5 * 60_000),
    );
    for await (const ev of events) {
      if (ev.type === "text_delta") text += ev.text;
      else if (ev.type === "done" && (ev.stopReason === "error" || ev.stopReason === "refusal")) error = ev.error ?? ev.stopReason;
    }
    if (error && !text) throw new Error(`${ref}: ${error}`);
    return text;
  }
}

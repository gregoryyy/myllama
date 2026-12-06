// Memory extraction (M39): after each answer a local model reads the turn and suggests what's worth
// keeping — facts, preferences and decisions as sentences, relations between things, typed values —
// each with the user's words it rests on and the date it became true. It sees what memory already
// holds on the subject, so it can say that a suggestion updates or contradicts a memory.
// Suggestions go to the inbox (proposals.ts); runs are queued one at a time, in the background.
import { createHash } from "node:crypto";
import { nodeText, type ChatMessage, type Conversation } from "@myllama/core";
import type { ExtensionContext } from "@myllama/extension-api/server";
import { askMemoryModel, memoryModel } from "./llm.ts";
import type { Bearing, FileLine, MemoryFile, Proposals, Suggestion } from "./proposals.ts";
import { ITEM_KINDS, isoDate, normRel, selfName, type AgentMemory, type ItemKind, type Scope, type Where } from "./store.ts";

/** One exchange, as the extractor reads it. */
export interface Turn {
  user: string;
  answer: string;
  /** the day it happened (YYYY-MM-DD): the conversation's own date when it states one, else the day it was sent */
  date: string;
  /** the date was stated in the conversation, so a memory without its own date gets it */
  stated?: boolean;
  inProject: boolean;
}

/** A memory the extractor is shown, so it can say a suggestion updates or contradicts it. */
export interface Known {
  id: string;
  text: string;
  date: string | null;
  /** a line of memory.md (or the project's), sent with every chat */
  line?: FileLine;
  /** an episode (M40): what happened, so a suggestion that only repeats it is skipped; never updated or out of date */
  episode?: boolean;
}

/** An episode stays as it is: a suggestion set against one is new, and doesn't retire it. */
export function sparingEpisodes(found: Suggestion[], known: Known[]): Suggestion[] {
  const eps = new Set(known.filter((k) => k.episode).map((k) => k.id));
  if (!eps.size) return found;
  return found.flatMap((s): Suggestion[] => {
    if (s.kind === "retire" && s.against && eps.has(s.against)) return [];
    const others = s.others?.filter((o) => !eps.has(o.id));
    return s.against && eps.has(s.against) ? [{ ...s, bearing: "new", against: null, others }] : [{ ...s, others }];
  });
}

/** The lines of memory.md that a chat gets (the user's, and its project's), as known memories with ids. */
export function fileLines(file: MemoryFile | undefined, projectId: string | null, max = 60): Known[] {
  if (!file) return [];
  const id = (pid: string | null, line: string) =>
    `md_${createHash("sha1")
      .update(`${pid ?? ""}\n${line.toLowerCase()}`)
      .digest("hex")
      .slice(0, 8)}`;
  const of = (pid: string | null) => file.items(pid).map((line) => ({ id: id(pid, line), text: line, date: null, line: { projectId: pid, line } }));
  return [...(projectId ? of(projectId) : []), ...of(null)].slice(0, max);
}

const USER_MAX = 6000;
const ANSWER_MAX = 3000;
const LIMITS = { memories: 8, values: 6, relations: 6, outdated: 6 };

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
    '{"memories":[{"text":"…","kind":"fact|preference|profile|decision","about":["names of what it is about"],"said_by":"user|inferred","quote":"the user\'s exact words it rests on","date":"YYYY-MM-DD it became true, if known","scope":"user|project","existing":"the id of a memory below it concerns (a list of ids when it makes several out of date), or null","relation":"new|same|updates|contradicts","importance":5}],',
    ' "values":[{"entity":"…","entity_type":"contract","key":"end_date","value":"2026-12-31","quote":"…"}],',
    ' "relations":[{"src":"…","rel":"works_at","dst":"…","single":true,"quote":"…"}]}',
    "",
    "said_by: user when the user said it; inferred when you concluded it. relation, set against the memories below: same — it already says this, or less (it will be skipped); updates — the facts changed since that memory (moved, changed jobs, a new deadline), so it is no longer true; contradicts — it conflicts with one and it isn't clear which is right; new — otherwise, including when both can be true.",
    turn.inProject ? "scope: project for what belongs to this project's work, user for what is about the user in general." : "scope: user.",
    "values: typed facts about a thing (dates as YYYY-MM-DD, amounts with their currency). relations: lower_snake_case; single when it holds one value at a time (lives_in, works_at).",
  ].join("\n");
  const memory = known.length
    ? known
        .map((k) => `- [${k.id}]${k.line ? ` (${k.line.projectId ? "project memory" : "memory.md"}, undated)` : k.date ? ` (${k.date})` : ""} ${k.text}`)
        .join("\n")
    : "(nothing yet)";
  const user = `Memories already kept (memory.md lines go with every chat; the dated ones were recalled for this exchange):\n${memory}\n\nThe exchange:\n\nUser: ${clip(turn.user, USER_MAX)}\n\nAssistant: ${clip(turn.answer, ANSWER_MAX)}`;
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

/**
 * The second question, on its own because small models skip it when it is one part of a bigger task:
 * which kept memories can't be true any more after what the user said? (Also when the newer fact is
 * kept already, e.g. by the chat model's own `remember` while answering.)
 */
export function outdatedPrompt(turn: Turn, known: Known[]): ChatMessage[] {
  const system = [
    "You keep a long-term memory for the user and check it for memories that are out of date.",
    "Read what the user just said and the memories. List each memory that can't be true any more: an old address after a move, a job the user left, a plan that changed, a date that moved. Judge by what the user said and by the newer memories.",
    "A memory that is still true stays, and so does one about something that happened (a visit, a trip, a past decision), even if things have changed since.",
    'Answer with JSON only: {"outdated":[{"id":"…","by":"the id of the memory that replaces it, or null","quote":"the user\'s words that show it, or null"}]}. Most of the time nothing is out of date: {"outdated":[]}.',
  ].join("\n");
  const memories = known.map((k) => `- [${k.id}]${k.line ? "" : k.date ? ` (${k.date})` : ""} ${k.text}`).join("\n");
  return [
    { role: "system", content: system },
    { role: "user", content: `Memories:\n${memories}\n\nThe user just said (on ${turn.date}):\n${clip(turn.user, USER_MAX)}` },
  ];
}

/** The memories a reply to outdatedPrompt retires: known ones only, none twice, none another suggestion already replaces. */
export function parseOutdated(text: string, turn: Turn, kept: Array<Pick<Known, "id" | "text">>, taken: Iterable<string> = []): Suggestion[] {
  const j = jsonOf(text);
  if (!j) return [];
  const known = new Map(kept.map((k) => [k.id, k.text]));
  const seen = new Set(taken);
  return list(j.outdated, LIMITS.outdated).flatMap((r) => outdatedOf(r, turn, known, seen) ?? []);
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

const MONTHS = "january february march april may june july august september october november december".split(" ");

/**
 * A date the text states as the conversation's own ("Today is 2023/05/20", "[This conversation takes
 * place on May 20, 2023]"), as YYYY-MM-DD; the last one if several.
 */
export function statedDate(text: string): string | null {
  const re =
    /\b(?:today is|the date is|takes place on|it is now|as of today,?)\s+(?:\w+day,?\s+)?(?:(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})|([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})|(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+),?\s+(\d{4}))/gi;
  let out: string | null = null;
  for (const m of text.matchAll(re)) {
    const [y, mo, d] = m[1]
      ? [m[1], Number(m[2]), Number(m[3])]
      : m[4]
        ? [m[6]!, MONTHS.indexOf(m[4].toLowerCase()) + 1, Number(m[5])]
        : [m[9]!, MONTHS.indexOf(m[8]!.toLowerCase()) + 1, Number(m[7])];
    const iso = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    if (mo >= 1 && isoDate(iso)?.slice(0, 10) === iso) out = iso;
  }
  return out;
}

/** quote, source and date, checked against the turn */
function grounding(r: Raw, turn: Turn): { quote: string | null; source: "user_said" | "model_inferred"; date: string | null } {
  const raw = str(r.quote);
  const from = raw ? quoteFrom(raw, turn) : null;
  const said = from === "user" && str(r.said_by) !== "inferred";
  const d = str(r.date);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(d) && isoDate(d) ? d : turn.stated ? turn.date : null;
  return { quote: from ? raw : null, source: said ? "user_said" : "model_inferred", date };
}

function memoryOf(r: Raw, turn: Turn, known: Map<string, string>): Suggestion | null {
  const text = str(r.text);
  if (!text || text.length > 400) return null;
  // already kept word for word (the chat model may have saved it while answering)
  if ([...known.values()].some((k) => squash(k) === squash(text))) return null;
  let bearing = (["new", "updates", "contradicts", "same"].includes(str(r.relation)) ? str(r.relation) : "new") as Bearing | "same";
  const ids = [...new Set((Array.isArray(r.existing) ? r.existing : [r.existing]).map(str).filter((id) => known.has(id)))];
  const against = ids[0] ?? null;
  if (!against && bearing !== "new") bearing = "new";
  if (bearing === "same") return null;
  const kind: ItemKind = ITEM_KINDS.includes(str(r.kind) as ItemKind) ? (str(r.kind) as ItemKind) : "fact";
  const scope: Scope = turn.inProject && str(r.scope) === "project" ? "project" : "user";
  const imp = typeof r.importance === "number" ? Math.round(Math.min(10, Math.max(1, r.importance))) : 5;
  return {
    kind: "item",
    data: { text, kind, about: strs(r.about), scope, importance: imp },
    bearing,
    against: bearing === "new" ? null : against,
    ...(bearing === "updates" && ids.length > 1 ? { others: ids.slice(1).map((id) => ({ id })) } : {}),
    ...grounding(r, turn),
  };
}

function suggestionOf(r: Raw, turn: Turn): Suggestion | null {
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
  return {
    kind: "relation",
    data: { src, rel, dst, single: r.single === true, srcType: str(r.src_type) || undefined, dstType: str(r.dst_type) || undefined },
    bearing: "new",
    against: null,
    ...grounding(r, turn),
  };
}

/** A kept memory the turn shows is no longer true (not one a suggested memory already updates). */
function outdatedOf(r: Raw, turn: Turn, known: Map<string, string>, taken: Set<string>): Suggestion | null {
  const id = str(r.id);
  if (!known.has(id) || taken.has(id)) return null;
  taken.add(id);
  const by = str(r.by);
  return {
    kind: "retire",
    data: { text: known.get(id) ?? id, by: known.has(by) && by !== id ? by : null },
    bearing: "updates",
    against: id,
    ...grounding(r, turn),
  };
}

/** The suggestions in a model's reply: checked, without repeats, at most a few of each kind. */
export function parseExtraction(text: string, turn: Turn, kept: Array<string | Pick<Known, "id" | "text">>): Suggestion[] {
  const j = jsonOf(text);
  if (!j) return [];
  const known = new Map(kept.map((k) => (typeof k === "string" ? [k, ""] : [k.id, k.text])));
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
  for (const r of list(j.values, LIMITS.values)) push(suggestionOf(r, turn));
  for (const r of list(j.relations, LIMITS.relations)) push(relationOf(r, turn));
  return out;
}

/** Whether a suggestion is kept without asking, by Settings → Memory → Confirm suggestions. */
export function keepsAtOnce(confirm: "all" | "inferred" | "none", s: Suggestion): boolean {
  if (s.bearing === "contradicts") return false;
  // memory.md is the user's own file: no line of it is taken out without asking
  if (s.kind === "retire" && s.line) return false;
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
    private readonly file: () => MemoryFile | undefined = () => undefined,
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

  private async run(job: Job): Promise<void> {
    const cfg = this.ctx.config();
    if (!cfg.memoryEnabled || !cfg.memoryExtract.enabled) return;
    const node = this.ctx.chats.getNode(job.nodeId);
    const parent = node?.parentId ? this.ctx.chats.getNode(node.parentId) : null;
    if (!node || !parent || parent.role !== "user") return;
    const user = nodeText(parent);
    if (tooShort(user)) return;
    const stated = this.statedBefore(parent.id);
    const turn: Turn = { user, answer: job.answer, date: stated ?? parent.createdAt.slice(0, 10), stated: !!stated, inProject: !!job.conversation.projectId };
    const w: Where = { projectId: job.conversation.projectId ?? null, conversationId: job.conversation.id };
    const ref = await memoryModel(this.ctx, node.modelRef ?? null);
    if (!ref) throw new Error("no local model to suggest memories with");
    const known = this.known(user, job.answer, w);
    const found = parseExtraction(await askMemoryModel(this.ctx, ref, extractPrompt(turn, known)), turn, known);
    const current = known.filter((k) => !k.episode);
    if (current.length) {
      const taken = found.flatMap((s) => [...(s.against ? [s.against] : []), ...(s.others ?? []).map((o) => o.id)]);
      found.push(...parseOutdated(await askMemoryModel(this.ctx, ref, outdatedPrompt(turn, current)), turn, current, taken));
    }
    const lines = new Map(known.flatMap((k) => (k.line ? [[k.id, k.line] as const] : [])));
    const placed = sparingEpisodes(found, known).map((s) => ({
      ...s,
      line: s.against ? (lines.get(s.against) ?? null) : null,
      others: s.others?.map((o) => ({ id: o.id, line: lines.get(o.id) ?? null })),
    }));
    for (const s of placed) this.proposals.add(s, { ...w, nodeId: job.nodeId }, keepsAtOnce(cfg.memoryExtract.confirm, s));
  }

  /** The latest date the user's messages up to this one state as the conversation's own. */
  private statedBefore(nodeId: string): string | null {
    for (let n = this.ctx.chats.getNode(nodeId), i = 0; n && i < 200; n = n.parentId ? this.ctx.chats.getNode(n.parentId) : undefined, i++) {
      const d = n.role === "user" ? statedDate(nodeText(n)) : null;
      if (d) return d;
    }
    return null;
  }

  /** What memory holds that the turn may touch: memory.md's lines, what recall finds, and the user's own facts (an old address doesn't share words with the new one). */
  private known(user: string, answer: string, w: Where): Known[] {
    const dated = (i: { id: string; kind: string; text: string; validFrom: string | null; createdAt: string }): Known => ({
      id: i.id,
      text: i.text,
      date: (i.validFrom ?? i.createdAt).slice(0, 10),
      ...(i.kind === "episode" ? { episode: true } : {}),
    });
    const me = this.mem.find("the user", w);
    const items = [...this.mem.recall(`${user}\n${answer.slice(0, 1500)}`, w, { limit: 12 }).items, ...(me ? this.mem.itemsAbout(me.id, w, 12) : [])];
    const seen = new Set<string>();
    return [...fileLines(this.file(), w.projectId), ...items.filter((i) => !seen.has(i.id) && seen.add(i.id)).map(dated)];
  }
}

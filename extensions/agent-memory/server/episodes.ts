// Episodes and reflection (ROAD.md M40). An episode is a short record of what happened in a chat: what
// was asked, what was found or decided, what is left open. It is written when a chat is compacted and
// when it has been idle for a few hours (a later part of the chat gets an episode of its own), for
// chats of two exchanges or more, by the local model memory suggestions use. It is an agent-memory
// item (kind episode, the project's scope in a project, else the user's), linked to the chat's last
// message and to what it is about, so recall finds it and a new chat in the project is told about it
// ("Last time in this project", the card).
// After a project's new episode, reflection reads the episodes it hasn't read and suggests lessons and
// decisions, each linked `because` to the episodes it rests on. They go to the inbox like the
// suggestions after each answer (M39), so the Confirm setting applies.
import { nodeText, type ChatMessage, type MessageNode } from "@myllama/core";
import type { ExtensionContext } from "@myllama/extension-api/server";
import { jsonOf, keepsAtOnce } from "./extract.ts";
import { askMemoryModel, memoryModel } from "./llm.ts";
import type { Proposals, Suggestion } from "./proposals.ts";
import type { AgentMemory, Where } from "./store.ts";
import { migrate } from "@myllama/extension-api/migrate";

/** a chat is finished after this long without a message */
export const IDLE_MS = 3 * 3600_000;
/** chats idle for longer than this are left alone (no history is summarized all at once) */
const RECENT_MS = 7 * 24 * 3600_000;
const SWEEP_MS = 10 * 60_000;
/** exchanges a part of a chat needs before it gets an episode */
export const MIN_EXCHANGES = 2;
const MESSAGE_MAX = 1500;
const TRANSCRIPT_MAX = 14_000;
/** unread episodes one reflection reads at most */
const REFLECT_MAX = 6;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS amem_episode (
  item_id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, project_id TEXT,
  to_node_id TEXT NOT NULL, to_at TEXT NOT NULL, reflected INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS amem_episode_by_chat ON amem_episode(conversation_id, to_at);
CREATE INDEX IF NOT EXISTS amem_episode_by_project ON amem_episode(project_id, reflected);
`;

type Row = Record<string, unknown>;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const str = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const strs = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);

/** The exchange as the model reads it: each message clipped, the middle left out when it is long. */
export function transcript(nodes: Array<Pick<MessageNode, "role"> & { text: string }>, max = TRANSCRIPT_MAX): string {
  const lines = nodes.map((n) => `${n.role === "user" ? "User" : "Assistant"}: ${clip(n.text.trim(), MESSAGE_MAX)}`);
  const total = lines.reduce((s, l) => s + l.length + 2, 0);
  if (total <= max) return lines.join("\n\n");
  // the start says what it was about, the end where it got to
  const head = lines.slice(0, 2);
  const tail: string[] = [];
  let used = head.reduce((s, l) => s + l.length + 2, 0);
  for (const l of [...lines.slice(2)].reverse()) {
    if (used + l.length + 2 > max) break;
    tail.unshift(l);
    used += l.length + 2;
  }
  return [...head, `[… ${lines.length - head.length - tail.length} messages left out …]`, ...tail].join("\n\n");
}

export function episodePrompt(c: { title: string; date: string; transcript: string; inProject: boolean }): ChatMessage[] {
  return [
    {
      role: "system",
      content: [
        "You keep a long-term memory for the user. Write the episode of a chat: a short record a later chat can rely on.",
        `In two to four sentences, in the past tense and the third person ("the user"): what the user wanted, what was found or done, what was decided${c.inProject ? " for the project" : ""} (say "decided" and name it), and what was left open. Absolute dates, names instead of pronouns. Only what the chat says.`,
        'Answer with JSON only: {"summary":"…","about":["the people, projects, organisations, places and things it was about"]}',
      ].join("\n"),
    },
    { role: "user", content: `Chat “${c.title}”, ${c.date}:\n\n${c.transcript}` },
  ];
}

export function parseEpisode(reply: string): { summary: string; about: string[] } | null {
  const got = jsonOf(reply);
  const summary = str(got?.summary);
  if (summary.length < 20) return null;
  return { summary: clip(summary, 1200), about: strs(got?.about).slice(0, 8) };
}

export interface EpisodeRef {
  id: string;
  date: string;
  text: string;
}

export function reflectPrompt(episodes: EpisodeRef[], known: Array<{ id: string; kind: string; text: string }>): ChatMessage[] {
  const eps = episodes.map((e) => `- [${e.id}] (${e.date}) ${e.text}`).join("\n");
  const have = known.length ? known.map((k) => `- [${k.id}] (${k.kind}) ${k.text}`).join("\n") : "(none yet)";
  return [
    {
      role: "system",
      content: [
        "You keep a long-term memory for a project. Read the episodes (records of the project's chats) and draw what should guide later work:",
        "- decision: something the user decided (a choice, a plan, a rule for the project);",
        "- lesson: something learned that should change how later work is done (what worked, what didn't, a pitfall).",
        "Each one self-contained sentence, with names instead of pronouns, resting on the episodes it cites in `because` (their ids). Only what the episodes support; nothing the kept ones below already say. Most of the time there are none or one or two.",
        'Answer with JSON only: {"items":[{"kind":"decision|lesson","text":"…","because":["i_…"],"about":["names"]}]}',
      ].join("\n"),
    },
    { role: "user", content: `Episodes:\n${eps}\n\nAlready kept for the project:\n${have}` },
  ];
}

/** Reflection's lessons and decisions, as suggestions: each cites at least one of the episodes, none repeats a kept one. */
export function parseReflection(reply: string, episodes: EpisodeRef[], known: Array<{ text: string }>): Suggestion[] {
  const got = jsonOf(reply);
  const ids = new Set(episodes.map((e) => e.id));
  const have = new Set(known.map((k) => k.text.toLowerCase()));
  const list = Array.isArray(got?.items) ? got.items : [];
  const date =
    episodes
      .map((e) => e.date)
      .sort()
      .at(-1) ?? null;
  return list.slice(0, 5).flatMap((x: unknown): Suggestion[] => {
    const o = (x ?? {}) as Record<string, unknown>;
    const text = str(o.text);
    const kind = o.kind === "lesson" ? "lesson" : o.kind === "decision" ? "decision" : null;
    const because = strs(o.because).filter((id) => ids.has(id));
    if (!kind || text.length < 10 || text.length > 400 || !because.length || have.has(text.toLowerCase())) return [];
    return [
      {
        kind: "item",
        data: { text, kind, about: strs(o.about).slice(0, 6), scope: "project", importance: 6, because },
        source: "reflection",
        bearing: "new",
        against: null,
        // shown in the inbox: the episodes it rests on
        quote: clip(because.map((id) => episodes.find((e) => e.id === id)!.text).join(" · "), 400),
        date,
      },
    ];
  });
}

export interface EpisodeStatus {
  queued: number;
  running: boolean;
  lastError: string | null;
}

export class Episodes {
  private queue = new Set<string>();
  private running: string | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private idle: Array<() => void> = [];
  /** the state of each chat the idle check last looked at (its updatedAt), so it looks once per change */
  private checked = new Map<string, string>();
  lastError: string | null = null;

  constructor(
    private readonly ctx: ExtensionContext,
    private readonly mem: AgentMemory,
    private readonly proposals: Proposals,
  ) {
    migrate(ctx.db, "agent-memory.episodes", [SCHEMA]);
  }

  private on(): boolean {
    const cfg = this.ctx.config();
    return cfg.memoryEnabled && cfg.memoryExtract.enabled;
  }

  /** Look for finished chats now and every ten minutes. */
  start(): void {
    this.timer ??= setInterval(() => this.sweep(), SWEEP_MS);
    setTimeout(() => this.sweep(), 30_000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.queue.clear();
  }

  status(): EpisodeStatus {
    return { queued: this.queue.size, running: !!this.running, lastError: this.lastError };
  }

  /** Resolves when nothing is queued or running. */
  settled(): Promise<void> {
    if (!this.running && !this.queue.size) return Promise.resolve();
    return new Promise((r) => this.idle.push(r));
  }

  /** Write the episode of what a chat has said since its last one (compaction, the idle check, a request). */
  enqueue(conversationId: string): void {
    this.queue.add(conversationId);
    void this.next();
  }

  /** The chats idle for a few hours (and not for weeks) with something new since their last episode. */
  sweep(at = Date.now()): void {
    if (!this.on()) return;
    for (const c of this.ctx.chats.listConversations()) {
      const age = at - Date.parse(c.updatedAt);
      if (age > RECENT_MS) break;
      if (age < IDLE_MS || this.checked.get(c.id) === c.updatedAt) continue;
      this.checked.set(c.id, c.updatedAt);
      const last = this.lastAt(c.id);
      if (!last || last < c.updatedAt) this.enqueue(c.id);
    }
  }

  private lastAt(conversationId: string): string | null {
    const r = this.ctx.db.prepare("SELECT max(to_at) AS at FROM amem_episode WHERE conversation_id = ?").get(conversationId) as Row;
    return (r.at as string | null) ?? null;
  }

  private async next(): Promise<void> {
    if (this.running) return;
    const id = this.queue.values().next().value;
    if (!id) {
      for (const r of this.idle.splice(0)) r();
      return;
    }
    this.queue.delete(id);
    this.running = id;
    try {
      await this.write(id);
      this.lastError = null;
    } catch (e) {
      this.lastError = (e as Error).message;
      console.warn(`[agent-memory] episode: ${this.lastError}`);
    } finally {
      this.running = null;
      void this.next();
    }
  }

  /** The chat's messages since its last episode (its own, on the branch it is on). */
  private fresh(conversationId: string): { conv: NonNullable<ReturnType<ExtensionContext["chats"]["getConversation"]>>; nodes: MessageNode[] } | null {
    const conv = this.ctx.chats.getConversation(conversationId);
    if (!conv?.activeLeafId) return null;
    const after = this.lastAt(conversationId) ?? "";
    const nodes = this.ctx.chats
      .ancestors(conv.activeLeafId)
      .filter((n) => n.conversationId === conv.id && (n.role === "user" || n.role === "assistant") && n.createdAt > after && nodeText(n).trim());
    return { conv, nodes };
  }

  /** Write one episode; true when one was written. */
  async write(conversationId: string): Promise<boolean> {
    if (!this.on()) return false;
    const f = this.fresh(conversationId);
    if (!f || f.nodes.filter((n) => n.role === "user").length < MIN_EXCHANGES || f.nodes.at(-1)?.role !== "assistant") return false;
    const { conv, nodes } = f;
    const last = nodes.at(-1)!;
    const ref = await memoryModel(this.ctx, [...nodes].reverse().find((n) => n.modelRef)?.modelRef ?? null);
    if (!ref) throw new Error("no local model to write episodes with");
    const date = last.createdAt.slice(0, 10);
    const text = transcript(nodes.map((n) => ({ role: n.role, text: nodeText(n) })));
    const ep = parseEpisode(
      await askMemoryModel(this.ctx, ref, episodePrompt({ title: conv.title, date, transcript: text, inProject: !!conv.projectId }), 800),
    );
    if (!ep) throw new Error(`${ref} wrote no episode for “${conv.title}”`);
    const w: Where = { projectId: conv.projectId ?? null, conversationId: conv.id };
    const r = this.mem.memorize(
      {
        text: `Chat “${conv.title}” (${date}): ${ep.summary}`,
        kind: "episode",
        about: ep.about,
        scope: conv.projectId ? "project" : "user",
        importance: 4,
        source: "model_inferred",
        validFrom: last.createdAt,
        nodeId: last.id,
      },
      w,
    );
    this.ctx.db
      .prepare("INSERT OR REPLACE INTO amem_episode (item_id, conversation_id, project_id, to_node_id, to_at, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(r.item.id, conv.id, conv.projectId ?? null, last.id, last.createdAt, new Date().toISOString());
    if (conv.projectId) await this.reflect(conv.projectId, ref);
    return true;
  }

  /** Read a project's unread episodes and suggest the lessons and decisions they support. */
  async reflect(projectId: string, ref: string): Promise<number> {
    const rows = this.ctx.db
      .prepare("SELECT item_id, conversation_id FROM amem_episode WHERE project_id = ? AND reflected = 0 ORDER BY to_at DESC LIMIT ?")
      .all(projectId, REFLECT_MAX) as Row[];
    const episodes = rows.flatMap((r) => {
      const i = this.mem.item(r.item_id as string);
      return i && i.status === "active"
        ? [{ id: i.id, date: (i.validFrom ?? i.createdAt).slice(0, 10), text: i.text, conversationId: r.conversation_id as string }]
        : [];
    });
    if (!episodes.length) return 0;
    const w: Where = { projectId, conversationId: episodes[0]!.conversationId };
    const known = this.mem.itemsOfKind(["decision", "lesson"], w, 30).map((i) => ({ id: i.id, kind: i.kind, text: i.text }));
    const found = parseReflection(await askMemoryModel(this.ctx, ref, reflectPrompt(episodes, known), 1200), episodes, known);
    const confirm = this.ctx.config().memoryExtract.confirm;
    for (const s of found) this.proposals.add(s, { ...w, nodeId: null }, keepsAtOnce(confirm, s));
    const done = this.ctx.db.prepare("UPDATE amem_episode SET reflected = 1 WHERE item_id = ?");
    for (const e of episodes) done.run(e.id);
    return found.length;
  }
}

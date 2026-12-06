// Suggested memories (M39): what the extractor found in a turn, held until you accept it (or kept at
// once, as Settings → Memory says). Accepting applies a suggestion to the store: a fact becomes an
// item (replacing the one it updates), a relation an edge, a value an attribute. A contradiction
// asks which to keep: the new one, both (linked `contradicts`), or the old one. Reflection's lessons
// and decisions (M40) come the same way, citing the episodes they rest on.
import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ApiProfile } from "@myllama/extension-api/server";
import type { AgentMemory, ItemKind, Scope, Source, Where } from "./store.ts";
import { migrate } from "@myllama/extension-api/migrate";

export type ProposalKind = "item" | "relation" | "value" | "retire" | "api";
export type ProposalStatus = "pending" | "accepted" | "rejected";
/** how a suggestion stands to what memory holds: new, a later state of it, or in conflict with it */
export type Bearing = "new" | "updates" | "contradicts";

export interface ItemData {
  text: string;
  kind: ItemKind;
  about: string[];
  scope: Scope;
  importance: number;
  /** the episodes a reflected lesson or decision rests on (M40): linked `because` when it is kept */
  because?: string[];
}
export interface RelationData {
  src: string;
  rel: string;
  dst: string;
  single: boolean;
  srcType?: string;
  dstType?: string;
}
/** a kept memory the turn shows is no longer true: `text` as it reads, `by` the memory that replaces it, if any */
export interface RetireData {
  text: string;
  by: string | null;
}
export interface ValueData {
  entity: string;
  entityType?: string;
  key: string;
  value: string;
}

/** a learned API's profile (M46): kept as an `api` thing with its values, and a procedure item saying how to use it */
export type ApiData = ApiProfile;

/** A line of memory.md (or a project's) that a suggestion updates or contradicts. */
export interface FileLine {
  projectId: string | null;
  line: string;
}

interface Common {
  source: Source;
  bearing: Bearing;
  /** what it is set against: an item (i_…) or a memory.md line (md_…, see `line`) */
  against: string | null;
  /** for a memory.md line: which file, and the line as it read */
  line?: FileLine | null;
  /** more memories it makes out of date (an update only): retired when it is accepted */
  others?: Array<{ id: string; line?: FileLine | null }>;
  quote: string | null;
  date: string | null;
}
export type Suggestion =
  | ({ kind: "item"; data: ItemData } & Common)
  | ({ kind: "relation"; data: RelationData } & Common)
  | ({ kind: "value"; data: ValueData } & Common)
  | ({ kind: "retire"; data: RetireData } & Common)
  | ({ kind: "api"; data: ApiData } & Common);

/** What the memory extension offers for memory.md (absent when it is off). */
export interface MemoryFile {
  items(projectId: string | null): string[];
  replace(projectId: string | null, line: string, text: string): boolean;
  remove(projectId: string | null, line: string): boolean;
  add(projectId: string | null, line: string): boolean;
}

export type Proposal = Suggestion & {
  id: string;
  status: ProposalStatus;
  conversationId: string | null;
  nodeId: string | null;
  projectId: string | null;
  /** the line shown for it */
  label: string;
  /** what it updates or contradicts, as shown */
  againstLabel: string | null;
  /** kept without asking (Settings → Memory) */
  auto: boolean;
  createdAt: string;
  decidedAt: string | null;
  /** the record it became (i_…, r_…, e_…#key) */
  resultId: string | null;
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS amem_proposal (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL, source TEXT NOT NULL,
  bearing TEXT NOT NULL, against TEXT, quote TEXT, date TEXT, label TEXT NOT NULL, against_label TEXT,
  conversation_id TEXT, node_id TEXT, project_id TEXT, auto INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, decided_at TEXT, result_id TEXT, line TEXT, others TEXT, retired TEXT);
CREATE INDEX IF NOT EXISTS amem_proposal_by_status ON amem_proposal(status, created_at);
CREATE INDEX IF NOT EXISTS amem_proposal_by_chat ON amem_proposal(conversation_id, node_id);
`;

type Row = Record<string, unknown>;
const now = () => new Date().toISOString();

/** The line a suggestion shows as. */
export function labelOf(s: Suggestion): string {
  if (s.kind === "item") return s.data.text;
  if (s.kind === "api") return apiText(s.data);
  if (s.kind === "retire") return `No longer true: ${s.data.text}`;
  if (s.kind === "relation") return `${s.data.src} —${s.data.rel}→ ${s.data.dst}`;
  return `${s.data.entity}: ${s.data.key} = ${s.data.value}`;
}

/** A learned API as a memory: what it is for, where it answers, its operations and where it was learned. */
export function apiText(d: ApiData): string {
  const ops = d.operations.map((o) => `${o.id} (${o.method} ${o.path})`).join(", ");
  return `API ${d.title}: ${d.summary.trim().replace(/[.!]+$/, "")}. Base URL ${d.baseUrl}${d.auth !== "none" ? `, key as ${d.auth}` : ", no key"}; operations ${ops}; tested ${d.tested.slice(0, 10)}${d.docs.length ? `; docs ${d.docs.join(", ")}` : ""}.`;
}

/** What a turn's suggestions come to, for the line under the answer. */
export interface TurnSummary {
  pending: number;
  kept: number;
  rejected: number;
}

export class Proposals {
  constructor(
    private readonly db: DatabaseSync,
    private readonly mem: AgentMemory,
    private readonly onChange?: () => void,
    /** memory.md, when the memory extension is on */
    private readonly file: () => MemoryFile | undefined = () => undefined,
    /** told of each accepted suggestion (the knowledge graph takes its things and relations, M43) */
    private readonly onAccepted?: (p: Proposal) => void,
  ) {
    migrate(db, "agent-memory.proposals", [SCHEMA]);
  }

  private row(r: Row): Proposal {
    return {
      id: r.id as string,
      kind: r.kind as ProposalKind,
      status: r.status as ProposalStatus,
      data: JSON.parse(r.data as string),
      source: r.source as Source,
      bearing: r.bearing as Bearing,
      against: (r.against as string | null) ?? null,
      quote: (r.quote as string | null) ?? null,
      date: (r.date as string | null) ?? null,
      label: r.label as string,
      againstLabel: (r.against_label as string | null) ?? null,
      conversationId: (r.conversation_id as string | null) ?? null,
      nodeId: (r.node_id as string | null) ?? null,
      projectId: (r.project_id as string | null) ?? null,
      auto: Boolean(r.auto),
      createdAt: r.created_at as string,
      decidedAt: (r.decided_at as string | null) ?? null,
      resultId: (r.result_id as string | null) ?? null,
      line: r.line ? (JSON.parse(r.line as string) as FileLine) : null,
      others: r.others ? JSON.parse(r.others as string) : [],
    } as Proposal;
  }

  get(id: string): Proposal | null {
    const r = this.db.prepare("SELECT * FROM amem_proposal WHERE id = ?").get(id) as Row | undefined;
    return r ? this.row(r) : null;
  }

  /** What the store holds for the record a suggestion is set against, as a line. */
  private againstLabel(s: Pick<Suggestion, "against" | "line" | "others">): string | null {
    const one = (id: string, line?: FileLine | null) =>
      line ? `${line.line} (${line.projectId ? "project memory" : "memory.md"})` : id.startsWith("i_") ? (this.mem.item(id)?.text ?? null) : null;
    const all = [...(s.against ? [one(s.against, s.line)] : []), ...(s.others ?? []).map((o) => one(o.id, o.line))].filter(Boolean);
    return all.length ? all.join("; ") : null;
  }

  /** Keep a suggestion: pending, or applied at once when `keep` (a contradiction always waits). */
  add(s: Suggestion, w: Where & { nodeId: string | null }, keep: boolean): Proposal {
    const id = `p_${randomBytes(4).toString("hex")}`;
    this.db
      .prepare(
        `INSERT INTO amem_proposal (id, kind, status, data, source, bearing, against, quote, date, label, against_label, conversation_id, node_id, project_id, created_at, line, others)
         VALUES (?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        s.kind,
        JSON.stringify(s.data),
        s.source,
        s.bearing,
        s.against,
        s.quote,
        s.date,
        labelOf(s),
        this.againstLabel(s),
        w.conversationId,
        w.nodeId,
        w.projectId,
        now(),
        s.line ? JSON.stringify(s.line) : null,
        s.others?.length ? JSON.stringify(s.others) : null,
      );
    if (keep && s.bearing !== "contradicts") {
      this.db.prepare("UPDATE amem_proposal SET auto = 1 WHERE id = ?").run(id);
      return this.accept(id);
    }
    this.onChange?.();
    return this.get(id)!;
  }

  /** Suggestions, newest first: pending ones (the inbox), a chat's, or a turn's. */
  list(f: { status?: ProposalStatus; conversationId?: string; nodeId?: string; limit?: number } = {}): Proposal[] {
    const cond: string[] = [];
    const args: string[] = [];
    if (f.status) cond.push("status = ?") && args.push(f.status);
    if (f.conversationId) cond.push("conversation_id = ?") && args.push(f.conversationId);
    if (f.nodeId) cond.push("node_id = ?") && args.push(f.nodeId);
    const where = cond.length ? `WHERE ${cond.join(" AND ")}` : "";
    return (this.db.prepare(`SELECT * FROM amem_proposal ${where} ORDER BY created_at DESC, id LIMIT ?`).all(...args, f.limit ?? 200) as Row[]).map((r) =>
      this.row(r),
    );
  }

  pendingCount(): number {
    return Number((this.db.prepare("SELECT count(*) AS n FROM amem_proposal WHERE status = 'pending'").get() as Row).n);
  }

  /** A chat's suggestions by answer: how many wait, were kept or were turned down. */
  byTurn(conversationId: string): Record<string, TurnSummary> {
    const out: Record<string, TurnSummary> = {};
    const rows = this.db
      .prepare("SELECT node_id, status, count(*) AS n FROM amem_proposal WHERE conversation_id = ? AND node_id IS NOT NULL GROUP BY node_id, status")
      .all(conversationId) as Row[];
    for (const r of rows) {
      const t = (out[r.node_id as string] ??= { pending: 0, kept: 0, rejected: 0 });
      const n = Number(r.n);
      if (r.status === "pending") t.pending += n;
      else if (r.status === "accepted") t.kept += n;
      else t.rejected += n;
    }
    return out;
  }

  /**
   * Apply a suggestion to memory. `text` corrects a fact's wording first; for a contradiction, `keep`
   * says which stays: "new" (replaces the old), "both" (linked `contradicts`). Keeping the old one is
   * `reject`.
   */
  accept(id: string, opts: { text?: string; keep?: "new" | "both" } = {}): Proposal {
    const p = this.get(id);
    if (!p) throw new Error("no such suggestion");
    if (p.status !== "pending") return p;
    const w: Where = { projectId: p.projectId, conversationId: p.conversationId };
    const resultId = this.apply(p, w, opts);
    const retired = p.bearing === "updates" ? this.retire(p.others ?? [], resultId, w) : [];
    this.db
      .prepare("UPDATE amem_proposal SET status = 'accepted', decided_at = ?, result_id = ?, label = ?, retired = ? WHERE id = ?")
      .run(now(), resultId, p.kind === "item" && opts.text?.trim() ? opts.text.trim() : p.label, retired.length ? JSON.stringify(retired) : null, id);
    this.onChange?.();
    const done = this.get(id)!;
    try {
      this.onAccepted?.(p.kind === "item" && opts.text?.trim() ? ({ ...done, data: { ...p.data, text: opts.text.trim() } } as Proposal) : done);
    } catch {
      /* the graph is a copy: memory keeps what was accepted either way */
    }
    return done;
  }

  /** The other memories an accepted update makes out of date: items superseded, memory.md lines taken out. Returns the lines taken out, for undo. */
  private retire(others: Array<{ id: string; line?: FileLine | null }>, by: string, w: Where): FileLine[] {
    const out: FileLine[] = [];
    for (const o of others) {
      if (o.line) {
        if (this.file()?.remove(o.line.projectId, o.line.line)) out.push(o.line);
      } else if (o.id.startsWith("i_") && by.startsWith("i_")) this.mem.supersede(o.id, by, w);
    }
    return out;
  }

  /** Retire a memory: a memory.md line comes out, an item is superseded (or archived when nothing replaces it). */
  private retireOne(p: Proposal & { kind: "retire" }, w: Where): string {
    if (p.line) {
      if (!this.file()?.remove(p.line.projectId, p.line.line)) throw new Error("that line isn't in memory.md any more");
      return `mdrm:${JSON.stringify(p.line)}`;
    }
    const id = p.against ?? "";
    const by = p.data.by && this.mem.item(p.data.by)?.status === "active" ? p.data.by : null;
    if (by ? !this.mem.supersede(id, by, w) : !this.mem.forget(id, w)) throw new Error("that memory isn't current any more");
    return id;
  }

  private apply(p: Proposal, w: Where, opts: { text?: string; keep?: "new" | "both" }): string {
    if (p.kind === "retire") return this.retireOne(p, w);
    if (p.kind === "api") return this.keepApi(p, w);
    const base = { source: p.source, quote: p.quote, validFrom: p.date ?? undefined };
    if (p.kind === "item" && p.line && (p.bearing === "updates" || (p.bearing === "contradicts" && opts.keep !== "both"))) {
      // the old one is a line of memory.md: the new wording takes its place there (dates and history stay with agent memory's own records)
      const text = opts.text?.trim() || p.data.text;
      if (this.file()?.replace(p.line.projectId, p.line.line, text)) return `md:${JSON.stringify({ ...p.line, text })}`;
    }
    if (p.kind === "item") {
      const replaces = p.against?.startsWith("i_") && (p.bearing === "updates" || (p.bearing === "contradicts" && opts.keep !== "both")) ? p.against : null;
      const r = this.mem.memorize(
        {
          ...base,
          text: opts.text?.trim() || p.data.text,
          kind: p.data.kind,
          about: p.data.about,
          scope: p.data.scope,
          importance: p.data.importance,
          replaces,
          nodeId: p.nodeId,
        },
        w,
      );
      if (p.bearing === "contradicts" && opts.keep === "both" && p.against && this.mem.item(p.against))
        this.mem.relate({ src: r.item.id, rel: "contradicts", dst: p.against, source: p.source }, w);
      for (const ep of p.data.because ?? [])
        if (this.mem.item(ep)) this.mem.relate({ src: r.item.id, rel: "because", dst: ep, scope: p.data.scope, source: p.source }, w);
      return r.item.id;
    }
    if (p.kind === "relation")
      return this.mem.relate(
        { ...base, src: p.data.src, rel: p.data.rel, dst: p.data.dst, single: p.data.single, srcType: p.data.srcType, dstType: p.data.dstType },
        w,
      ).edge.id;
    const r = this.mem.setAttr({ ...base, entity: p.data.entity, entityType: p.data.entityType, key: p.data.key, value: p.data.value }, w);
    return `${r.attr.entityId}#${r.attr.key}`;
  }

  /**
   * A learned API (M46): the service as a thing of type `api` (its name as another name for it), its
   * values (base URL, spec, version, docs, when tested: earlier ones stay in their history), and a
   * procedure item with the profile, replacing the one an earlier version left.
   */
  private keepApi(p: Proposal & { kind: "api" }, w: Where): string {
    const d = p.data;
    const scope = "user";
    this.mem.resolve(d.title, w, { type: "api", scope, aliases: [d.name], summary: d.summary });
    const replaces = p.against?.startsWith("i_") && this.mem.item(p.against)?.status === "active" ? p.against : null;
    const r = this.mem.memorize(
      { text: apiText(d), kind: "procedure", about: [d.title], scope, importance: 6, source: p.source, replaces, nodeId: p.nodeId },
      w,
    );
    const values: Array<[string, string]> = [
      ["base_url", d.baseUrl],
      ["spec", `${d.spec} (version ${d.version})`],
      ["tested", d.tested.slice(0, 10)],
      ["docs", d.docs.join(", ") || "—"],
    ];
    for (const [key, value] of values)
      this.mem.setAttr({ entity: d.title, entityType: "api", key, value, type: key === "tested" ? "date" : "text", scope, source: p.source }, w);
    return r.item.id;
  }

  /** The item the last accepted profile of this API became (its next version replaces it). */
  lastApiItem(name: string): string | null {
    const rows = this.db
      .prepare("SELECT data, result_id FROM amem_proposal WHERE kind = 'api' AND status = 'accepted' ORDER BY decided_at DESC")
      .all() as Row[];
    const hit = rows.find((r) => (JSON.parse(r.data as string) as ApiData).name === name);
    return (hit?.result_id as string | undefined) ?? null;
  }

  /** Turn a suggestion down (for a contradiction: keep the old memory). */
  reject(id: string): Proposal {
    const p = this.get(id);
    if (!p) throw new Error("no such suggestion");
    if (p.status === "pending") {
      this.db.prepare("UPDATE amem_proposal SET status = 'rejected', decided_at = ? WHERE id = ?").run(now(), id);
      this.onChange?.();
    }
    return this.get(id)!;
  }

  /** Take back a kept suggestion: what it became is forgotten (a fact it replaced stays replaced). */
  undo(id: string): Proposal {
    const p = this.get(id);
    if (!p) throw new Error("no such suggestion");
    if (p.status !== "accepted") return p;
    const retired = (this.db.prepare("SELECT retired FROM amem_proposal WHERE id = ?").get(id) as Row).retired as string | null;
    for (const l of retired ? (JSON.parse(retired) as FileLine[]) : []) this.file()?.add(l.projectId, l.line);
    if (p.kind === "retire") {
      if (p.resultId?.startsWith("mdrm:")) {
        const l = JSON.parse(p.resultId.slice(5)) as FileLine;
        this.file()?.add(l.projectId, l.line);
      } else if (p.resultId) this.mem.restore(p.resultId, { projectId: p.projectId, conversationId: p.conversationId });
    } else if (p.resultId?.startsWith("md:")) {
      // put the memory.md line back as it read
      const r = JSON.parse(p.resultId.slice(3)) as FileLine & { text: string };
      this.file()?.replace(r.projectId, r.text, r.line);
    } else if (p.resultId && !p.resultId.includes("#")) this.mem.forget(p.resultId, { projectId: p.projectId, conversationId: p.conversationId });
    this.db.prepare("UPDATE amem_proposal SET status = 'rejected', decided_at = ? WHERE id = ?").run(now(), id);
    this.onChange?.();
    return this.get(id)!;
  }
}

/** What an accepted suggestion gives the knowledge graph (M43): its things and relations, the fact or the user's words as the quote. Null for a retirement or outside a chat. */
export function factsOf(
  p: Proposal,
): { entities: Array<{ name: string; type?: string }>; relations: Array<{ src: string; rel: string; dst: string }>; quote: string } | null {
  if (!p.conversationId || p.kind === "retire") return null;
  if (p.kind === "api") return { entities: [{ name: p.data.title, type: "api" }], relations: [], quote: p.label };
  if (p.kind === "item") return p.data.about.length ? { entities: p.data.about.map((name) => ({ name })), relations: [], quote: p.data.text } : null;
  if (p.kind === "relation")
    return {
      entities: [
        { name: p.data.src, type: p.data.srcType },
        { name: p.data.dst, type: p.data.dstType },
      ],
      relations: [{ src: p.data.src, rel: p.data.rel, dst: p.data.dst }],
      quote: p.quote ?? p.label,
    };
  return { entities: [{ name: p.data.entity, type: p.data.entityType }], relations: [], quote: p.label };
}

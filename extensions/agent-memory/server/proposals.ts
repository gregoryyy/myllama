// Suggested memories (M39): what the extractor found in a turn, held until you accept it (or kept at
// once, as Settings → Memory says). Accepting applies a suggestion to the store: a fact becomes an
// item (replacing the one it updates), a relation an edge, a value an attribute. A contradiction
// asks which to keep: the new one, both (linked `contradicts`), or the old one.
import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { AgentMemory, ItemKind, Scope, Source, Where } from "./store.ts";

export type ProposalKind = "item" | "relation" | "value";
export type ProposalStatus = "pending" | "accepted" | "rejected";
/** how a suggestion stands to what memory holds: new, a later state of it, or in conflict with it */
export type Bearing = "new" | "updates" | "contradicts";

export interface ItemData {
  text: string;
  kind: ItemKind;
  about: string[];
  scope: Scope;
  importance: number;
}
export interface RelationData {
  src: string;
  rel: string;
  dst: string;
  single: boolean;
  srcType?: string;
  dstType?: string;
}
export interface ValueData {
  entity: string;
  entityType?: string;
  key: string;
  value: string;
}

export type Suggestion =
  | { kind: "item"; data: ItemData; source: Source; bearing: Bearing; against: string | null; quote: string | null; date: string | null }
  | { kind: "relation"; data: RelationData; source: Source; bearing: Bearing; against: string | null; quote: string | null; date: string | null }
  | { kind: "value"; data: ValueData; source: Source; bearing: Bearing; against: string | null; quote: string | null; date: string | null };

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
  created_at TEXT NOT NULL, decided_at TEXT, result_id TEXT);
CREATE INDEX IF NOT EXISTS amem_proposal_by_status ON amem_proposal(status, created_at);
CREATE INDEX IF NOT EXISTS amem_proposal_by_chat ON amem_proposal(conversation_id, node_id);
`;

type Row = Record<string, unknown>;
const now = () => new Date().toISOString();

/** The line a suggestion shows as. */
export function labelOf(s: Suggestion): string {
  if (s.kind === "item") return s.data.text;
  if (s.kind === "relation") return `${s.data.src} —${s.data.rel}→ ${s.data.dst}`;
  return `${s.data.entity}: ${s.data.key} = ${s.data.value}`;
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
  ) {
    db.exec(SCHEMA);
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
    } as Proposal;
  }

  get(id: string): Proposal | null {
    const r = this.db.prepare("SELECT * FROM amem_proposal WHERE id = ?").get(id) as Row | undefined;
    return r ? this.row(r) : null;
  }

  /** What the store holds for the record a suggestion is set against, as a line. */
  private againstLabel(id: string | null): string | null {
    if (!id) return null;
    if (id.startsWith("i_")) return this.mem.item(id)?.text ?? null;
    return null;
  }

  /** Keep a suggestion: pending, or applied at once when `keep` (a contradiction always waits). */
  add(s: Suggestion, w: Where & { nodeId: string | null }, keep: boolean): Proposal {
    const id = `p_${randomBytes(4).toString("hex")}`;
    this.db
      .prepare(
        `INSERT INTO amem_proposal (id, kind, status, data, source, bearing, against, quote, date, label, against_label, conversation_id, node_id, project_id, created_at)
         VALUES (?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, s.kind, JSON.stringify(s.data), s.source, s.bearing, s.against, s.quote, s.date, labelOf(s), this.againstLabel(s.against), w.conversationId, w.nodeId, w.projectId, now());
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
    return (this.db.prepare(`SELECT * FROM amem_proposal ${where} ORDER BY created_at DESC, id LIMIT ?`).all(...args, f.limit ?? 200) as Row[]).map((r) => this.row(r));
  }

  pendingCount(): number {
    return Number((this.db.prepare("SELECT count(*) AS n FROM amem_proposal WHERE status = 'pending'").get() as Row).n);
  }

  /** A chat's suggestions by answer: how many wait, were kept or were turned down. */
  byTurn(conversationId: string): Record<string, TurnSummary> {
    const out: Record<string, TurnSummary> = {};
    const rows = this.db.prepare("SELECT node_id, status, count(*) AS n FROM amem_proposal WHERE conversation_id = ? AND node_id IS NOT NULL GROUP BY node_id, status").all(conversationId) as Row[];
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
    this.db.prepare("UPDATE amem_proposal SET status = 'accepted', decided_at = ?, result_id = ?, label = ? WHERE id = ?").run(now(), resultId, p.kind === "item" && opts.text?.trim() ? opts.text.trim() : p.label, id);
    this.onChange?.();
    return this.get(id)!;
  }

  private apply(p: Proposal, w: Where, opts: { text?: string; keep?: "new" | "both" }): string {
    const base = { source: p.source, quote: p.quote, validFrom: p.date ?? undefined };
    if (p.kind === "item") {
      const replaces = p.against && (p.bearing === "updates" || (p.bearing === "contradicts" && opts.keep !== "both")) ? p.against : null;
      const r = this.mem.memorize({ ...base, text: opts.text?.trim() || p.data.text, kind: p.data.kind, about: p.data.about, scope: p.data.scope, importance: p.data.importance, replaces, nodeId: p.nodeId }, w);
      if (p.bearing === "contradicts" && opts.keep === "both" && p.against && this.mem.item(p.against)) this.mem.relate({ src: r.item.id, rel: "contradicts", dst: p.against, source: p.source }, w);
      return r.item.id;
    }
    if (p.kind === "relation") return this.mem.relate({ ...base, src: p.data.src, rel: p.data.rel, dst: p.data.dst, single: p.data.single, srcType: p.data.srcType, dstType: p.data.dstType }, w).edge.id;
    const r = this.mem.setAttr({ ...base, entity: p.data.entity, entityType: p.data.entityType, key: p.data.key, value: p.data.value }, w);
    return `${r.attr.entityId}#${r.attr.key}`;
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
    if (p.resultId && !p.resultId.includes("#")) this.mem.forget(p.resultId, { projectId: p.projectId, conversationId: p.conversationId });
    this.db.prepare("UPDATE amem_proposal SET status = 'rejected', decided_at = ? WHERE id = ?").run(now(), id);
    this.onChange?.();
    return this.get(id)!;
  }
}

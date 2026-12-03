// Agent memory (docs/research/agent-memory.md): a long-term store laid out on the three axes of Du's
// taxonomy (arXiv:2603.07670 §3) — kind (episodic, semantic, procedural), substrate (text items,
// a graph of entities and relations, typed attributes) and control (tools the model calls, a
// budgeted card) — on the record model of Oracle Agent Memory (arXiv:2607.13157): every record is
// scoped (user, project, chat), points to the chat it came from, and the chats stay the evidence.
// Relations and attributes are versioned (valid_from / valid_to): a change closes the old value
// instead of overwriting it, so "as of" questions still have an answer.
import { estimateTokens } from "@myllama/core";
import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { MemoryBackend } from "./backend.ts";

export type Scope = "user" | "project" | "chat";
export type ItemKind = "fact" | "preference" | "profile" | "episode" | "lesson" | "procedure" | "decision";
export type Source = "user_said" | "model_inferred" | "reflection" | "imported";
export type AttrType = "text" | "number" | "date" | "money";
export const ITEM_KINDS: ItemKind[] = ["fact", "preference", "profile", "episode", "lesson", "procedure", "decision"];
export const SEED_RELATIONS = ["is_a", "part_of", "works_on", "owns", "prefers", "decided", "because", "about", "depends_on", "contradicts", "same_as"];

/** Which chat a call comes from: decides what it can see and where a write lands. */
export interface Where {
  projectId: string | null;
  conversationId: string | null;
  /** projects its project reads (M45): their records are seen, never changed */
  reads?: string[];
}

export interface Entity {
  id: string;
  scope: Scope;
  type: string;
  name: string;
  summary: string | null;
  aliases: string[];
}
export interface Item {
  id: string;
  scope: Scope;
  kind: ItemKind;
  text: string;
  status: "probation" | "active" | "superseded" | "archived";
  importance: number;
  confidence: number;
  source: Source;
  createdAt: string;
  validFrom: string | null;
  validTo: string | null;
  supersededBy: string | null;
}
export interface Edge {
  id: string;
  src: string;
  rel: string;
  dst: string;
  srcName: string;
  dstName: string;
  validFrom: string;
  validTo: string | null;
}
export interface Attr {
  entityId: string;
  entity: string;
  key: string;
  value: string;
  type: AttrType;
  validFrom: string;
  validTo: string | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS amem_entity (
  id TEXT PRIMARY KEY, scope TEXT NOT NULL, project_id TEXT, conversation_id TEXT,
  type TEXT NOT NULL, name TEXT NOT NULL, canonical TEXT NOT NULL, summary TEXT,
  status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS amem_alias (entity_id TEXT NOT NULL, alias TEXT NOT NULL, PRIMARY KEY (entity_id, alias));
CREATE INDEX IF NOT EXISTS amem_alias_by ON amem_alias(alias);
CREATE TABLE IF NOT EXISTS amem_item (
  id TEXT PRIMARY KEY, scope TEXT NOT NULL, project_id TEXT, conversation_id TEXT,
  kind TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 1, importance REAL NOT NULL DEFAULT 5,
  last_access TEXT, uses INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
  valid_from TEXT, valid_to TEXT, superseded_by TEXT, source TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS amem_edge (
  id TEXT PRIMARY KEY, src TEXT NOT NULL, rel TEXT NOT NULL, dst TEXT NOT NULL,
  scope TEXT NOT NULL, project_id TEXT, conversation_id TEXT, confidence REAL NOT NULL DEFAULT 1,
  valid_from TEXT NOT NULL, valid_to TEXT, source TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS amem_edge_src ON amem_edge(src, rel);
CREATE INDEX IF NOT EXISTS amem_edge_dst ON amem_edge(dst, rel);
CREATE TABLE IF NOT EXISTS amem_attr (
  entity_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, type TEXT NOT NULL, num REAL,
  valid_from TEXT NOT NULL, valid_to TEXT, source TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS amem_attr_by ON amem_attr(key, entity_id);
CREATE TABLE IF NOT EXISTS amem_evidence (record_id TEXT NOT NULL, conversation_id TEXT, node_id TEXT, quote TEXT, at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS amem_evidence_by ON amem_evidence(record_id);
CREATE TABLE IF NOT EXISTS amem_log (at TEXT NOT NULL, op TEXT NOT NULL, record_id TEXT, conversation_id TEXT, detail TEXT);
CREATE VIRTUAL TABLE IF NOT EXISTS amem_fts USING fts5(text, rid UNINDEXED);
`;

const STOP = new Set(
  "the and for are but not you your with this that what when where which who why how was were has have had can could would should will from into about there their them they then than our out all any its it's let me my mine please tell know does did just also some more most very much many der die das und ist ein eine nicht mit von zu".split(" "),
);

export const canonical = (s: string) => s.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
const SELF = new Set(["user", "the user", "me", "i", "myself", "you"]);
/** A name as memory keeps it: the user is always "the user", whoever writes, so their facts meet in one entity. */
export const selfName = (s: string) => (SELF.has(canonical(s)) ? "the user" : s.replace(/\s+/g, " ").trim());
export const normRel = (s: string) =>
  canonical(s)
    .replace(/[^\p{L}\p{N}]+/gu, "_")
    .replace(/^_+|_+$/g, "");
const newId = (p: "e" | "i" | "r") => `${p}_${randomBytes(4).toString("hex")}`;
const now = () => new Date().toISOString();

/** A date the model gave ("2026", "2026-03", "2026-03-04", ISO) as an ISO timestamp; null when it isn't one. */
export function isoDate(v: unknown): string | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const s = v.trim();
  const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/.exec(s);
  const d = m ? new Date(Date.UTC(Number(m[1]), Number(m[2] ?? 1) - 1, Number(m[3] ?? 1))) : new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** What an attribute value is, and the number it compares by (dates as days since 1970). */
export function typedValue(value: string, type?: AttrType): { type: AttrType; num: number | null } {
  const v = value.trim();
  const money = /^(?:([€$£])\s*)?(-?\d[\d,]*(?:\.\d+)?)\s*(EUR|USD|GBP|CHF|JPY|€|\$|£)?$/i.exec(v);
  const asNum = (s: string) => Number(s.replace(/,/g, ""));
  if ((type === "date" || !type) && /^\d{4}-\d{2}(-\d{2})?/.test(v) && isoDate(v.slice(0, 10)))
    return { type: "date", num: Math.floor(Date.parse(isoDate(v.slice(0, 10))!) / 86_400_000) };
  if ((type === "money" || !type) && money && (money[1] || money[3])) return { type: "money", num: asNum(money[2]!) };
  if ((type === "number" || type === "money" || !type) && /^-?\d[\d,]*(\.\d+)?$/.test(v)) return { type: type ?? "number", num: asNum(v) };
  return { type: type ?? "text", num: null };
}

/** An FTS5 query from free text: its words (prefix match), OR-ed; null when nothing is left. */
export function ftsQuery(text: string): string | null {
  const words = [...new Set((text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => !STOP.has(w)))].slice(0, 24);
  return words.length ? words.map((w) => `"${w}"*`).join(" OR ") : null;
}

type Row = Record<string, unknown>;

/** An item with the day it became true, so updates can be ordered and days counted. */
/** Days until an unused memory counts half as much: 30, doubled by each use (at most six), as in spaced repetition (M41). */
export const halfLife = (uses: number) => 30 * 2 ** Math.min(6, Math.max(0, uses));
export const dated = (i: Pick<Item, "text" | "validFrom" | "createdAt">) => `${i.text} (${(i.validFrom ?? i.createdAt).slice(0, 10)})`;

export class AgentMemory implements MemoryBackend {
  readonly name = "sqlite";
  constructor(
    private readonly db: DatabaseSync,
    private readonly onChange?: () => void,
  ) {
    db.exec(SCHEMA);
  }

  // ---------- scope: what a chat sees, where a write lands

  /** SQL condition (and its values) for the records a chat can see: the user's, its project's and the ones it reads (M45), its own. */
  private visible(w: Where, t = ""): { sql: string; args: Array<string | null> } {
    const p = t ? `${t}.` : "";
    const projects = [w.projectId ?? "\u0000", ...(w.projectId ? (w.reads ?? []) : [])];
    return {
      sql: `(${p}scope = 'user' OR (${p}scope = 'project' AND ${p}project_id IN (${projects.map(() => "?").join(", ")})) OR (${p}scope = 'chat' AND ${p}conversation_id IS ?))`,
      args: [...projects, w.conversationId ?? "\u0000"],
    };
  }
  /** The scope a write asked for, narrowed to what the chat has (no project → user). */
  private placed(scope: unknown, w: Where): { scope: Scope; projectId: string | null; conversationId: string | null } {
    if (scope === "chat" && w.conversationId) return { scope: "chat", projectId: w.projectId, conversationId: w.conversationId };
    if (scope === "project" && w.projectId) return { scope: "project", projectId: w.projectId, conversationId: null };
    return { scope: "user", projectId: null, conversationId: null };
  }

  private log(op: string, recordId: string | null, w: Where | null, detail?: unknown): void {
    this.db.prepare("INSERT INTO amem_log (at, op, record_id, conversation_id, detail) VALUES (?, ?, ?, ?, ?)").run(now(), op, recordId, w?.conversationId ?? null, detail === undefined ? null : JSON.stringify(detail));
  }
  private evidence(recordId: string, w: Where, quote?: string | null, nodeId?: string | null): void {
    if (!w.conversationId && !quote) return;
    this.db.prepare("INSERT INTO amem_evidence (record_id, conversation_id, node_id, quote, at) VALUES (?, ?, ?, ?, ?)").run(recordId, w.conversationId, nodeId ?? null, quote ?? null, now());
  }
  private index(rid: string, text: string | null): void {
    this.db.prepare("DELETE FROM amem_fts WHERE rid = ?").run(rid);
    if (text) this.db.prepare("INSERT INTO amem_fts (text, rid) VALUES (?, ?)").run(text, rid);
  }
  private changed(): void {
    this.onChange?.();
  }

  // ---------- entities

  private entityRow(r: Row): Entity {
    const aliases = (this.db.prepare("SELECT alias FROM amem_alias WHERE entity_id = ? ORDER BY alias").all(r.id as string) as Row[]).map((a) => a.alias as string);
    return { id: r.id as string, scope: r.scope as Scope, type: r.type as string, name: r.name as string, summary: (r.summary as string | null) ?? null, aliases };
  }
  private reindexEntity(id: string): void {
    const e = this.entity(id);
    if (e) this.index(id, [e.name, ...e.aliases, e.summary ?? "", e.type].join(" · "));
  }

  entity(id: string): Entity | null {
    const r = this.db.prepare("SELECT * FROM amem_entity WHERE id = ? AND status = 'active'").get(id) as Row | undefined;
    return r ? this.entityRow(r) : null;
  }

  /** The entity a chat means by this name or id (an alias match, case-insensitively), or null. */
  find(ref: string, w: Where): Entity | null {
    const s = selfName(ref);
    if (/^e_[0-9a-f]{8}$/.test(s)) return this.entity(s);
    const v = this.visible(w, "e");
    const r = this.db
      .prepare(
        `SELECT e.* FROM amem_entity e JOIN amem_alias a ON a.entity_id = e.id WHERE a.alias = ? AND e.status = 'active' AND ${v.sql}
         ORDER BY CASE e.scope WHEN 'chat' THEN 0 WHEN 'project' THEN 1 ELSE 2 END LIMIT 1`,
      )
      .get(canonical(s), ...v.args) as Row | undefined;
    return r ? this.entityRow(r) : null;
  }

  /** The entity for a name: the one the chat can already see, else a new one where the write lands. */
  resolve(name: string, w: Where, opts: { type?: string; scope?: unknown; aliases?: string[]; summary?: string | null } = {}): Entity {
    const found = this.find(name, w);
    if (found) {
      const more = (opts.aliases ?? []).map(canonical).filter((a) => a && !found.aliases.includes(a));
      for (const a of more) this.db.prepare("INSERT OR IGNORE INTO amem_alias (entity_id, alias) VALUES (?, ?)").run(found.id, a);
      if (found.type === "thing" && opts.type) this.db.prepare("UPDATE amem_entity SET type = ?, updated_at = ? WHERE id = ?").run(normRel(opts.type), now(), found.id);
      if (opts.summary) this.db.prepare("UPDATE amem_entity SET summary = ?, updated_at = ? WHERE id = ?").run(opts.summary, now(), found.id);
      if (more.length || opts.summary || (found.type === "thing" && opts.type)) {
        this.reindexEntity(found.id);
        this.log("update_entity", found.id, w, { aliases: more, summary: opts.summary ?? undefined });
      }
      return this.entity(found.id)!;
    }
    const id = newId("e");
    const at = now();
    const p = this.placed(opts.scope, w);
    const display = selfName(name);
    this.db
      .prepare("INSERT INTO amem_entity (id, scope, project_id, conversation_id, type, name, canonical, summary, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, p.scope, p.projectId, p.conversationId, normRel(opts.type || "thing") || "thing", display, canonical(display), opts.summary ?? null, at, at);
    for (const a of new Set([canonical(display), ...(opts.aliases ?? []).map(canonical)].filter(Boolean))) this.db.prepare("INSERT OR IGNORE INTO amem_alias (entity_id, alias) VALUES (?, ?)").run(id, a);
    this.reindexEntity(id);
    this.evidence(id, w);
    this.log("create_entity", id, w, { name: display, type: opts.type ?? "thing", scope: p.scope });
    return this.entity(id)!;
  }

  // ---------- items: sentences a model can read, linked `about` entities

  private itemRow(r: Row): Item {
    return {
      id: r.id as string,
      scope: r.scope as Scope,
      kind: r.kind as ItemKind,
      text: r.text as string,
      status: r.status as Item["status"],
      importance: r.importance as number,
      confidence: r.confidence as number,
      source: r.source as Source,
      createdAt: r.created_at as string,
      validFrom: (r.valid_from as string | null) ?? null,
      validTo: (r.valid_to as string | null) ?? null,
      supersededBy: (r.superseded_by as string | null) ?? null,
    };
  }
  item(id: string): Item | null {
    const r = this.db.prepare("SELECT * FROM amem_item WHERE id = ?").get(id) as Row | undefined;
    return r ? this.itemRow(r) : null;
  }

  /** Save an item (the same text in the same place isn't saved twice). `replaces` supersedes an older item. */
  memorize(
    a: { text: string; kind?: unknown; about?: string[]; scope?: unknown; importance?: unknown; source?: Source; validFrom?: unknown; replaces?: string | null; quote?: string | null; nodeId?: string | null },
    w: Where,
  ): { item: Item; added: boolean; about: Entity[] } {
    const text = a.text.replace(/\s+/g, " ").trim();
    if (!text) throw new Error("nothing to memorize");
    const kind = ITEM_KINDS.includes(a.kind as ItemKind) ? (a.kind as ItemKind) : "fact";
    const p = this.placed(a.scope, w);
    const about = (a.about ?? []).filter((n) => typeof n === "string" && n.trim()).map((n) => this.resolve(n, w, { scope: p.scope }));
    const dup = this.db
      .prepare("SELECT * FROM amem_item WHERE lower(text) = lower(?) AND scope = ? AND project_id IS ? AND conversation_id IS ? AND status IN ('active', 'probation')")
      .get(text, p.scope, p.projectId, p.conversationId) as Row | undefined;
    if (dup) {
      for (const e of about) this.link(dup.id as string, "about", e.id, w, a.source ?? "model_inferred");
      // said again in another chat: that chat supports it too (deleting one chat keeps it, M41)
      const had = this.db.prepare("SELECT 1 FROM amem_evidence WHERE record_id = ? AND conversation_id IS ?").get(dup.id as string, w.conversationId);
      if (!had) this.evidence(dup.id as string, w, a.quote, a.nodeId);
      return { item: this.itemRow(dup), added: false, about };
    }
    const id = newId("i");
    const at = now();
    const importance = Math.min(10, Math.max(0, typeof a.importance === "number" ? a.importance : 5));
    this.db
      .prepare("INSERT INTO amem_item (id, scope, project_id, conversation_id, kind, text, status, importance, created_at, valid_from, source) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)")
      .run(id, p.scope, p.projectId, p.conversationId, kind, text, importance, at, isoDate(a.validFrom) ?? at, a.source ?? "model_inferred");
    this.index(id, text);
    for (const e of about) this.link(id, "about", e.id, w, a.source ?? "model_inferred");
    this.evidence(id, w, a.quote, a.nodeId);
    if (a.replaces) this.supersede(a.replaces, id, w, at);
    this.log("memorize", id, w, { kind, scope: p.scope, about: about.map((e) => e.id) });
    this.changed();
    return { item: this.item(id)!, added: true, about };
  }

  /** Mark an item as replaced by a newer one; it stays searchable with as_of (what was true before). */
  supersede(oldId: string, byId: string, w: Where, at = now()): boolean {
    const old = this.item(oldId);
    if (!old || (old.status !== "active" && old.status !== "probation") || oldId === byId) return false;
    this.db.prepare("UPDATE amem_item SET status = 'superseded', superseded_by = ?, valid_to = ? WHERE id = ?").run(byId, at, oldId);
    this.log("supersede", oldId, w, { by: byId });
    this.changed();
    return true;
  }

  /** Undo a supersede or forget: the item is current again. */
  restore(id: string, w: Where): boolean {
    // an archived item's links were closed when it was archived (at its valid_to): they open again
    const was = this.db.prepare("SELECT status, valid_to FROM amem_item WHERE id = ?").get(id) as Row | undefined;
    if (was?.status === "archived" && was.valid_to) this.db.prepare("UPDATE amem_edge SET valid_to = NULL WHERE (src = ? OR dst = ?) AND valid_to = ?").run(id, id, was.valid_to as string);
    const n = Number(this.db.prepare("UPDATE amem_item SET status = 'active', superseded_by = NULL, valid_to = NULL WHERE id = ? AND status IN ('superseded', 'archived')").run(id).changes);
    if (!n) return false;
    const it = this.item(id)!;
    this.index(id, it.text);
    this.log("restore", id, w);
    this.changed();
    return true;
  }

  private link(src: string, rel: string, dst: string, w: Where, source: Source): void {
    const open = this.db.prepare("SELECT id FROM amem_edge WHERE src = ? AND rel = ? AND dst = ? AND valid_to IS NULL").get(src, rel, dst);
    if (open) return;
    const s = this.scopeOf(src) ?? this.placed(null, w);
    this.db
      .prepare("INSERT INTO amem_edge (id, src, rel, dst, scope, project_id, conversation_id, valid_from, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(newId("r"), src, rel, dst, s.scope, s.projectId, s.conversationId, now(), source, now());
  }
  private scopeOf(id: string): { scope: Scope; projectId: string | null; conversationId: string | null } | null {
    const table = id.startsWith("e_") ? "amem_entity" : id.startsWith("i_") ? "amem_item" : null;
    if (!table) return null;
    const r = this.db.prepare(`SELECT scope, project_id, conversation_id FROM ${table} WHERE id = ?`).get(id) as Row | undefined;
    return r ? { scope: r.scope as Scope, projectId: (r.project_id as string | null) ?? null, conversationId: (r.conversation_id as string | null) ?? null } : null;
  }

  // ---------- the graph: relations and typed attributes, both versioned

  /**
   * Connect two things. `src` and `dst` are names (resolved to entities, created when new) or ids.
   * `single`: the relation holds one value at a time (works_at), so the open one is closed first.
   */
  relate(
    a: { src: string; rel: string; dst: string; single?: boolean; validFrom?: unknown; scope?: unknown; srcType?: string; dstType?: string; source?: Source; quote?: string | null },
    w: Where,
  ): { edge: Edge; added: boolean; closed: number } {
    const rel = normRel(a.rel);
    if (!rel) throw new Error("missing relation");
    const end = (ref: string, type?: string) => (/^i_[0-9a-f]{8}$/.test(ref.trim()) && this.item(ref.trim()) ? ref.trim() : this.resolve(ref, w, { type, scope: a.scope }).id);
    const src = end(a.src, a.srcType);
    const dst = end(a.dst, a.dstType);
    const at = isoDate(a.validFrom) ?? now();
    const open = this.db.prepare("SELECT id FROM amem_edge WHERE src = ? AND rel = ? AND dst = ? AND valid_to IS NULL").get(src, rel, dst) as Row | undefined;
    if (open) return { edge: this.edge(open.id as string)!, added: false, closed: 0 };
    let closed = 0;
    if (a.single) closed = Number(this.db.prepare("UPDATE amem_edge SET valid_to = ? WHERE src = ? AND rel = ? AND valid_to IS NULL").run(at, src, rel).changes);
    const id = newId("r");
    const p = this.placed(a.scope, w);
    this.db
      .prepare("INSERT INTO amem_edge (id, src, rel, dst, scope, project_id, conversation_id, valid_from, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, src, rel, dst, p.scope, p.projectId, p.conversationId, at, a.source ?? "model_inferred", now());
    this.evidence(id, w, a.quote);
    this.log("relate", id, w, { src, rel, dst, closed });
    this.changed();
    return { edge: this.edge(id)!, added: true, closed };
  }

  private nameOf(id: string): string {
    if (id.startsWith("e_")) return (this.db.prepare("SELECT name FROM amem_entity WHERE id = ?").get(id) as Row | undefined)?.name as string ?? id;
    const t = (this.db.prepare("SELECT text FROM amem_item WHERE id = ?").get(id) as Row | undefined)?.text as string | undefined;
    return t ? `“${t.length > 60 ? `${t.slice(0, 57)}…` : t}”` : id;
  }
  private edgeRow(r: Row): Edge {
    return {
      id: r.id as string,
      src: r.src as string,
      rel: r.rel as string,
      dst: r.dst as string,
      srcName: this.nameOf(r.src as string),
      dstName: this.nameOf(r.dst as string),
      validFrom: r.valid_from as string,
      validTo: (r.valid_to as string | null) ?? null,
    };
  }
  edge(id: string): Edge | null {
    const r = this.db.prepare("SELECT * FROM amem_edge WHERE id = ?").get(id) as Row | undefined;
    return r ? this.edgeRow(r) : null;
  }

  /** Set an entity's attribute (contract.end_date = 2026-12-31): the value before it is closed, not lost. */
  setAttr(a: { entity: string; key: string; value: string; type?: AttrType; entityType?: string; validFrom?: unknown; scope?: unknown; source?: Source; quote?: string | null }, w: Where): { attr: Attr; previous: string | null } {
    const key = normRel(a.key);
    const value = String(a.value ?? "").trim();
    if (!key || !value) throw new Error("missing key or value");
    const e = this.resolve(a.entity, w, { type: a.entityType, scope: a.scope });
    const at = isoDate(a.validFrom) ?? now();
    const prev = this.db.prepare("SELECT value FROM amem_attr WHERE entity_id = ? AND key = ? AND valid_to IS NULL").get(e.id, key) as Row | undefined;
    if (prev?.value === value) return { attr: this.attrs(e.id).find((x) => x.key === key)!, previous: null };
    this.db.prepare("UPDATE amem_attr SET valid_to = ? WHERE entity_id = ? AND key = ? AND valid_to IS NULL").run(at, e.id, key);
    const t = typedValue(value, a.type);
    this.db
      .prepare("INSERT INTO amem_attr (entity_id, key, value, type, num, valid_from, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(e.id, key, value, t.type, t.num, at, a.source ?? "model_inferred", now());
    this.evidence(`${e.id}#${key}`, w, a.quote);
    this.log("set_attr", e.id, w, { key, value, previous: prev?.value ?? null });
    this.changed();
    return { attr: this.attrs(e.id).find((x) => x.key === key)!, previous: (prev?.value as string | undefined) ?? null };
  }

  /** An entity's attributes as of a time (now by default). */
  attrs(entityId: string, asOf?: string | null): Attr[] {
    const t = asOf ?? now();
    const name = this.nameOf(entityId);
    return (
      this.db.prepare("SELECT * FROM amem_attr WHERE entity_id = ? AND valid_from <= ? AND (valid_to IS NULL OR valid_to > ?) ORDER BY key").all(entityId, t, t) as Row[]
    ).map((r) => ({ entityId, entity: name, key: r.key as string, value: r.value as string, type: r.type as AttrType, validFrom: r.valid_from as string, validTo: (r.valid_to as string | null) ?? null }));
  }

  /** Relations touching a record, as of a time. */
  edgesOf(id: string, asOf?: string | null, limit = 40): Edge[] {
    const t = asOf ?? now();
    return (
      this.db
        .prepare("SELECT * FROM amem_edge WHERE (src = ? OR dst = ?) AND valid_from <= ? AND (valid_to IS NULL OR valid_to > ?) ORDER BY valid_from DESC LIMIT ?")
        .all(id, id, t, t, limit) as Row[]
    ).map((r) => this.edgeRow(r));
  }

  /** Items `about` an entity that a chat can see, newest first. */
  itemsAbout(entityId: string, w: Where, limit = 8): Item[] {
    const v = this.visible(w, "i");
    return (
      this.db
        .prepare(`SELECT i.* FROM amem_item i JOIN amem_edge r ON r.src = i.id AND r.rel = 'about' AND r.dst = ? AND r.valid_to IS NULL WHERE i.status = 'active' AND ${v.sql} ORDER BY i.importance DESC, i.created_at DESC LIMIT ?`)
        .all(entityId, ...v.args, limit) as Row[]
    ).map((r) => this.itemRow(r));
  }

  /** The current items of some kinds that a chat can see, newest first (reflection's kept lessons and decisions, M40). */
  itemsOfKind(kinds: ItemKind[], w: Where, limit = 30): Item[] {
    const v = this.visible(w);
    return (
      this.db
        .prepare(`SELECT * FROM amem_item WHERE status = 'active' AND kind IN (${kinds.map(() => "?").join(", ")}) AND ${v.sql} ORDER BY created_at DESC LIMIT ?`)
        .all(...kinds, ...v.args, limit) as Row[]
    ).map((r) => this.itemRow(r));
  }

  /** The project's newest episode from another chat: what happened last time (M40). */
  lastEpisode(w: Where): Item | null {
    if (!w.projectId) return null;
    const r = this.db
      .prepare(
        `SELECT i.* FROM amem_item i WHERE i.kind = 'episode' AND i.status = 'active' AND i.scope = 'project' AND i.project_id = ?
         AND NOT EXISTS (SELECT 1 FROM amem_evidence e WHERE e.record_id = i.id AND e.conversation_id IS ?)
         ORDER BY COALESCE(i.valid_from, i.created_at) DESC, i.created_at DESC LIMIT 1`,
      )
      .get(w.projectId, w.conversationId ?? "\u0000") as Row | undefined;
    return r ? this.itemRow(r) : null;
  }

  // ---------- forgetting: archived here (restorable); deleting a chat removes for good (forgetting.ts, M41)

  /** Archive a record. `cascade` (default): what rests only on an item (a lesson `because` of it) goes too; fading doesn't cascade. */
  forget(id: string, w: Where, why?: string, cascade = true): string | null {
    // a chat sees the projects its project reads (M45), but doesn't change them
    const owner = this.scopeOf(id);
    if (owner?.scope === "project" && owner.projectId && w.reads?.includes(owner.projectId)) return null;
    const at = now();
    if (id.startsWith("i_")) {
      // what rests only on this (a lesson `because` of episodes) goes with it: read before the links close
      const leaning = this.db.prepare("SELECT DISTINCT src FROM amem_edge WHERE rel = 'because' AND dst = ? AND valid_to IS NULL").all(id) as Array<{ src: string }>;
      if (!Number(this.db.prepare("UPDATE amem_item SET status = 'archived', valid_to = ? WHERE id = ? AND status IN ('active', 'probation')").run(at, id).changes)) return null;
      this.db.prepare("UPDATE amem_edge SET valid_to = ? WHERE (src = ? OR dst = ?) AND valid_to IS NULL").run(at, id, id);
      for (const { src } of cascade ? leaning : []) {
        const still = this.db.prepare("SELECT 1 FROM amem_edge WHERE rel = 'because' AND src = ? AND valid_to IS NULL").get(src);
        if (!still) this.forget(src, w, `rested on ${id}`);
      }
    } else if (id.startsWith("e_")) {
      if (!Number(this.db.prepare("UPDATE amem_entity SET status = 'archived', updated_at = ? WHERE id = ? AND status = 'active'").run(at, id).changes)) return null;
      this.db.prepare("UPDATE amem_edge SET valid_to = ? WHERE (src = ? OR dst = ?) AND valid_to IS NULL").run(at, id, id);
      this.db.prepare("UPDATE amem_attr SET valid_to = ? WHERE entity_id = ? AND valid_to IS NULL").run(at, id);
    } else if (id.startsWith("r_")) {
      if (!Number(this.db.prepare("UPDATE amem_edge SET valid_to = ? WHERE id = ? AND valid_to IS NULL").run(at, id).changes)) return null;
    } else return null;
    const name = this.nameOf(id);
    this.index(id, null);
    this.log("forget", id, w, why ? { why } : undefined);
    this.changed();
    return name;
  }

  // ---------- reading

  /** Text search over items and entities a chat can see, ranked by relevance × recency × importance. */
  recall(query: string, w: Where, opts: { kind?: unknown; limit?: number; asOf?: string | null } = {}): { items: Array<Item & { score: number }>; entities: Entity[] } {
    const q = ftsQuery(query);
    if (!q) return { items: [], entities: [] };
    const hits = this.db.prepare("SELECT rid, bm25(amem_fts) AS rank FROM amem_fts WHERE amem_fts MATCH ? ORDER BY rank LIMIT 200").all(q) as Array<{ rid: string; rank: number }>;
    const best = Math.max(1e-9, ...hits.map((h) => -h.rank));
    const rel = new Map(hits.map((h) => [h.rid, Math.max(0, -h.rank) / best]));
    const v = this.visible(w);
    const ids = hits.map((h) => h.rid);
    const kind = ITEM_KINDS.includes(opts.kind as ItemKind) ? (opts.kind as ItemKind) : null;
    const t = opts.asOf ?? null;
    const items: Array<Item & { score: number }> = [];
    const entities: Entity[] = [];
    const nowMs = Date.now();
    for (const id of ids) {
      if (id.startsWith("i_")) {
        const r = this.db
          .prepare(
            `SELECT * FROM amem_item WHERE id = ? AND ${t ? "status IN ('active', 'superseded') AND valid_from <= ? AND (valid_to IS NULL OR valid_to > ?)" : "status = 'active'"} AND ${v.sql}${kind ? " AND kind = ?" : ""}`,
          )
          .get(id, ...(t ? [t, t] : []), ...v.args, ...(kind ? [kind] : [])) as Row | undefined;
        if (!r) continue;
        const it = this.itemRow(r);
        const age = (nowMs - Date.parse((r.last_access as string | null) ?? it.createdAt)) / 86_400_000;
        const recency = 0.5 + 0.5 * Math.exp((-Math.LN2 * age) / halfLife(Number(r.uses ?? 0)));
        const importance = 0.5 + it.importance / 10;
        items.push({ ...it, score: (rel.get(id) ?? 0) * recency * importance });
      } else if (id.startsWith("e_")) {
        const e = this.db.prepare(`SELECT * FROM amem_entity WHERE id = ? AND status = 'active' AND ${v.sql}`).get(id, ...v.args) as Row | undefined;
        if (e) entities.push(this.entityRow(e));
      }
    }
    items.sort((x, y) => y.score - x.score);
    return { items: items.slice(0, opts.limit ?? 20), entities: entities.slice(0, opts.limit ?? 20) };
  }

  /** Entities a text names outright (an alias as a whole word), longest names first. */
  named(text: string, w: Where, limit = 6): Entity[] {
    const lower = canonical(text);
    if (!lower) return [];
    const v = this.visible(w, "e");
    const rows = this.db.prepare(`SELECT a.alias, e.id FROM amem_alias a JOIN amem_entity e ON e.id = a.entity_id WHERE e.status = 'active' AND ${v.sql}`).all(...v.args) as Array<{ alias: string; id: string }>;
    const seen = new Set<string>();
    const out: Entity[] = [];
    for (const r of rows.sort((a, b) => b.alias.length - a.alias.length)) {
      if (seen.has(r.id) || r.alias.length < 2) continue;
      const esc = r.alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`(^|[^\\p{L}\\p{N}])${esc}($|[^\\p{L}\\p{N}])`, "u").test(lower)) {
        seen.add(r.id);
        out.push(this.entity(r.id)!);
        if (out.length >= limit) break;
      }
    }
    return out;
  }

  /**
   * A structured question (not free SQL): entities by type, by attribute (attr op value), by relation,
   * or everything about one entity — as of a time.
   */
  query(
    a: { entity?: string; type?: string; rel?: string; target?: string; attr?: string; op?: string; value?: string; asOf?: unknown; limit?: number },
    w: Where,
  ): { kind: "entity" | "attr" | "rel" | "type"; rows: unknown[]; text: string } {
    const t = isoDate(a.asOf) ?? now();
    const limit = Math.min(100, Math.max(1, a.limit ?? 30));
    const v = this.visible(w, "e");
    const when = isoDate(a.asOf) ? ` (as of ${t.slice(0, 10)})` : "";
    if (a.attr) {
      const key = normRel(a.attr);
      const op = (a.op ?? (a.value === undefined ? "exists" : "eq")).toLowerCase();
      const ops: Record<string, string> = { eq: "=", ne: "!=", lt: "<", le: "<=", gt: ">", ge: ">=" };
      const tv = a.value !== undefined ? typedValue(String(a.value)) : null;
      let cond = "";
      const args: Array<string | number | null> = [];
      if (op === "contains") {
        cond = " AND lower(x.value) LIKE ?";
        args.push(`%${String(a.value ?? "").toLowerCase()}%`);
      } else if (ops[op] && tv) {
        if (tv.num !== null) {
          cond = ` AND x.num ${ops[op]} ?`;
          args.push(tv.num);
        } else {
          cond = ` AND lower(x.value) ${ops[op]} lower(?)`;
          args.push(String(a.value));
        }
      } else if (op !== "exists") throw new Error(`unknown op ${op}: use eq, ne, lt, le, gt, ge, contains or exists`);
      const typeCond = a.type ? " AND e.type = ?" : "";
      const rows = this.db
        .prepare(
          `SELECT e.id, e.name, e.type, x.value, x.valid_from FROM amem_attr x JOIN amem_entity e ON e.id = x.entity_id
           WHERE x.key = ? AND x.valid_from <= ? AND (x.valid_to IS NULL OR x.valid_to > ?) AND e.status = 'active' AND ${v.sql}${typeCond}${cond}
           ORDER BY COALESCE(x.num, 0), e.name LIMIT ?`,
        )
        .all(key, t, t, ...v.args, ...(a.type ? [normRel(a.type)] : []), ...args, limit) as Row[];
      const text = rows.length
        ? rows.map((r) => `- ${r.name} (${r.type}) [${r.id}]: ${key} = ${r.value}`).join("\n")
        : `No entity has ${key}${op === "exists" ? "" : ` ${op} ${a.value}`}${when}.`;
      return { kind: "attr", rows, text: rows.length ? `${key}${op === "exists" ? "" : ` ${op} ${a.value}`}${when}:\n${text}` : text };
    }
    if (a.entity) {
      const e = this.find(a.entity, w);
      if (!e) return { kind: "entity", rows: [], text: `Nothing is remembered about “${a.entity}”.` };
      const attrs = this.attrs(e.id, t);
      const edges = this.edgesOf(e.id, t).filter((x) => x.rel !== "about");
      const items = this.itemsAbout(e.id, w, 12);
      this.touch(items.map((i) => i.id));
      this.log("read", e.id, w, { via: "query_memory" });
      return { kind: "entity", rows: [{ entity: e, attrs, edges, items }], text: this.render(e, attrs, edges, items) + when };
    }
    if (a.rel) {
      const rel = normRel(a.rel);
      const target = a.target ? this.find(a.target, w) : null;
      if (a.target && !target) return { kind: "rel", rows: [], text: `Nothing is remembered about “${a.target}”.` };
      const rows = (
        this.db
          .prepare(`SELECT * FROM amem_edge WHERE rel = ? AND valid_from <= ? AND (valid_to IS NULL OR valid_to > ?)${target ? " AND (dst = ? OR src = ?)" : ""} ORDER BY valid_from DESC LIMIT ?`)
          .all(rel, t, t, ...(target ? [target.id, target.id] : []), limit) as Row[]
      )
        .filter((r) => this.canSee(r.src as string, w) && this.canSee(r.dst as string, w))
        .map((r) => this.edgeRow(r));
      return { kind: "rel", rows, text: rows.length ? rows.map((x) => `- ${x.srcName} —${x.rel}→ ${x.dstName} (since ${x.validFrom.slice(0, 10)})`).join("\n") : `No ${rel} relations${when}.` };
    }
    if (a.type) {
      const rows = (this.db.prepare(`SELECT e.* FROM amem_entity e WHERE e.type = ? AND e.status = 'active' AND ${v.sql} ORDER BY e.name LIMIT ?`).all(normRel(a.type), ...v.args, limit) as Row[]).map((r) =>
        this.entityRow(r),
      );
      return { kind: "type", rows, text: rows.length ? rows.map((e) => `- ${e.name} [${e.id}]${e.summary ? `: ${e.summary}` : ""}`).join("\n") : `No ${normRel(a.type)} is remembered.` };
    }
    throw new Error("give entity, type, rel or attr");
  }

  private canSee(id: string, w: Where): boolean {
    const s = this.scopeOf(id);
    if (!s) return false;
    return s.scope === "user" || (s.scope === "project" && s.projectId === w.projectId) || (s.scope === "chat" && s.conversationId === w.conversationId);
  }
  /** Items the model was given (found by query_memory): each use doubles how long they take to fade. */
  used(ids: string[]): void {
    this.touch(ids);
  }
  private touch(ids: string[]): void {
    const at = now();
    for (const id of ids) this.db.prepare("UPDATE amem_item SET last_access = ?, uses = uses + 1 WHERE id = ?").run(at, id);
  }

  /** One entity as a compact outline (cheaper than triples, readable by small models). */
  render(e: Entity, attrs: Attr[], edges: Edge[], items: Item[]): string {
    const head = `${e.name} (${e.type}) [${e.id}]${e.summary ? `: ${e.summary}` : ""}`;
    const lines = [head];
    if (attrs.length) lines.push(`  ${attrs.map((x) => `${x.key}: ${x.value}`).join("; ")}`);
    const out = edges.filter((x) => x.src === e.id).map((x) => `${x.rel} → ${x.dstName}`);
    const inn = edges.filter((x) => x.dst === e.id).map((x) => `${x.srcName} —${x.rel}→ ${e.name}`);
    if (out.length || inn.length) lines.push(`  ${[...out, ...inn].slice(0, 12).join("; ")}`);
    for (const i of items) lines.push(`  - ${dated(i)} [${i.id}]`);
    return lines.join("\n");
  }

  /**
   * The memory card for a turn: the entities the message names (and those it matches), each with its
   * attributes, relations and facts, then the best other facts — until the budget is used.
   */
  card(query: string | null | undefined, w: Where, budget = 1500, opts: { preview?: boolean } = {}): { text: string; items: Array<{ label: string; tokens: number }> } | null {
    if (!query?.trim()) return null;
    const header = "# Recalled memory\nPicked from long-term memory for this message. It may be out of date; ids in [brackets] work with query_memory, relate and forget. Use what helps; don't recite it.";
    let used = estimateTokens(header);
    const parts: string[] = [];
    const items: Array<{ label: string; tokens: number }> = [];
    const shown = new Set<string>();
    // in a project: what happened in its last other chat comes first (M40)
    const last = this.lastEpisode(w);
    if (last) {
      const line = `Last time in this project: ${last.text} [${last.id}]`;
      const tk = estimateTokens(line);
      used += tk;
      parts.push(line);
      items.push({ label: "Last time in this project", tokens: tk });
      shown.add(last.id);
    }
    const found = this.recall(query, w, { limit: 30 });
    const seeds = [...this.named(query, w)];
    for (const e of found.entities) if (!seeds.some((s) => s.id === e.id) && seeds.length < 6) seeds.push(e);
    for (const e of seeds) {
      const edges = this.edgesOf(e.id).filter((x) => x.rel !== "about");
      const about = this.itemsAbout(e.id, w, 6);
      const block = this.render(e, this.attrs(e.id), edges, about);
      const tk = estimateTokens(block);
      if (used + tk > budget) continue;
      used += tk;
      parts.push(block);
      items.push({ label: `${e.name} (${e.type})`, tokens: tk });
      for (const i of about) shown.add(i.id);
    }
    const loose: string[] = [];
    for (const i of found.items) {
      if (shown.has(i.id)) continue;
      const line = `- ${dated(i)} [${i.id}]`;
      const tk = estimateTokens(line);
      if (used + tk > budget) break;
      used += tk;
      loose.push(line);
      shown.add(i.id);
      items.push({ label: i.text.length > 50 ? `${i.text.slice(0, 47)}…` : i.text, tokens: tk });
    }
    if (loose.length) parts.push(`Related:\n${loose.join("\n")}`);
    if (!parts.length) return null;
    if (opts.preview) return { text: `${header}\n\n${parts.join("\n\n")}`, items };
    this.touch([...shown]);
    this.log("read", null, w, { via: "card", entities: seeds.map((e) => e.id), items: [...shown], tokens: used });
    return { text: `${header}\n\n${parts.join("\n\n")}`, items };
  }

  // ---------- for the page

  overview(w: Where | null, limit = 200): { entities: Array<Entity & { attrs: Attr[] }>; items: Item[]; edges: Edge[]; log: Row[] } {
    const v = w ? this.visible(w) : { sql: "1", args: [] };
    const entities = (this.db.prepare(`SELECT * FROM amem_entity WHERE status = 'active' AND ${v.sql} ORDER BY updated_at DESC LIMIT ?`).all(...v.args, limit) as Row[]).map((r) => {
      const e = this.entityRow(r);
      return { ...e, attrs: this.attrs(e.id) };
    });
    const items = (this.db.prepare(`SELECT * FROM amem_item WHERE status IN ('active', 'probation') AND ${v.sql} ORDER BY created_at DESC LIMIT ?`).all(...v.args, limit) as Row[]).map((r) => this.itemRow(r));
    const edges = (this.db.prepare(`SELECT * FROM amem_edge WHERE valid_to IS NULL AND rel != 'about' AND ${v.sql} ORDER BY created_at DESC LIMIT ?`).all(...v.args, limit) as Row[]).map((r) => this.edgeRow(r));
    const log = this.db.prepare("SELECT * FROM amem_log ORDER BY at DESC LIMIT 50").all() as Row[];
    return { entities, items, edges, log };
  }

  evidenceOf(recordId: string): Row[] {
    return this.db.prepare("SELECT conversation_id, node_id, quote, at FROM amem_evidence WHERE record_id = ? ORDER BY at").all(recordId) as Row[];
  }
}

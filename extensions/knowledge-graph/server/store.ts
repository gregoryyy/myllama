// The knowledge graph's store (ROAD.md M15): entities, relations, and the mentions that tie each to the
// place in a library file it was found. The extension's own tables (M34), created on first start.
import { DatabaseSync } from "node:sqlite";

export interface Entity {
  id: string;
  label: string;
  type: string;
  description: string | null;
  aliases: string[];
  mentions: number;
  /** from an imported ontology or vocabulary (M16): kept when no file mentions it */
  imported?: boolean;
}

export interface Relation {
  id: string;
  source: string;
  predicate: string;
  target: string;
  confidence: number;
  mentions: number;
}

export interface Mention {
  id: number;
  kind: "entity" | "relation";
  targetId: string;
  fileId: number;
  start: number;
  end: number;
  page: number | null;
  quote: string;
}

export interface MergeSuggestion {
  id: number;
  a: Entity;
  b: Entity;
  reason: string;
}

export interface FileState {
  fileId: number;
  sha: string;
  pieces: number;
  done: number;
  updatedAt: string;
}

export interface SchemaTerm {
  kind: "class" | "predicate";
  name: string;
  label: string | null;
  description: string | null;
  /** the broader class or predicate, by name (rdfs:subClassOf / subPropertyOf; M16) */
  parent?: string | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kg_entities (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  key TEXT NOT NULL,
  type TEXT NOT NULL,
  description TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS kg_entities_key ON kg_entities (key);
CREATE TABLE IF NOT EXISTS kg_aliases (
  entity_id TEXT NOT NULL REFERENCES kg_entities(id) ON DELETE CASCADE,
  alias TEXT NOT NULL,
  key TEXT NOT NULL,
  PRIMARY KEY (entity_id, key)
);
CREATE INDEX IF NOT EXISTS kg_aliases_key ON kg_aliases (key);
CREATE TABLE IF NOT EXISTS kg_relations (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL REFERENCES kg_entities(id) ON DELETE CASCADE,
  predicate TEXT NOT NULL,
  target TEXT NOT NULL REFERENCES kg_entities(id) ON DELETE CASCADE,
  confidence REAL NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  UNIQUE (source, predicate, target)
);
CREATE INDEX IF NOT EXISTS kg_relations_target ON kg_relations (target);
CREATE TABLE IF NOT EXISTS kg_mentions (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  file_id INTEGER NOT NULL,
  start INTEGER NOT NULL,
  end INTEGER NOT NULL,
  page INTEGER,
  quote TEXT NOT NULL,
  UNIQUE (kind, target_id, file_id, start)
);
CREATE INDEX IF NOT EXISTS kg_mentions_target ON kg_mentions (target_id);
CREATE INDEX IF NOT EXISTS kg_mentions_file ON kg_mentions (file_id);
CREATE TABLE IF NOT EXISTS kg_files (
  file_id INTEGER PRIMARY KEY,
  sha TEXT NOT NULL,
  pieces INTEGER NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS kg_schemas (
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  label TEXT,
  description TEXT,
  parent TEXT,
  PRIMARY KEY (kind, name)
);
CREATE TABLE IF NOT EXISTS kg_merges (
  id INTEGER PRIMARY KEY,
  a TEXT NOT NULL REFERENCES kg_entities(id) ON DELETE CASCADE,
  b TEXT NOT NULL REFERENCES kg_entities(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  UNIQUE (a, b)
);
CREATE VIRTUAL TABLE IF NOT EXISTS kg_fts USING fts5(label, aliases, description, id UNINDEXED, tokenize = 'porter unicode61');
`;

/** The key two names of one thing share: case, accents, punctuation, a leading article and a plural s don't count. */
export function nameKey(s: string): string {
  let k = s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[’'`´]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/^(the|a|an|der|die|das) /, "");
  // a plural s on the last word (not "ss", "us", "is": class, corpus, analysis)
  if (k.length > 4 && /[^sui]s$/.test(k)) k = k.slice(0, -1);
  return k;
}

/** A predicate in snake_case ("is a" → "is_a"). */
export function normPredicate(s: string): string {
  return (
    s
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40) || "related_to"
  );
}

/** An entity type: one lower-case word or two ("concept", "software_tool"). */
export function normType(s: string | undefined): string {
  const t = (s ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 30);
  return t || "concept";
}

/** Types that a more specific one replaces. */
const GENERIC = new Set(["concept", "note"]);

const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;

/** Initials of a multi-word name ("Reciprocal Rank Fusion" → "rrf"). */
function initials(key: string): string {
  const words = key.split(" ").filter((w) => !["of", "and", "for", "the", "in", "on", "to"].includes(w));
  return words.length > 1 ? words.map((w) => w[0]).join("") : "";
}

/** Similarity of two keys from 0 to 1 (Dice over letter pairs). */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  const pairs = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) ?? 0) + 1);
    return m;
  };
  const pa = pairs(a);
  const pb = pairs(b);
  let both = 0;
  for (const [p, n] of pa) both += Math.min(n, pb.get(p) ?? 0);
  const total = a.length - 1 + (b.length - 1);
  return total > 0 ? (2 * both) / total : 0;
}

/** The tables a graph is made of, in the order a copy fills them. */
const TABLES = ["kg_entities", "kg_aliases", "kg_relations", "kg_mentions", "kg_files", "kg_schemas", "kg_merges"];

export class GraphStore {
  /** `readOnly`: a snapshot (M16), opened as it was frozen; nothing is created or changed. */
  constructor(
    readonly db: DatabaseSync,
    readonly o: { readOnly?: boolean } = {},
  ) {
    if (o.readOnly) return;
    db.exec(SCHEMA);
    // M16: what an ontology brought in stays when no file mentions it
    for (const t of ["kg_entities", "kg_relations"]) {
      const cols = db.prepare(`PRAGMA table_info(${t})`).all() as Array<{ name: string }>;
      if (!cols.some((c) => c.name === "imported")) db.exec(`ALTER TABLE ${t} ADD COLUMN imported INTEGER NOT NULL DEFAULT 0`);
    }
    // M16: class hierarchies (a type's broader type)
    if (!(db.prepare("PRAGMA table_info(kg_schemas)").all() as Array<{ name: string }>).some((c) => c.name === "parent"))
      db.exec("ALTER TABLE kg_schemas ADD COLUMN parent TEXT");
  }

  /** The schema's broader classes, by class name (cached until the schema changes). */
  private parentsCache: Map<string, string> | null = null;
  private classParents(): Map<string, string> {
    this.parentsCache ??= new Map(this.schema().flatMap((t) => (t.kind === "class" && t.parent ? [[t.name, t.parent] as [string, string]] : [])));
    return this.parentsCache;
  }

  /** A type's broader types, nearest first (from the schema; empty without a hierarchy). */
  ancestors(type: string): string[] {
    const parents = this.classParents();
    const out: string[] = [];
    for (let p = parents.get(type); p && !out.includes(p) && p !== type && out.length < 50; p = parents.get(p)) out.push(p);
    return out;
  }

  /** A type and all the narrower types under it. */
  subtypes(type: string): string[] {
    const t = normType(type);
    return [t, ...[...this.classParents().keys()].filter((c) => c !== t && this.ancestors(c).includes(t))];
  }

  /** Whether `a` is a narrower type than `b` (researcher under person). */
  narrower(a: string, b: string): boolean {
    return a !== b && this.ancestors(a).includes(b);
  }

  /** A frozen copy of this graph in a new database file (a snapshot, M16). */
  copyTo(path: string): void {
    const target = new DatabaseSync(path);
    new GraphStore(target);
    target.close();
    this.db.prepare("ATTACH DATABASE ? AS snap").run(path);
    try {
      this.db.exec("BEGIN");
      for (const t of TABLES) {
        const cols = (this.db.prepare(`PRAGMA main.table_info(${t})`).all() as Array<{ name: string }>).map((c) => c.name).join(", ");
        this.db.exec(`INSERT INTO snap.${t} (${cols}) SELECT ${cols} FROM main.${t}`);
      }
      this.db.exec("INSERT INTO snap.kg_fts (label, aliases, description, id) SELECT label, aliases, description, id FROM main.kg_fts");
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    } finally {
      this.db.exec("DETACH DATABASE snap");
    }
  }

  /** Run in one transaction; nests (a savepoint inside another). */
  tx<T>(fn: () => T): T {
    const sp = `sp_${Math.random().toString(36).slice(2, 10)}`;
    this.db.exec(`SAVEPOINT ${sp}`);
    try {
      const r = fn();
      this.db.exec(`RELEASE ${sp}`);
      return r;
    } catch (e) {
      this.db.exec(`ROLLBACK TO ${sp}`);
      this.db.exec(`RELEASE ${sp}`);
      throw e;
    }
  }

  // ---------- imported (an ontology or vocabulary, M16)

  /** Mark an entity or relation as imported: it stays when no file mentions it. */
  markImported(id: string): void {
    this.db.prepare("UPDATE kg_entities SET imported = 1 WHERE id = ?").run(id);
    this.db.prepare("UPDATE kg_relations SET imported = 1 WHERE id = ?").run(id);
  }

  /** Forget what the last ontology brought in (entities the files mention stay, without the mark). */
  clearImported(): void {
    this.db.exec("UPDATE kg_relations SET imported = 0; UPDATE kg_entities SET imported = 0;");
    this.prune();
  }

  /** How many entities and relations an ontology brought in. */
  importedCounts(): { entities: number; relations: number } {
    const n = (t: string) => (this.db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE imported = 1`).get() as { n: number }).n;
    return { entities: n("kg_entities"), relations: n("kg_relations") };
  }

  // ---------- entities

  /** The entity a name (or one of its aliases) stands for. */
  findByName(name: string): Entity | null {
    const key = nameKey(name);
    if (!key) return null;
    const row = this.db.prepare("SELECT id FROM kg_entities WHERE key = ? UNION SELECT entity_id FROM kg_aliases WHERE key = ? LIMIT 1").get(key, key) as
      | { id: string }
      | undefined;
    return row ? this.entity(row.id) : null;
  }

  entity(id: string): Entity | null {
    const r = this.db.prepare("SELECT id, label, type, description, imported FROM kg_entities WHERE id = ?").get(id) as
      | { id: string; label: string; type: string; description: string | null; imported: number }
      | undefined;
    if (!r) return null;
    const { imported, ...e } = r;
    return { ...e, aliases: this.aliases(id), mentions: this.mentionCount(id), ...(imported ? { imported: true } : {}) };
  }

  private aliases(id: string): string[] {
    return (this.db.prepare("SELECT alias FROM kg_aliases WHERE entity_id = ? ORDER BY alias").all(id) as Array<{ alias: string }>).map((a) => a.alias);
  }

  private mentionCount(id: string): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM kg_mentions WHERE target_id = ?").get(id) as { n: number }).n;
  }

  /**
   * The entity for a name found in a text: an existing one when the name or an alias has the same key,
   * else a new one. Aliases are added; the first description is kept; a generic type gives way to a
   * specific one, and a type to a narrower one.
   */
  resolve(name: string, o: { type?: string; description?: string | null; aliases?: string[] } = {}): Entity {
    const label = name.trim().replace(/\s+/g, " ").slice(0, 200);
    const type = normType(o.type);
    const found = this.findByName(label) ?? (o.aliases ?? []).map((a) => this.findByName(a)).find((e) => !!e) ?? null;
    let id: string;
    if (found) {
      id = found.id;
      if (!found.description && o.description) this.db.prepare("UPDATE kg_entities SET description = ? WHERE id = ?").run(o.description.slice(0, 1000), id);
      // a generic type ("concept"; "note", a vault note known only from a link) gives way to a specific one,
      // and a type to a narrower one under it in the schema (person → researcher)
      if ((GENERIC.has(found.type) && !GENERIC.has(type)) || this.narrower(type, found.type))
        this.db.prepare("UPDATE kg_entities SET type = ? WHERE id = ?").run(type, id);
    } else {
      id = newId("e");
      this.db
        .prepare("INSERT INTO kg_entities (id, label, key, type, description, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(id, label, nameKey(label), type, o.description?.slice(0, 1000) ?? null, new Date().toISOString());
    }
    for (const a of [label, ...(o.aliases ?? [])]) this.addAlias(id, a);
    this.index(id);
    return this.entity(id)!;
  }

  private addAlias(id: string, alias: string): void {
    const a = alias.trim().replace(/\s+/g, " ").slice(0, 200);
    const key = nameKey(a);
    if (!key) return;
    const own = this.db.prepare("SELECT key FROM kg_entities WHERE id = ?").get(id) as { key: string } | undefined;
    if (own?.key === key) return;
    // an alias another entity is already called by stays with that one (a merge suggestion instead)
    const other = this.db.prepare("SELECT id FROM kg_entities WHERE key = ? AND id <> ?").get(key, id) as { id: string } | undefined;
    if (other) return;
    this.db.prepare("INSERT OR IGNORE INTO kg_aliases (entity_id, alias, key) VALUES (?, ?, ?)").run(id, a, key);
  }

  private index(id: string): void {
    const e = this.db.prepare("SELECT label, description FROM kg_entities WHERE id = ?").get(id) as { label: string; description: string | null } | undefined;
    this.db.prepare("DELETE FROM kg_fts WHERE id = ?").run(id);
    if (e)
      this.db
        .prepare("INSERT INTO kg_fts (label, aliases, description, id) VALUES (?, ?, ?, ?)")
        .run(e.label, this.aliases(id).join(" · "), e.description ?? "", id);
  }

  /** Entities by name, alias or description (full text; a name counts most), the exact name first. */
  search(query: string, o: { type?: string; limit?: number } = {}): Entity[] {
    const limit = o.limit ?? 20;
    const within = o.type ? this.subtypes(o.type) : null;
    const words = query.match(/[\p{L}\p{N}]+/gu) ?? [];
    let ids: string[] = [];
    if (words.length) {
      const fts = words.map((w) => `"${w}"*`).join(" ");
      ids = (this.db.prepare("SELECT id FROM kg_fts WHERE kg_fts MATCH ? ORDER BY bm25(kg_fts, 10, 5, 1) LIMIT 200").all(fts) as Array<{ id: string }>).map(
        (r) => r.id,
      );
      // all words must match first; any word as a fallback
      if (!ids.length && words.length > 1)
        ids = (
          this.db
            .prepare("SELECT id FROM kg_fts WHERE kg_fts MATCH ? ORDER BY bm25(kg_fts, 10, 5, 1) LIMIT 200")
            .all(words.map((w) => `"${w}"*`).join(" OR ")) as Array<{
            id: string;
          }>
        ).map((r) => r.id);
    } else {
      ids = (
        this.db.prepare("SELECT id FROM kg_entities").all() as Array<{
          id: string;
        }>
      ).map((r) => r.id);
    }
    const exact = this.findByName(query)?.id;
    const out = ids
      .map((id) => this.entity(id))
      .filter((e): e is Entity => !!e && (!within || within.includes(e.type)))
      // the exact name first, then by text rank (FTS order), else by mentions
      .sort((a, b) => Number(b.id === exact) - Number(a.id === exact) || (words.length ? ids.indexOf(a.id) - ids.indexOf(b.id) : b.mentions - a.mentions));
    return out.slice(0, limit);
  }

  /** Every entity, the most mentioned first (for outputs and the page). */
  entities(o: { type?: string; limit?: number } = {}): Entity[] {
    const within = o.type ? this.subtypes(o.type) : [];
    const rows = this.db
      .prepare(
        `SELECT e.id, e.label, e.type, e.description, e.imported, (SELECT COUNT(*) FROM kg_mentions m WHERE m.target_id = e.id) AS mentions
         FROM kg_entities e ${within.length ? `WHERE e.type IN (${within.map(() => "?").join(", ")})` : ""} ORDER BY mentions DESC, e.label LIMIT ${o.limit ?? 100000}`,
      )
      .all(...within) as unknown as Array<Omit<Entity, "aliases" | "imported"> & { imported: number }>;
    const aliases = new Map<string, string[]>();
    for (const a of this.db.prepare("SELECT entity_id, alias FROM kg_aliases ORDER BY alias").all() as Array<{ entity_id: string; alias: string }>)
      aliases.set(a.entity_id, [...(aliases.get(a.entity_id) ?? []), a.alias]);
    return rows.map(({ imported, ...r }) => ({ ...r, aliases: aliases.get(r.id) ?? [], ...(imported ? { imported: true } : {}) }));
  }

  /**
   * The types for a filter: each with its own count (`n`), its count with the narrower types under it
   * (`all`) and its depth in the schema's hierarchy, the narrower ones right after their broader one.
   * Schema types without entities show only when something is under them.
   */
  typeTree(): Array<{ type: string; n: number; all: number; depth: number }> {
    const own = new Map(this.types().map((t) => [t.type, t.n]));
    const parents = this.classParents();
    const all = new Map<string, number>();
    for (const [t, n] of own) for (const x of [t, ...this.ancestors(t)]) all.set(x, (all.get(x) ?? 0) + n);
    const kids = new Map<string, string[]>();
    const roots: string[] = [];
    for (const t of all.keys()) {
      const p = parents.get(t);
      if (p && all.has(p) && p !== t && !this.ancestors(p).includes(t)) kids.set(p, [...(kids.get(p) ?? []), t]);
      else roots.push(t);
    }
    const out: Array<{ type: string; n: number; all: number; depth: number }> = [];
    const byAll = (a: string, b: string) => all.get(b)! - all.get(a)! || a.localeCompare(b);
    const walk = (t: string, depth: number) => {
      if (out.some((o) => o.type === t) || depth > 12) return;
      out.push({ type: t, n: own.get(t) ?? 0, all: all.get(t)!, depth });
      for (const k of (kids.get(t) ?? []).sort(byAll)) walk(k, depth + 1);
    };
    for (const r of roots.sort(byAll)) walk(r, 0);
    return out;
  }

  types(): Array<{ type: string; n: number }> {
    return this.db.prepare("SELECT type, COUNT(*) AS n FROM kg_entities GROUP BY type ORDER BY n DESC").all() as Array<{ type: string; n: number }>;
  }

  // ---------- relations

  /** A relation, once per (source, predicate, target); the higher confidence wins. */
  relate(source: string, predicate: string, target: string, confidence = 1): Relation | null {
    if (source === target) return null;
    const p = normPredicate(predicate);
    const now = new Date().toISOString();
    this.db
      .prepare(
        "INSERT INTO kg_relations (id, source, predicate, target, confidence, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(source, predicate, target) DO UPDATE SET confidence = MAX(confidence, excluded.confidence)",
      )
      .run(newId("r"), source, p, target, confidence, now);
    const r = this.db.prepare("SELECT id FROM kg_relations WHERE source = ? AND predicate = ? AND target = ?").get(source, p, target) as { id: string };
    return this.relation(r.id);
  }

  relation(id: string): Relation | null {
    const r = this.db.prepare("SELECT id, source, predicate, target, confidence FROM kg_relations WHERE id = ?").get(id) as
      | Omit<Relation, "mentions">
      | undefined;
    return r ? { ...r, mentions: this.mentionCount(id) } : null;
  }

  relations(): Relation[] {
    return this.db
      .prepare(
        "SELECT r.id, r.source, r.predicate, r.target, r.confidence, (SELECT COUNT(*) FROM kg_mentions m WHERE m.target_id = r.id) AS mentions FROM kg_relations r",
      )
      .all() as unknown as Relation[];
  }

  /** The relations from and to an entity. */
  neighbors(id: string, limit = 50): Array<Relation & { direction: "out" | "in"; other: Entity }> {
    const rows = this.db
      .prepare(
        `SELECT id, source, predicate, target, confidence, 'out' AS direction, target AS other FROM kg_relations WHERE source = ?
         UNION ALL SELECT id, source, predicate, target, confidence, 'in' AS direction, source AS other FROM kg_relations WHERE target = ?`,
      )
      .all(id, id) as Array<Omit<Relation, "mentions"> & { direction: "out" | "in"; other: string }>;
    return rows
      .map((r) => ({
        ...r,
        mentions: this.mentionCount(r.id),
        other: this.entity(r.other)!,
      }))
      .filter((r) => !!r.other)
      .sort((a, b) => b.confidence - a.confidence || b.mentions - a.mentions || b.other.mentions - a.other.mentions)
      .slice(0, limit);
  }

  // ---------- mentions

  mention(m: Omit<Mention, "id">): void {
    this.db
      .prepare("INSERT OR IGNORE INTO kg_mentions (kind, target_id, file_id, start, end, page, quote) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(m.kind, m.targetId, m.fileId, m.start, m.end, m.page, m.quote.slice(0, 600));
  }

  /** The library files an entity is mentioned in. */
  fileIdsOf(id: string): number[] {
    return (this.db.prepare("SELECT DISTINCT file_id FROM kg_mentions WHERE target_id = ?").all(id) as Array<{ file_id: number }>).map((r) => r.file_id);
  }

  mentionsOf(targetId: string, limit = 20): Mention[] {
    return (
      this.db
        .prepare("SELECT id, kind, target_id, file_id, start, end, page, quote FROM kg_mentions WHERE target_id = ? ORDER BY file_id, start LIMIT ?")
        .all(targetId, limit) as Array<{
        id: number;
        kind: "entity" | "relation";
        target_id: string;
        file_id: number;
        start: number;
        end: number;
        page: number | null;
        quote: string;
      }>
    ).map((r) => ({
      id: r.id,
      kind: r.kind,
      targetId: r.target_id,
      fileId: r.file_id,
      start: r.start,
      end: r.end,
      page: r.page,
      quote: r.quote,
    }));
  }

  // ---------- files

  fileState(fileId: number): FileState | null {
    const r = this.db.prepare("SELECT file_id, sha, pieces, done, updated_at FROM kg_files WHERE file_id = ?").get(fileId) as
      | {
          file_id: number;
          sha: string;
          pieces: number;
          done: number;
          updated_at: string;
        }
      | undefined;
    return r
      ? {
          fileId: r.file_id,
          sha: r.sha,
          pieces: r.pieces,
          done: r.done,
          updatedAt: r.updated_at,
        }
      : null;
  }

  files(): FileState[] {
    return (this.db.prepare("SELECT file_id FROM kg_files ORDER BY file_id").all() as Array<{ file_id: number }>).map((r) => this.fileState(r.file_id)!);
  }

  /** Start (or restart) a file: a changed file loses what was taken from it before. */
  beginFile(fileId: number, sha: string, pieces: number): FileState {
    const had = this.fileState(fileId);
    if (had && had.sha === sha && had.pieces === pieces) return had;
    if (had) this.forgetFile(fileId);
    this.db.prepare("INSERT INTO kg_files (file_id, sha, pieces, done, updated_at) VALUES (?, ?, ?, 0, ?)").run(fileId, sha, pieces, new Date().toISOString());
    return this.fileState(fileId)!;
  }

  pieceDone(fileId: number, done: number): void {
    this.db.prepare("UPDATE kg_files SET done = ?, updated_at = ? WHERE file_id = ?").run(done, new Date().toISOString(), fileId);
  }

  /** Take a file out of the graph: its mentions go, and what only it mentioned. */
  forgetFile(fileId: number): void {
    this.db.prepare("DELETE FROM kg_mentions WHERE file_id = ?").run(fileId);
    this.db.prepare("DELETE FROM kg_files WHERE file_id = ?").run(fileId);
    this.prune();
  }

  /** Relations and entities that nothing mentions any more. */
  prune(): void {
    this.db.prepare("DELETE FROM kg_relations WHERE imported = 0 AND id NOT IN (SELECT target_id FROM kg_mentions)").run();
    const gone = this.db
      .prepare(
        "SELECT id FROM kg_entities WHERE imported = 0 AND id NOT IN (SELECT target_id FROM kg_mentions) AND id NOT IN (SELECT source FROM kg_relations) AND id NOT IN (SELECT target FROM kg_relations)",
      )
      .all() as Array<{ id: string }>;
    for (const g of gone) {
      this.db.prepare("DELETE FROM kg_fts WHERE id = ?").run(g.id);
      this.db.prepare("DELETE FROM kg_entities WHERE id = ?").run(g.id);
    }
  }

  /** Empty the graph. */
  clear(): void {
    this.db.exec(
      "DELETE FROM kg_mentions; DELETE FROM kg_merges; DELETE FROM kg_relations; DELETE FROM kg_aliases; DELETE FROM kg_entities; DELETE FROM kg_files; DELETE FROM kg_fts;",
    );
  }

  stats(): {
    entities: number;
    relations: number;
    mentions: number;
    files: number;
    pendingMerges: number;
  } {
    const n = (sql: string) => (this.db.prepare(sql).get() as { n: number }).n;
    return {
      entities: n("SELECT COUNT(*) AS n FROM kg_entities"),
      relations: n("SELECT COUNT(*) AS n FROM kg_relations"),
      mentions: n("SELECT COUNT(*) AS n FROM kg_mentions"),
      files: n("SELECT COUNT(*) AS n FROM kg_files"),
      pendingMerges: n("SELECT COUNT(*) AS n FROM kg_merges WHERE status = 'pending'"),
    };
  }

  /** The entities found in at least `minSources` sources, most mentioned first (the wiki's pages, M44). */
  important(limit = 25, minSources = 2): Entity[] {
    const ids = this.db
      .prepare(
        `SELECT target_id AS id FROM kg_mentions WHERE kind = 'entity' GROUP BY target_id
         HAVING COUNT(DISTINCT file_id) >= ? ORDER BY COUNT(*) DESC, target_id LIMIT ?`,
      )
      .all(minSources, limit) as Array<{ id: string }>;
    return ids.flatMap((r) => this.entity(r.id) ?? []);
  }

  // ---------- merging

  /**
   * Pairs that may be one thing under two names (an abbreviation and its long form, near-identical
   * names of the same type). They wait for the user; nothing is merged without asking.
   */
  suggestMerges(): number {
    const all = this.db.prepare("SELECT id, key, type FROM kg_entities").all() as Array<{ id: string; key: string; type: string }>;
    const decided = new Set(
      (
        this.db.prepare("SELECT a, b FROM kg_merges").all() as Array<{
          a: string;
          b: string;
        }>
      ).map((r) => [r.a, r.b].sort().join("|")),
    );
    let added = 0;
    const byInitials = new Map<string, typeof all>();
    for (const e of all) {
      const i = initials(e.key);
      if (i.length >= 2) byInitials.set(i, [...(byInitials.get(i) ?? []), e]);
    }
    const add = (a: string, b: string, reason: string) => {
      const [x, y] = a < b ? [a, b] : [b, a];
      if (decided.has(`${x}|${y}`)) return;
      decided.add(`${x}|${y}`);
      this.db.prepare("INSERT OR IGNORE INTO kg_merges (a, b, reason) VALUES (?, ?, ?)").run(x, y, reason);
      added++;
    };
    for (const e of all) {
      const long = byInitials.get(e.key.replace(/ /g, ""));
      for (const l of long ?? []) if (l.id !== e.id) add(e.id, l.id, `abbreviation of "${l.key}"`);
    }
    for (let i = 0; i < all.length; i++)
      for (let j = i + 1; j < all.length; j++) {
        const a = all[i]!;
        const b = all[j]!;
        if (a.type !== b.type || Math.min(a.key.length, b.key.length) < 5) continue;
        const s = similarity(a.key, b.key);
        if (s >= 0.85) add(a.id, b.id, `similar names (${Math.round(s * 100)}%)`);
      }
    return added;
  }

  merges(): MergeSuggestion[] {
    const rows = this.db.prepare("SELECT id, a, b, reason FROM kg_merges WHERE status = 'pending' ORDER BY id").all() as Array<{
      id: number;
      a: string;
      b: string;
      reason: string;
    }>;
    return rows.flatMap((r) => {
      const a = this.entity(r.a);
      const b = this.entity(r.b);
      return a && b ? [{ id: r.id, a, b, reason: r.reason }] : [];
    });
  }

  /** Decide a suggestion: "merge" folds one entity into the other, "keep" keeps both. */
  decideMerge(id: number, decision: "merge" | "keep"): Entity | null {
    const r = this.db.prepare("SELECT a, b FROM kg_merges WHERE id = ? AND status = 'pending'").get(id) as { a: string; b: string } | undefined;
    if (!r) return null;
    this.db.prepare("UPDATE kg_merges SET status = ? WHERE id = ?").run(decision === "merge" ? "merged" : "kept", id);
    if (decision === "keep") return null;
    const a = this.entity(r.a)!;
    const b = this.entity(r.b)!;
    // the more mentioned one stays; on a tie the one with a description, then the longer name ("Large Language Model" over "LLM")
    const score = (e: Entity) => [e.mentions, e.description ? 1 : 0, e.label.length];
    const [sa, sb] = [score(a), score(b)];
    const aFirst = sa[0]! !== sb[0]! ? sa[0]! > sb[0]! : sa[1]! !== sb[1]! ? sa[1]! > sb[1]! : sa[2]! >= sb[2]!;
    const [keep, fold] = aFirst ? [a, b] : [b, a];
    return this.merge(keep.id, fold.id);
  }

  /** Fold one entity into another: names, mentions and relations move. */
  merge(keepId: string, foldId: string): Entity {
    const fold = this.entity(foldId);
    if (!fold) return this.entity(keepId)!;
    return this.tx(() => {
      // the folded entity's own key would block its name as an alias of the kept one
      this.db.prepare("UPDATE kg_entities SET key = ? WHERE id = ?").run(`merged:${foldId}`, foldId);
      for (const a of [fold.label, ...fold.aliases]) this.addAlias(keepId, a);
      this.db.prepare("UPDATE OR IGNORE kg_mentions SET target_id = ? WHERE target_id = ?").run(keepId, foldId);
      for (const r of this.db
        .prepare("SELECT id, source, predicate, target, confidence FROM kg_relations WHERE source = ? OR target = ?")
        .all(foldId, foldId) as Array<Omit<Relation, "mentions">>) {
        const s = r.source === foldId ? keepId : r.source;
        const t = r.target === foldId ? keepId : r.target;
        const moved = this.relate(s, r.predicate, t, r.confidence);
        if (moved) this.db.prepare("UPDATE OR IGNORE kg_mentions SET target_id = ? WHERE target_id = ?").run(moved.id, r.id);
        this.db.prepare("DELETE FROM kg_mentions WHERE target_id = ?").run(r.id);
        this.db.prepare("DELETE FROM kg_relations WHERE id = ?").run(r.id);
      }
      const keep = this.entity(keepId)!;
      if (fold.imported) this.markImported(keepId);
      if (this.narrower(fold.type, keep.type)) this.db.prepare("UPDATE kg_entities SET type = ? WHERE id = ?").run(fold.type, keepId);
      if (!keep.description && fold.description) this.db.prepare("UPDATE kg_entities SET description = ? WHERE id = ?").run(fold.description, keepId);
      this.db.prepare("DELETE FROM kg_mentions WHERE target_id = ?").run(foldId);
      this.db.prepare("DELETE FROM kg_fts WHERE id = ?").run(foldId);
      this.db.prepare("DELETE FROM kg_entities WHERE id = ?").run(foldId);
      this.index(keepId);
      return this.entity(keepId)!;
    });
  }

  // ---------- schema (classes and predicates that steer extraction)

  schema(): SchemaTerm[] {
    // a snapshot from before class hierarchies has no parent column
    const parent = (this.db.prepare("PRAGMA table_info(kg_schemas)").all() as Array<{ name: string }>).some((c) => c.name === "parent");
    return this.db
      .prepare(`SELECT kind, name, label, description${parent ? ", parent" : ""} FROM kg_schemas ORDER BY kind, name`)
      .all() as unknown as SchemaTerm[];
  }

  setSchema(terms: SchemaTerm[]): void {
    const norm = (t: SchemaTerm, n: string) => (t.kind === "class" ? normType(n) : normPredicate(n));
    const names = new Set(terms.map((t) => `${t.kind}:${norm(t, t.name)}`));
    this.tx(() => {
      this.db.exec("DELETE FROM kg_schemas");
      for (const t of terms) {
        const name = norm(t, t.name);
        // a broader term must be in the schema too (same kind), and not the term itself
        const parent = t.parent ? norm(t, t.parent) : null;
        this.db
          .prepare("INSERT OR REPLACE INTO kg_schemas (kind, name, label, description, parent) VALUES (?, ?, ?, ?, ?)")
          .run(t.kind, name, t.label ?? null, t.description ?? null, parent && parent !== name && names.has(`${t.kind}:${parent}`) ? parent : null);
      }
    });
    this.parentsCache = null;
  }
}

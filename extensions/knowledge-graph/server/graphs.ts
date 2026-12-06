// Named graphs, snapshots and ontology versions (ROAD.md M16, GAPS.md G9). The library's graph from M15
// stays in the extension's tables in myllama's database; every other graph is its own database file
// in <data>/knowledge-graphs/<id>.db with the same tables, and a snapshot is a read-only copy of one
// (<id>@<snapshot>.db). The registry (graphs, snapshots, imported ontologies with their versions) is
// in myllama's database.
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Ontology } from "./ontology.ts";
import { GraphStore } from "./store.ts";
import { migrate } from "@myllama/extension-api/migrate";

export const LIBRARY = "library";

export interface OntologyRef {
  id: string;
  version: number;
  name: string;
}

export interface SnapshotInfo {
  id: string;
  graphId: string;
  label: string;
  createdAt: string;
  ontology: OntologyRef | null;
  model: string | null;
  stats: { entities: number; relations: number; mentions: number; files: number };
}

export interface GraphInfo {
  id: string;
  name: string;
  isDefault: boolean;
  /** the ontology version in use (null: none, or the schema was edited by hand) */
  ontology: OntologyRef | null;
  /** the model of the last extraction run */
  model: string | null;
  createdAt: string;
  snapshots: SnapshotInfo[];
}

export interface OntologyVersion {
  id: string;
  version: number;
  name: string;
  format: string;
  file: string;
  importedAt: string;
  counts: { classes: number; predicates: number; terms: number; links: number };
}

const REGISTRY = `
CREATE TABLE IF NOT EXISTS kg_graphs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  ontology_id TEXT,
  ontology_version INTEGER,
  model TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS kg_snapshots (
  id TEXT NOT NULL,
  graph_id TEXT NOT NULL,
  label TEXT NOT NULL,
  ontology_id TEXT,
  ontology_version INTEGER,
  model TEXT,
  stats TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (graph_id, id)
);
CREATE TABLE IF NOT EXISTS kg_ontologies (
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  name TEXT NOT NULL,
  format TEXT NOT NULL,
  file TEXT NOT NULL,
  counts TEXT NOT NULL,
  data TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  PRIMARY KEY (id, version)
);
`;

/** "Deal room 2026" → "deal-room-2026" */
export function slug(name: string): string {
  return (
    name
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "graph"
  );
}

export class Graphs {
  private open = new Map<string, GraphStore>();
  readonly dir: string;

  constructor(
    private readonly db: DatabaseSync,
    dataDir: string,
    /** the library's graph, in myllama's own database */
    private readonly library: GraphStore,
  ) {
    this.dir = join(dataDir, "knowledge-graphs");
    migrate(db, "knowledge-graph.graphs", [REGISTRY]);
    if (!this.db.prepare("SELECT 1 FROM kg_graphs WHERE id = ?").get(LIBRARY))
      this.db.prepare("INSERT INTO kg_graphs (id, name, is_default, created_at) VALUES (?, 'Library', 1, ?)").run(LIBRARY, new Date().toISOString());
  }

  // ---------- graphs

  list(): GraphInfo[] {
    const rows = this.db.prepare("SELECT * FROM kg_graphs ORDER BY id = ? DESC, name").all(LIBRARY) as Array<Record<string, string | number | null>>;
    return rows.map((r) => this.info(r));
  }

  get(id: string): GraphInfo | null {
    const r = this.db.prepare("SELECT * FROM kg_graphs WHERE id = ?").get(id) as Record<string, string | number | null> | undefined;
    return r ? this.info(r) : null;
  }

  private info(r: Record<string, string | number | null>): GraphInfo {
    const id = String(r.id);
    return {
      id,
      name: String(r.name),
      isDefault: !!r.is_default,
      ontology: this.ontologyRef(r.ontology_id as string | null, r.ontology_version as number | null),
      model: (r.model as string | null) ?? null,
      createdAt: String(r.created_at),
      snapshots: this.snapshots(id),
    };
  }

  /** The graph chats use (with the Library on). */
  defaultId(): string {
    const r = this.db.prepare("SELECT id FROM kg_graphs WHERE is_default = 1").get() as { id: string } | undefined;
    return r?.id ?? LIBRARY;
  }

  create(name: string): GraphInfo {
    const clean = name.trim().slice(0, 80);
    if (!clean) throw new Error("a graph needs a name");
    let id = slug(clean);
    for (let i = 2; this.get(id) || id === LIBRARY; i++) id = `${slug(clean)}-${i}`;
    this.db.prepare("INSERT INTO kg_graphs (id, name, created_at) VALUES (?, ?, ?)").run(id, clean, new Date().toISOString());
    this.store(id);
    return this.get(id)!;
  }

  rename(id: string, name: string): void {
    const clean = name.trim().slice(0, 80);
    if (!clean) throw new Error("a graph needs a name");
    this.db.prepare("UPDATE kg_graphs SET name = ? WHERE id = ?").run(clean, id);
  }

  setDefault(id: string): void {
    if (!this.get(id)) throw new Error("no such graph");
    this.db.exec("UPDATE kg_graphs SET is_default = 0");
    this.db.prepare("UPDATE kg_graphs SET is_default = 1 WHERE id = ?").run(id);
  }

  /** Delete a graph with its snapshots; the library's graph can only be emptied. */
  remove(id: string): void {
    if (id === LIBRARY) throw new Error("the library's graph can't be deleted; empty it instead");
    for (const s of this.snapshots(id)) this.removeSnapshot(id, s.id);
    this.close(id);
    rmSync(this.file(id), { force: true });
    if (this.get(id)?.isDefault) this.setDefault(LIBRARY);
    this.db.prepare("DELETE FROM kg_graphs WHERE id = ?").run(id);
  }

  /** Remember the model a run used. */
  usedModel(id: string, model: string): void {
    this.db.prepare("UPDATE kg_graphs SET model = ? WHERE id = ?").run(model, id);
  }

  /** Remember which ontology version a graph uses now (null: none, or edited by hand). */
  usesOntology(id: string, ref: { id: string; version: number } | null): void {
    this.db.prepare("UPDATE kg_graphs SET ontology_id = ?, ontology_version = ? WHERE id = ?").run(ref?.id ?? null, ref?.version ?? null, id);
  }

  private file(id: string, snapshot?: string): string {
    return join(this.dir, snapshot ? `${id}@${snapshot}.db` : `${id}.db`);
  }

  /** A graph's store, or a snapshot's (read-only). */
  store(id: string, snapshot?: string | null): GraphStore {
    if (!snapshot && id === LIBRARY) return this.library;
    const key = snapshot ? `${id}@${snapshot}` : id;
    let s = this.open.get(key);
    if (!s) {
      if (!this.get(id)) throw new Error("no such graph");
      if (snapshot && !this.snapshots(id).some((x) => x.id === snapshot)) throw new Error("no such snapshot");
      mkdirSync(this.dir, { recursive: true });
      const path = this.file(id, snapshot ?? undefined);
      if (snapshot && !existsSync(path)) throw new Error("the snapshot's file is missing");
      s = new GraphStore(new DatabaseSync(path, snapshot ? { readOnly: true } : {}), { readOnly: !!snapshot });
      this.open.set(key, s);
    }
    return s;
  }

  private close(id: string, snapshot?: string): void {
    const key = snapshot ? `${id}@${snapshot}` : id;
    this.open.get(key)?.db.close();
    this.open.delete(key);
  }

  closeAll(): void {
    for (const s of this.open.values()) s.db.close();
    this.open.clear();
  }

  // ---------- snapshots

  snapshots(graphId: string): SnapshotInfo[] {
    const rows = this.db.prepare("SELECT * FROM kg_snapshots WHERE graph_id = ? ORDER BY created_at DESC").all(graphId) as Array<
      Record<string, string | number | null>
    >;
    return rows.map((r) => ({
      id: String(r.id),
      graphId,
      label: String(r.label),
      createdAt: String(r.created_at),
      ontology: this.ontologyRef(r.ontology_id as string | null, r.ontology_version as number | null),
      model: (r.model as string | null) ?? null,
      stats: JSON.parse(String(r.stats)) as SnapshotInfo["stats"],
    }));
  }

  /** Freeze a graph as it is now, with the ontology version and model it was built with. */
  snapshot(graphId: string, label?: string): SnapshotInfo {
    const g = this.get(graphId);
    if (!g) throw new Error("no such graph");
    const now = new Date();
    const id = now
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(/\.\d+Z$/, "Z");
    if (this.snapshots(graphId).some((s) => s.id === id)) throw new Error("a snapshot was just taken; wait a second");
    mkdirSync(this.dir, { recursive: true });
    const source = this.store(graphId);
    source.copyTo(this.file(graphId, id));
    const { pendingMerges: _p, ...stats } = source.stats();
    this.db
      .prepare("INSERT INTO kg_snapshots (id, graph_id, label, ontology_id, ontology_version, model, stats, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(
        id,
        graphId,
        label?.trim().slice(0, 120) || now.toISOString().slice(0, 16).replace("T", " "),
        g.ontology?.id ?? null,
        g.ontology?.version ?? null,
        g.model,
        JSON.stringify(stats),
        now.toISOString(),
      );
    return this.snapshots(graphId).find((s) => s.id === id)!;
  }

  removeSnapshot(graphId: string, id: string): void {
    this.close(graphId, id);
    rmSync(this.file(graphId, id), { force: true });
    this.db.prepare("DELETE FROM kg_snapshots WHERE graph_id = ? AND id = ?").run(graphId, id);
  }

  // ---------- ontologies (each import of a name is a new version)

  ontologies(): OntologyVersion[] {
    const rows = this.db.prepare("SELECT id, version, name, format, file, counts, imported_at FROM kg_ontologies ORDER BY name, version DESC").all() as Array<
      Record<string, string | number>
    >;
    return rows.map((r) => ({
      id: String(r.id),
      version: Number(r.version),
      name: String(r.name),
      format: String(r.format),
      file: String(r.file),
      importedAt: String(r.imported_at),
      counts: JSON.parse(String(r.counts)) as OntologyVersion["counts"],
    }));
  }

  /** Store an imported ontology as the next version of its name. */
  addOntology(name: string, format: string, file: string, o: Ontology): OntologyVersion {
    const id = slug(name);
    const last = this.db.prepare("SELECT MAX(version) AS v FROM kg_ontologies WHERE id = ?").get(id) as { v: number | null };
    const version = (last.v ?? 0) + 1;
    const counts = { classes: o.classes.length, predicates: o.predicates.length, terms: o.terms.length, links: o.links.length };
    this.db
      .prepare("INSERT INTO kg_ontologies (id, version, name, format, file, counts, data, imported_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, version, name.trim().slice(0, 120), format, file.slice(0, 200), JSON.stringify(counts), JSON.stringify(o), new Date().toISOString());
    return this.ontologies().find((x) => x.id === id && x.version === version)!;
  }

  ontology(id: string, version: number): Ontology | null {
    const r = this.db.prepare("SELECT data FROM kg_ontologies WHERE id = ? AND version = ?").get(id, version) as { data: string } | undefined;
    return r ? (JSON.parse(r.data) as Ontology) : null;
  }

  removeOntology(id: string, version: number): void {
    this.db.prepare("DELETE FROM kg_ontologies WHERE id = ? AND version = ?").run(id, version);
  }

  private ontologyRef(id: string | null, version: number | null): OntologyRef | null {
    if (!id || !version) return null;
    const r = this.db.prepare("SELECT name FROM kg_ontologies WHERE id = ? AND version = ?").get(id, version) as { name: string } | undefined;
    return { id, version, name: r?.name ?? id };
  }
}

/** "Library", "Deal room, snapshot 2026-12-01 10:30, ontology FIBO v2": where a document or export came from. */
export function sourceLine(g: GraphInfo, snap: SnapshotInfo | null): string {
  const onto = snap ? snap.ontology : g.ontology;
  return [`knowledge graph “${g.name}”`, snap ? `snapshot ${snap.label}` : null, onto ? `ontology ${onto.name} v${onto.version}` : null]
    .filter(Boolean)
    .join(", ");
}

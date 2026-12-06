// The knowledge-graph extension's endpoints (/api/ext/knowledge-graph).
import type { GraphSelection } from "@myllama/core";
import { json, request } from "@myllama/ui/request";

const BASE = "/api/ext/knowledge-graph";

/** Which graph and snapshot the page shows (M16); null: the graph chats use. */
export interface Sel {
  graph: string | null;
  snapshot: string | null;
}
let current: Sel = { graph: null, snapshot: null };

/** Set what the calls below are about (the page does, from its URL). */
export function select(s: Sel): void {
  current = s;
}

/** The current selection as a query-key part, so each graph and snapshot has its own cached data. */
export const sk = (s: Sel = current) => `${s.graph ?? ""}@${s.snapshot ?? ""}`;

/** `?graph=…&snapshot=…` (plus other parameters) for a selection. */
function qs(extra: Record<string, string> = {}, s: Sel = current): string {
  const p = new URLSearchParams({ ...(s.graph ? { graph: s.graph } : {}), ...(s.snapshot ? { snapshot: s.snapshot } : {}), ...extra });
  const t = p.toString();
  return t ? `?${t}` : "";
}

export interface Entity {
  id: string;
  label: string;
  type: string;
  description: string | null;
  aliases: string[];
  mentions: number;
  /** from an imported ontology (M16) */
  imported?: boolean;
}

export interface RunState {
  status: "idle" | "running" | "done" | "stopped" | "error";
  graph: string | null;
  model: string | null;
  files: number;
  fileIndex: number;
  file: string | null;
  piece: number;
  pieces: number;
  done: number;
  total: number;
  added: { entities: number; relations: number };
  errors: string[];
  startedAt: string | null;
  finishedAt: string | null;
  note: string | null;
}

export interface Overview {
  entities: number;
  relations: number;
  mentions: number;
  files: number;
  pendingMerges: number;
  /** with the narrower types after their broader one: `all` counts them in, `depth` indents */
  types: TypeCount[];
  run: RunState;
  schema: SchemaTerm[];
  imported: { entities: number; relations: number };
  graph: GraphInfo;
  snapshot: SnapshotInfo | null;
  readOnly: boolean;
}

export interface TypeCount {
  type: string;
  n: number;
  all: number;
  depth: number;
}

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
  ontology: OntologyRef | null;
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

export interface Vault {
  root: string;
  name: string;
  notes: number;
}

export interface NoteProposal {
  path: string;
  entityId: string;
  label: string;
  before: string | null;
  after: string;
  blocked?: string;
}

export interface LibFile {
  id: number;
  rel: string;
  root: string;
  title: string | null;
  pages: number | null;
  pieces: number | null;
  done: number | null;
}

export interface MentionRef {
  id: number;
  fileId: number;
  start: number;
  end: number;
  page: number | null;
  quote: string;
  file: string;
  url: string;
}

export interface EntityDetail {
  entity: Entity;
  relations: Array<{
    id: string;
    predicate: string;
    direction: "out" | "in";
    confidence: number;
    other: Entity;
    mentions: MentionRef[];
  }>;
  mentions: MentionRef[];
}

export interface MergeSuggestion {
  id: number;
  a: Entity;
  b: Entity;
  reason: string;
}

export interface SchemaTerm {
  kind: "class" | "predicate";
  name: string;
  label: string | null;
  description: string | null;
  /** the broader class or predicate, by name (M16) */
  parent?: string | null;
}

/** What an update would do, by library file id (server/job.ts). */
export interface Updates {
  changed: number[];
  unfinished: number[];
  removed: number[];
  fresh: number[];
  current: number[];
  vault: number[];
}

/** What an answer's marks show for an entity it names (M43). */
export interface EntityMark {
  id: string;
  label: string;
  type: string;
  description: string | null;
  names: string[];
  places: Array<{ title: string; url: string; snippet?: string }>;
  related: Array<{ predicate: string; direction: "out" | "in"; other: string }>;
}

/** The entities a chat's answers name, by answer, in the chat's graph; and the graph around one, beside the chat. */
export const marksApi = {
  marks: (projectId: string | null, texts: Array<{ id: string; text: string }>) =>
    request<{ graph: string | null; marks: Record<string, EntityMark[]> }>(`${BASE}/marks`, json("POST", { projectId, texts })),
  around: (graph: string, entity: EntityMark, conversationId: string | null) =>
    request<{ id: string }>(
      `${BASE}/documents?graph=${encodeURIComponent(graph)}`,
      json("POST", { kind: "graph", around: entity.id, title: `Around ${entity.label}`, ...(conversationId ? { conversationId } : {}) }),
    ),
};

export const api = {
  overview: () => request<Overview>(`${BASE}${qs()}`),
  files: () => request<{ files: LibFile[] }>(`${BASE}/files${qs()}`),
  models: () =>
    request<{
      default: string | null;
      models: Array<{ ref: string; name: string; local: boolean }>;
    }>(`${BASE}/models`),
  run: (body: { fileIds: number[]; model?: string; maxMinutes?: number }) => request<RunState>(`${BASE}/run${qs()}`, json("POST", body)),
  updates: () => request<Updates>(`${BASE}/updates${qs()}`),
  update: (body: { model?: string; includeNew?: boolean; all?: boolean }) =>
    request<{ removed: number; vault: number; run: RunState | null }>(`${BASE}/update${qs()}`, json("POST", body)),
  stop: () => request<{ ok: boolean }>(`${BASE}/stop`, json("POST", {})),
  forgetFile: (id: number) => request<{ ok: boolean }>(`${BASE}/files/${id}${qs()}`, { method: "DELETE" }),
  clear: () => request<{ ok: boolean }>(`${BASE}/clear${qs()}`, json("POST", {})),
  entities: (q: string, type?: string) => request<{ entities: Entity[] }>(`${BASE}/entities${qs({ q, ...(type ? { type } : {}) })}`),
  /** one entity; `s`: of another graph or snapshot than the page's (a graph document says which) */
  entity: (id: string, s?: Sel) => request<EntityDetail>(`${BASE}/entities/${encodeURIComponent(id)}${qs({}, s)}`),
  merges: () => request<{ merges: MergeSuggestion[] }>(`${BASE}/merges${qs()}`),
  decide: (id: number, decision: "merge" | "keep") => request<{ kept: Entity | null }>(`${BASE}/merges/${id}${qs()}`, json("POST", { decision })),
  setSchema: (terms: SchemaTerm[]) => request<{ terms: SchemaTerm[] }>(`${BASE}/schema${qs()}`, json("PUT", { terms })),
  document: (body: { kind: "glossary" | "taxonomy" | "graph"; title?: string; types?: string[]; around?: string; limit?: number }) =>
    request<{ id: string }>(`${BASE}/documents${qs()}`, json("POST", body)),
  exportUrl: (format: "ttl" | "jsonld" | "csv" | "graphml") => `${BASE}/export${qs({ format })}`,

  // graphs, snapshots, ontologies, vaults (M16)
  graphs: () => request<{ graphs: GraphInfo[]; default: string; ontologies: OntologyVersion[]; vaults: Vault[]; rdf: string[] | null }>(`${BASE}/graphs`),
  newGraph: (name: string) => request<{ graph: GraphInfo }>(`${BASE}/graphs`, json("POST", { name })),
  editGraph: (id: string, body: { name?: string; isDefault?: true }) =>
    request<{ graph: GraphInfo }>(`${BASE}/graphs/${encodeURIComponent(id)}`, json("PATCH", body)),
  deleteGraph: (id: string) => request<{ ok: boolean }>(`${BASE}/graphs/${encodeURIComponent(id)}`, { method: "DELETE" }),
  snapshot: (id: string, label?: string) => request<{ snapshot: SnapshotInfo }>(`${BASE}/graphs/${encodeURIComponent(id)}/snapshots`, json("POST", { label })),
  deleteSnapshot: (id: string, sid: string) =>
    request<{ ok: boolean }>(`${BASE}/graphs/${encodeURIComponent(id)}/snapshots/${encodeURIComponent(sid)}`, { method: "DELETE" }),
  importOntology: (body: { name: string; file: string; content: string }) => request<{ ontology: OntologyVersion }>(`${BASE}/ontologies`, json("POST", body)),
  deleteOntology: (id: string, version: number) => request<{ ok: boolean }>(`${BASE}/ontologies/${encodeURIComponent(id)}/${version}`, { method: "DELETE" }),
  applyOntology: (o: { id: string; version: number } | null) =>
    request<{ entities: number; relations: number }>(`${BASE}/ontology${qs()}`, json("POST", o ? { id: o.id, version: o.version } : { id: null })),
  readVault: (root: string) => request<{ notes: number; links: number }>(`${BASE}/vault/read${qs()}`, json("POST", { root })),
  proposeNotes: (body: { root: string; folder: string; entityIds?: string[]; limit?: number }) =>
    request<{ proposals: NoteProposal[] }>(`${BASE}/vault/propose${qs()}`, json("POST", body)),
  // what deep research in a project starts from (M17)
  projectBasis: (pid: string) => request<{ selection: GraphSelection; file: string }>(`${BASE}/projects/${encodeURIComponent(pid)}/basis`),
  saveProjectBasis: (pid: string, selection: GraphSelection) =>
    request<{ selection: GraphSelection; file: string }>(`${BASE}/projects/${encodeURIComponent(pid)}/basis`, json("PUT", { selection })),
  previewBasis: (body: { question: string; projectId?: string | null; selection?: GraphSelection }) =>
    request<{ basis: { text: string; entities: string[]; relations: number; from: string; sources: Array<{ title: string; url: string }> } | null }>(
      `${BASE}/basis/preview`,
      json("POST", body),
    ),
  /** a graph's (or snapshot's) overview, apart from the page's selection */
  overviewOf: (s: Sel) => request<Overview>(`${BASE}${qs({}, s)}`),
  writeNotes: (body: { root: string; folder: string; notes: Array<{ path: string; before: string | null; after: string }> }) =>
    request<{ written: string[]; skipped: Array<{ path: string; why: string }> }>(`${BASE}/vault/write`, json("POST", body)),
};

// ---------- the model-kept wiki (M44)

export interface WikiEntry {
  entityId: string;
  label: string;
  type: string;
  documentId: string | null;
  /** you added it (else it's there because the entity is important) */
  added: boolean;
  sources: number;
  /** excerpts not read for the page yet */
  waiting: number;
  updatedAt: string | null;
}

export interface WikiStatus {
  status: "idle" | "running" | "done" | "stopped" | "error";
  graph: string | null;
  page: string | null;
  done: number;
  total: number;
  written: number;
  errors: string[];
  note: string | null;
}

/** Whose wiki: a project's (its graph, else the default one), else the page's graph. */
export type WikiWhere = { project: string } | null;

const wq = (w: WikiWhere) => (w ? `?${new URLSearchParams({ project: w.project })}` : qs());

export const wikiApi = {
  list: (w: WikiWhere) => request<{ graph: string; pages: WikiEntry[]; status: WikiStatus }>(`${BASE}/wiki${wq(w)}`),
  page: (w: WikiWhere, entityId: string) =>
    request<{ page: { documentId: string; content: string; versions: number } | null }>(`${BASE}/wiki/pages/${encodeURIComponent(entityId)}${wq(w)}`),
  add: (w: WikiWhere, entityId: string) => request<{ ok: boolean }>(`${BASE}/wiki/pages/${encodeURIComponent(entityId)}${wq(w)}`, json("POST", {})),
  remove: (w: WikiWhere, entityId: string) => request<{ ok: boolean }>(`${BASE}/wiki/pages/${encodeURIComponent(entityId)}${wq(w)}`, { method: "DELETE" }),
  update: (w: WikiWhere) => request<{ status: WikiStatus }>(`${BASE}/wiki/update${wq(w)}`, json("POST", {})),
  stop: () => request<{ status: WikiStatus }>(`${BASE}/wiki/stop`, json("POST", {})),
};

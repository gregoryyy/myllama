// The knowledge-graph extension's endpoints (/api/ext/knowledge-graph).
import { json, request } from "@myllama/ui/request";

const BASE = "/api/ext/knowledge-graph";

export interface Entity {
  id: string;
  label: string;
  type: string;
  description: string | null;
  aliases: string[];
  mentions: number;
}

export interface RunState {
  status: "idle" | "running" | "done" | "stopped" | "error";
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
  types: Array<{ type: string; n: number }>;
  run: RunState;
  schema: SchemaTerm[];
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
}

/** What an update would do, by library file id (server/job.ts). */
export interface Updates {
  changed: number[];
  unfinished: number[];
  removed: number[];
  fresh: number[];
  current: number[];
}

export const api = {
  overview: () => request<Overview>(BASE),
  files: () => request<{ files: LibFile[] }>(`${BASE}/files`),
  models: () =>
    request<{
      default: string | null;
      models: Array<{ ref: string; name: string; local: boolean }>;
    }>(`${BASE}/models`),
  run: (body: { fileIds: number[]; model?: string; maxMinutes?: number }) => request<RunState>(`${BASE}/run`, json("POST", body)),
  updates: () => request<Updates>(`${BASE}/updates`),
  update: (body: { model?: string; includeNew?: boolean; all?: boolean }) => request<{ removed: number; run: RunState | null }>(`${BASE}/update`, json("POST", body)),
  stop: () => request<{ ok: boolean }>(`${BASE}/stop`, json("POST", {})),
  forgetFile: (id: number) => request<{ ok: boolean }>(`${BASE}/files/${id}`, { method: "DELETE" }),
  clear: () => request<{ ok: boolean }>(`${BASE}/clear`, json("POST", {})),
  entities: (q: string, type?: string) => request<{ entities: Entity[] }>(`${BASE}/entities?${new URLSearchParams({ q, ...(type ? { type } : {}) })}`),
  entity: (id: string) => request<EntityDetail>(`${BASE}/entities/${encodeURIComponent(id)}`),
  merges: () => request<{ merges: MergeSuggestion[] }>(`${BASE}/merges`),
  decide: (id: number, decision: "merge" | "keep") => request<{ kept: Entity | null }>(`${BASE}/merges/${id}`, json("POST", { decision })),
  setSchema: (terms: SchemaTerm[]) => request<{ terms: SchemaTerm[] }>(`${BASE}/schema`, json("PUT", { terms })),
  document: (body: { kind: "glossary" | "taxonomy" | "graph"; title?: string; types?: string[]; around?: string; limit?: number }) =>
    request<{ id: string }>(`${BASE}/documents`, json("POST", body)),
  exportUrl: (format: "ttl" | "jsonld" | "csv" | "graphml") => `${BASE}/export?format=${format}`,
};

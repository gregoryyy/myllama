// The agent-memory extension's endpoints (/api/ext/agent-memory).
import { json, request } from "@myllama/ui/request";

export interface Overview {
  backend: string;
  entities: Array<{
    id: string;
    scope: string;
    type: string;
    name: string;
    summary: string | null;
    aliases: string[];
    attrs: Array<{ key: string; value: string; validFrom: string }>;
  }>;
  items: Array<{
    id: string;
    scope: string;
    kind: string;
    text: string;
    status: string;
    importance: number;
    source: string;
    createdAt: string;
    validFrom: string | null;
  }>;
  edges: Array<{ id: string; rel: string; srcName: string; dstName: string; validFrom: string }>;
  log: Array<{ at: string; op: string; record_id: string | null; detail: string | null }>;
}

/** A suggested memory (M39): a fact, a relation or a value found in a turn, or an API learned in a chat (M46). */
export interface Proposal {
  id: string;
  kind: "item" | "relation" | "value" | "retire" | "api";
  status: "pending" | "accepted" | "rejected";
  data: { text?: string; kind?: string; scope?: string };
  source: "user_said" | "model_inferred" | "reflection" | "imported";
  bearing: "new" | "updates" | "contradicts";
  against: string | null;
  againstLabel: string | null;
  quote: string | null;
  date: string | null;
  label: string;
  conversationId: string | null;
  nodeId: string | null;
  auto: boolean;
  createdAt: string;
  decidedAt: string | null;
}

export interface Proposals {
  proposals: Proposal[];
  pending: number;
  extraction: { queued: number; running: boolean; lastError: string | null };
}

/** An item the sweep or a forget archived (M41). */
export interface Archived {
  id: string;
  kind: string;
  text: string;
  archivedAt: string | null;
  /** "faded", "rested on i_…", or null (forgotten by hand or by the model) */
  why: string | null;
}

export type TurnCounts = Record<string, { pending: number; kept: number; rejected: number }>;

const base = "/api/ext/agent-memory";
const qs = (o: Record<string, string | undefined>) => {
  const p = new URLSearchParams(Object.entries(o).filter((e): e is [string, string] => !!e[1]));
  return p.size ? `?${p}` : "";
};

export const api = {
  overview: () => request<Overview>(base),
  forget: (id: string) => request<{ forgot: string }>(`${base}/forget/${id}`, json("POST", {})),
  proposals: (f: { status?: string; conversationId?: string; nodeId?: string } = {}) => request<Proposals>(`${base}/proposals${qs(f)}`),
  turns: (conversationId: string) => request<{ turns: TurnCounts }>(`${base}/proposals/turns/${conversationId}`),
  accept: (id: string, body: { text?: string; keep?: "new" | "both" } = {}) => request<Proposal>(`${base}/proposals/${id}/accept`, json("POST", body)),
  reject: (id: string) => request<Proposal>(`${base}/proposals/${id}/reject`, json("POST", {})),
  undo: (id: string) => request<Proposal>(`${base}/proposals/${id}/undo`, json("POST", {})),
  archived: () => request<{ archived: Archived[] }>(`${base}/archived`),
  restore: (id: string) => request<{ restored: boolean }>(`${base}/restore/${id}`, json("POST", {})),
  exportUrl: (format: "json" | "jsonld") => `${base}/export?format=${format}`,
  acceptAll: () => request<{ accepted: number }>(`${base}/proposals/accept-all`, json("POST", {})),
};

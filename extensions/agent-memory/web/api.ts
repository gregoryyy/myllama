// The agent-memory extension's endpoints (/api/ext/agent-memory).
import { json, request } from "@myllama/ui/request";

export interface Overview {
  backend: string;
  entities: Array<{ id: string; scope: string; type: string; name: string; summary: string | null; aliases: string[]; attrs: Array<{ key: string; value: string; validFrom: string }> }>;
  items: Array<{ id: string; scope: string; kind: string; text: string; status: string; importance: number; source: string; createdAt: string }>;
  edges: Array<{ id: string; rel: string; srcName: string; dstName: string; validFrom: string }>;
  log: Array<{ at: string; op: string; record_id: string | null; detail: string | null }>;
}

export const api = {
  overview: () => request<Overview>("/api/ext/agent-memory"),
  forget: (id: string) => request<{ forgot: string }>(`/api/ext/agent-memory/forget/${id}`, json("POST", {})),
};

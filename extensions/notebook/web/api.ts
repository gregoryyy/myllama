// The notebook extension's endpoints (/api/ext/notebook), and the chat's attached files it hands in.
import type { ConversationDetail } from "@myllama/core";
import { fetchApi, json, request } from "@myllama/ui/request";
import type { CellOutput } from "./cells.ts";

export const api = {
  outputs: (documentId: string) => request<Record<string, CellOutput[]>>(`/api/ext/notebook/outputs/${documentId}`),
  saveOutputs: (documentId: string, versionId: string, cells: CellOutput[]) =>
    request<{ ok: true }>(`/api/ext/notebook/outputs/${documentId}/${versionId}`, json("PUT", { cells })),
};

/** The files attached in a chat (the newest of each name), with their content. */
export async function chatFiles(conversationId: string): Promise<Array<{ name: string; data: ArrayBuffer }>> {
  const detail = await request<ConversationDetail>(`/api/conversations/${conversationId}`);
  const byName = new Map<string, string>();
  for (const n of detail.nodes) for (const p of n.content) if (p.type === "attachment") byName.set(p.file.name, p.file.sha);
  const out: Array<{ name: string; data: ArrayBuffer }> = [];
  for (const [name, sha] of byName) {
    const res = await fetchApi(`/api/uploads/${sha}/raw`);
    if (res.ok) out.push({ name: name.replace(/[/\\]/g, "_"), data: await res.arrayBuffer() });
  }
  return out;
}

/** The names of a chat's attached files (to show what a notebook can read). */
export async function chatFileNames(conversationId: string): Promise<string[]> {
  const detail = await request<ConversationDetail>(`/api/conversations/${conversationId}`);
  const names = new Set<string>();
  for (const n of detail.nodes) for (const p of n.content) if (p.type === "attachment") names.add(p.file.name.replace(/[/\\]/g, "_"));
  return [...names];
}

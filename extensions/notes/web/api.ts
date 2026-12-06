// The notes extension's endpoints (/api/ext/notes), and the chat fields (tags, colour) it sets.
import type { ChatColor, Conversation } from "@myllama/core";
import type { Annotation } from "../types.ts";
import { json, request } from "@myllama/ui/request";

const base = "/api/ext/notes";
const query = (f: Record<string, string | undefined>) => new URLSearchParams(Object.entries(f).filter((e): e is [string, string] => !!e[1])).toString();

export const api = {
  annotations: (f: { conversationId?: string; tag?: string } = {}) => request<Annotation[]>(`${base}/annotations?${query(f)}`),
  addAnnotation: (body: { conversationId: string; nodeId: string; quote: string; occurrence: number; note?: string; color?: ChatColor; tags?: string[] }) =>
    request<Annotation>(`${base}/annotations`, json("POST", body)),
  patchAnnotation: (id: string, patch: { note?: string; color?: ChatColor; tags?: string[] }) =>
    request<Annotation>(`${base}/annotations/${id}`, json("PATCH", patch)),
  deleteAnnotation: (id: string) => request<void>(`${base}/annotations/${id}`, { method: "DELETE" }),
  tags: () => request<{ tag: string; highlights: number; chats: number }[]>(`${base}/tags`),
  chatExportUrl: (id: string) => `${base}/chats/${id}/export`,
  notesExportUrl: (tag?: string | null) => `${base}/export${tag ? `?tag=${encodeURIComponent(tag)}` : ""}`,
  // the chat's own fields
  conversations: () => request<Conversation[]>("/api/conversations"),
  patchConversation: (id: string, patch: { tags?: string[]; color?: ChatColor | null }) =>
    request<Conversation>(`/api/conversations/${id}`, json("PATCH", patch)),
};

import type { OllamaPullJob } from "@myllama/core";
// Live server events (GET /api/events) for components that care: file changes, project changes.
export type ServerEvent =
  | { type: "hello" }
  | { type: "config_changed" }
  | { type: "file_changed"; path: string; hash: string | null }
  | { type: "projects_changed" }
  | { type: "document_changed"; id: string; versionId?: string }
  | { type: "ollama_pull"; job: OllamaPullJob }
  | { type: "models_changed" }
  | { type: "upload_ready"; sha: string }
  | { type: "library_status" }
  | { type: "skills_changed" }
  | { type: "mcp_changed" }
  | { type: "research_changed"; conversationId: string; nodeId: string }
  | { type: "pseudonyms_changed" }
  | { type: "memory_changed" }
  | { type: "names_found"; conversationId: string | null }
  | { type: "rules_changed" }
  | { type: "apis_changed" }
  /** highlights or notes in a chat changed */
  | { type: "annotations_changed"; conversationId: string }
  /** the knowledge graph changed, or an extraction run made progress (M15) */
  | { type: "graph_changed" }
  /** a project's research question tree or its report changed (M17) */
  | { type: "research_tree_changed"; projectId: string }
  /** a project made from a template: its steps, documents or checklist changed (M27) */
  | { type: "template_changed"; projectId: string }
  /** answers started or ended on the server (M33) */
  | { type: "answers_changed" }
  /** a chat's title was written by the helper model (M33) */
  | { type: "conversation_changed"; id: string }
  /** the helper model's proposal for the next message (M33) */
  | { type: "next_prompt"; conversationId: string; nodeId: string; text: string };

const listeners = new Set<(e: ServerEvent) => void>();

export function onServerEvent(fn: (e: ServerEvent) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function emitServerEvent(e: ServerEvent): void {
  for (const fn of listeners) fn(e);
}

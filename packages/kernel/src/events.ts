import type { OllamaPullJob } from "@myllama/core";
// Server → browser live events over GET /api/events (config changes, file changes…).
export type ServerEvent =
  | { type: "hello" }
  | { type: "config_changed" }
  /** a file under ~/.myllama changed (path relative to it); hash is null when it was removed */
  | { type: "file_changed"; path: string; hash: string | null }
  | { type: "projects_changed" }
  /** answers started or ended (M33: they run on the server; the sidebar marks chats with one running) */
  | { type: "answers_changed" }
  /** a chat got a title written by the helper model, or a proposed next prompt (M33) */
  | { type: "conversation_changed"; id: string }
  | { type: "next_prompt"; conversationId: string; nodeId: string; text: string }
  /** a canvas document got a new version, or was renamed */
  | { type: "document_changed"; id: string; versionId?: string }
  /** Ollama pull progress (M7) */
  | { type: "ollama_pull"; job: OllamaPullJob }
  /** installed models changed (pull, delete, copy, create) */
  | { type: "models_changed" }
  /** an upload finished extracting (or failed) */
  | { type: "upload_ready"; sha: string }
  /** the library index changed (scan, file indexed) */
  | { type: "library_status" }
  /** skills were added, edited or turned on/off */
  | { type: "skills_changed" }
  /** an MCP server started, stopped or changed its tools */
  | { type: "mcp_changed" }
  /** a deep research run made progress or finished */
  | { type: "research_changed"; conversationId: string; nodeId: string }
  /** the pseudonyms list changed */
  | { type: "pseudonyms_changed" }
  /** names were found (and masked) in a chat */
  | { type: "names_found"; conversationId: string | null }
  /** rules.yaml (or a project's) changed */
  | { type: "rules_changed" }
  /** apis.yaml changed (or a spec loaded) */
  | { type: "apis_changed" }
  /** highlights or notes in a chat changed */
  | { type: "annotations_changed"; conversationId: string }
  /** a memory was saved (memory.md, a project's memory.md) */
  | { type: "memory_changed" }
  /** the knowledge graph changed, or an extraction run made progress (M15) */
  | { type: "graph_changed" }
  /** a project's research question tree or its report changed (M17) */
  | { type: "research_tree_changed"; projectId: string }
  /** a project made from a template: its steps, documents or checklist changed (M27) */
  | { type: "template_changed"; projectId: string };

const clients = new Set<(e: ServerEvent) => void>();

export function subscribe(send: (e: ServerEvent) => void): () => void {
  clients.add(send);
  return () => clients.delete(send);
}

export function broadcast(e: ServerEvent): void {
  for (const send of clients) send(e);
}

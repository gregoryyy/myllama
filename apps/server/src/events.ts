// Server → browser live events over GET /api/events (config changes, file changes…).
export type ServerEvent =
  | { type: "hello" }
  | { type: "config_changed" }
  /** a file under ~/.myllama changed (path relative to it); hash is null when it was removed */
  | { type: "file_changed"; path: string; hash: string | null }
  | { type: "projects_changed" }
  /** a canvas document got a new version, or was renamed */
  | { type: "document_changed"; id: string; versionId?: string };

const clients = new Set<(e: ServerEvent) => void>();

export function subscribe(send: (e: ServerEvent) => void): () => void {
  clients.add(send);
  return () => clients.delete(send);
}

export function broadcast(e: ServerEvent): void {
  for (const send of clients) send(e);
}

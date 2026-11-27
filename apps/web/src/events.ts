// Live server events (GET /api/events) for components that care: file changes, project changes.
export type ServerEvent =
  | { type: "hello" }
  | { type: "config_changed" }
  | { type: "file_changed"; path: string; hash: string | null }
  | { type: "projects_changed" };

const listeners = new Set<(e: ServerEvent) => void>();

export function onServerEvent(fn: (e: ServerEvent) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function emitServerEvent(e: ServerEvent): void {
  for (const fn of listeners) fn(e);
}

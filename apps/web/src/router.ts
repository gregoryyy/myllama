// Tiny history-API router: "/" (new chat) and "/c/:id".
import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
window.addEventListener("popstate", emit);

export function navigate(path: string, opts: { replace?: boolean } = {}): void {
  if (location.pathname === path) return;
  if (opts.replace) history.replaceState(null, "", path);
  else history.pushState(null, "", path);
  emit();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useConversationId(): string | null {
  const path = useSyncExternalStore(subscribe, () => location.pathname);
  return /^\/c\/([\w-]+)/.exec(path)?.[1] ?? null;
}

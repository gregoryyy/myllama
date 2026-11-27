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

export type Route = { page: "chat"; conversationId: string | null } | { page: "settings"; tab: string | null };

export function useRoute(): Route {
  const path = useSyncExternalStore(subscribe, () => location.pathname);
  const settings = /^\/settings(?:\/([\w-]+))?/.exec(path);
  if (settings) return { page: "settings", tab: settings[1] ?? null };
  return { page: "chat", conversationId: /^\/c\/([\w-]+)/.exec(path)?.[1] ?? null };
}

export function useConversationId(): string | null {
  const r = useRoute();
  return r.page === "chat" ? r.conversationId : null;
}

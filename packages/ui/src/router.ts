// Navigation with the history API: navigate() and a hook that re-renders when the location changes.
import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
window.addEventListener("popstate", emit);

export function navigate(path: string, opts: { replace?: boolean } = {}): void {
  if (location.pathname + location.search === path) return;
  if (opts.replace) history.replaceState(null, "", path);
  else history.pushState(null, "", path);
  emit();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** The path and query, re-rendering when they change. */
export function useLocation(): string {
  return useSyncExternalStore(subscribe, () => location.pathname + location.search);
}

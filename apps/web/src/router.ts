// Tiny history-API router: "/" (new chat), "/c/:id" (?node= jumps to an answer), "/starred", "/p/:project" (the project's chats), "/p/:project/settings",
// "/p/:project/new", "/settings/:tab".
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

export type Route =
  | { page: "chat"; conversationId: string | null; /** new chat in this project */ projectId?: string }
  | { page: "settings"; tab: string | null }
  | { page: "project"; projectId: string; view: "chats" | "settings" }
  /** a canvas document in its own window */
  | { page: "document"; documentId: string }
  | { page: "stats" }
  | { page: "starred" }
  | { page: "notes"; tag: string | null }
  | { page: "search" }
  | { page: "skills"; name: string | null }
  | { page: "library"; fileId: number | null; page_: number | null };

export function useRoute(): Route {
  // the query matters too (/library/f/3?page=2)
  useSyncExternalStore(subscribe, () => location.pathname + location.search);
  const path = location.pathname;
  const settings = /^\/settings(?:\/([\w-]+))?/.exec(path);
  if (settings) return { page: "settings", tab: settings[1] ?? null };
  if (/^\/stats\/?$/.test(path)) return { page: "stats" };
  if (/^\/starred\/?$/.test(path)) return { page: "starred" };
  if (/^\/search\/?$/.test(path)) return { page: "search" };
  if (/^\/notes\/?$/.test(path)) return { page: "notes", tag: new URLSearchParams(location.search).get("tag") };
  const skills = /^\/skills(?:\/([^/]+))?\/?$/.exec(path);
  if (skills) return { page: "skills", name: skills[1] ? decodeURIComponent(skills[1]) : null };
  const lib = /^\/library(?:\/f\/(\d+))?\/?$/.exec(path);
  if (lib) {
    const pg = Number(new URLSearchParams(location.search).get("page"));
    return { page: "library", fileId: lib[1] ? Number(lib[1]) : null, page_: Number.isFinite(pg) && pg > 0 ? pg : null };
  }
  const doc = /^\/d\/([\w-]+)\/?$/.exec(path);
  if (doc) return { page: "document", documentId: doc[1]! };
  const project = /^\/p\/([a-z0-9][a-z0-9-]*)(?:\/(new|settings))?\/?$/.exec(path);
  if (project) {
    if (project[2] === "new") return { page: "chat", conversationId: null, projectId: project[1]! };
    return { page: "project", projectId: project[1]!, view: project[2] === "settings" ? "settings" : "chats" };
  }
  return { page: "chat", conversationId: /^\/c\/([\w-]+)/.exec(path)?.[1] ?? null };
}

export function useConversationId(): string | null {
  const r = useRoute();
  return r.page === "chat" ? r.conversationId : null;
}

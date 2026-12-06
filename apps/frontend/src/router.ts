// Tiny history-API router: "/" (new chat), "/c/:id" (?node= jumps to an answer), "/<page>" an extension adds, "/p/:project" (the project's chats), "/p/:project/settings",
// "/p/:project/new", "/p/:project/<view>" an extension adds, "/settings/:tab".
import { navigate, useLocation } from "@myllama/ui/router";
import { extensions } from "./extensions.ts";

export { navigate };

export type Route =
  | { page: "chat"; conversationId: string | null /** new chat in this project */; projectId?: string }
  | { page: "settings"; tab: string | null }
  /** view: "chats", "settings" or a view an extension adds */
  | { page: "project"; projectId: string; view: string }
  /** a canvas document in its own window */
  | { page: "document"; documentId: string }
  | { page: "stats" }
  /** a page an extension adds (M34), at /<path> */
  | { page: "ext"; path: string; search: URLSearchParams }
  | { page: "search" }
  | { page: "skills"; name: string | null }
  | { page: "library"; fileId: number | null; page_: number | null /** a quote to find and highlight (?q=) */; quote: string | null };

export function useRoute(): Route {
  // the query matters too (/library/f/3?page=2)
  useLocation();
  const path = location.pathname;
  const settings = /^\/settings(?:\/([\w-]+))?/.exec(path);
  if (settings) return { page: "settings", tab: settings[1] ?? null };
  if (/^\/stats\/?$/.test(path)) return { page: "stats" };
  if (/^\/search\/?$/.test(path)) return { page: "search" };
  const ext = /^\/([\w-]+)\/?$/.exec(path)?.[1];
  if (ext && extensions().some((x) => x.web.pages?.some((p) => p.path === ext)))
    return { page: "ext", path: ext, search: new URLSearchParams(location.search) };
  const skills = /^\/skills(?:\/([^/]+))?\/?$/.exec(path);
  if (skills) return { page: "skills", name: skills[1] ? decodeURIComponent(skills[1]) : null };
  const lib = /^\/library(?:\/f\/(\d+))?\/?$/.exec(path);
  if (lib) {
    const qs = new URLSearchParams(location.search);
    const pg = Number(qs.get("page"));
    return { page: "library", fileId: lib[1] ? Number(lib[1]) : null, page_: Number.isFinite(pg) && pg > 0 ? pg : null, quote: qs.get("q") || null };
  }
  const doc = /^\/d\/([\w-]+)\/?$/.exec(path);
  if (doc) return { page: "document", documentId: doc[1]! };
  const project = /^\/p\/([a-z0-9][a-z0-9-]*)(?:\/([a-z][a-z0-9-]*))?\/?$/.exec(path);
  if (project) {
    if (project[2] === "new") return { page: "chat", conversationId: null, projectId: project[1]! };
    const views = ["settings", ...extensions().flatMap((x) => x.web.projectViews?.map((v) => v.id) ?? [])];
    return { page: "project", projectId: project[1]!, view: project[2] && views.includes(project[2]) ? project[2] : "chats" };
  }
  return { page: "chat", conversationId: /^\/c\/([\w-]+)/.exec(path)?.[1] ?? null };
}

export function useConversationId(): string | null {
  const r = useRoute();
  return r.page === "chat" ? r.conversationId : null;
}

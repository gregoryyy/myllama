// The browser parts of extensions (M34): the ones that are on when the page loads are imported before
// the app renders, so the places they add to don't change while it runs. Turning one on or off takes
// effect after a reload.
import type { FeatureInfo } from "@myllama/core";
import type { ChatContribution, ChatSlotProps, WebExtension } from "@myllama/extension-api/web";

/** every extension's browser part, loaded on demand (extensions/<folder>/web/index.tsx) */
const modules = import.meta.glob<{ default: WebExtension }>("../../../extensions/*/web/index.tsx");

export interface LoadedExtension {
  id: string;
  title: string;
  web: WebExtension;
}

let loaded: LoadedExtension[] = [];

const folderOf = (dir: string) => dir.split(/[\\/]/).filter(Boolean).pop() ?? "";

/** Import the browser parts of the extensions that run now. A broken one is skipped (and logged). */
export async function loadExtensions(): Promise<void> {
  let infos: FeatureInfo[] = [];
  try {
    const res = await fetch("/api/features");
    if (res.ok) infos = (await res.json()) as FeatureInfo[];
  } catch {
    /* the server isn't up: no extensions this time */
  }
  const out: LoadedExtension[] = [];
  for (const f of infos) {
    if (!f.extension?.web || !f.active) continue;
    const load = modules[`../../../extensions/${folderOf(f.extension.dir)}/web/index.tsx`];
    if (!load) continue;
    try {
      out.push({ id: f.id, title: f.title, web: (await load()).default });
    } catch (err) {
      console.warn(`[extensions] ${f.id}: ${(err as Error).message}`);
    }
  }
  loaded = out;
}

export const extensions = (): LoadedExtension[] => loaded;
export const extensionOn = (id: string): boolean => loaded.some((x) => x.id === id);

/** The view an extension gives a document type (the notebook), if any. */
export function documentView(type: string) {
  for (const x of loaded) {
    const v = x.web.documentViews?.[type];
    if (v) return v;
  }
  return null;
}

/** Each extension's contribution to a chat. A hook: the list is fixed for the page's life, so the hooks run in the same order every render. */
export function useExtensionChat(p: ChatSlotProps): Array<{ id: string; c: ChatContribution }> {
  // biome-ignore lint/correctness/useHookAtTopLevel: the list is fixed for the page's life, so the order of hooks never changes
  return loaded.map((x) => ({ id: x.id, c: x.web.useChat?.(p) ?? {} }));
}

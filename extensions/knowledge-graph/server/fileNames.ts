// How a graph names the places it cites: a library file by its file name, another source (a chat, an
// attachment, a canvas document) by its title.
import type { ExtensionContext } from "@myllama/extension-api/server";
import type { FileName } from "./outputs.ts";
import { sourceTitle } from "./sources.ts";

/** "report.pdf" for a library file id; a chat's or document's title for another source. */
export function fileNamer(ctx: Pick<ExtensionContext, "library">): FileName {
  const cache = new Map<number, string>();
  return (id) => {
    let n = cache.get(id);
    if (n === undefined) {
      const f = id >= 0 ? ctx.library.file(id) : null;
      n = sourceTitle(id) ?? (f ? (f.rel.split("/").pop() ?? f.rel) : `file ${id}`);
      cache.set(id, n);
    }
    return n;
  };
}

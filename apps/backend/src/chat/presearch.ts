// Searching before the answer: the library (for models that don't search it themselves, DESIGN.md
// §5) and myllama's web search (DESIGN.md §6). Results become numbered sources the model cites.
import type { ContentPart, ServerChatEvent, WebSource } from "@myllama/core";
import { webSearch, type SearchSettings } from "@myllama/search";
import { hitSource, libraryBlock, type Library } from "@myllama/retrieval/library";
import { stripPlaceholders, type NameMap } from "@myllama/privacy/pseudonyms";
import { queryFrom, sourcesBlock } from "../search.ts";

export type SourcesPart = Extract<ContentPart, { type: "sources" }>;

export interface Presearch {
  /** the answer's sources part (null: nothing searched) */
  sources: SourcesPart | null;
  /** text blocks for the context, in order: library passages, then web results */
  blocks: string[];
}

export async function presearch(args: {
  message: string;
  library: Library | null;
  /** the chat's search scope (M31): its folders, indexed project documents, long attachments */
  libraryScope?: { library: boolean; folders: string[]; scopes: string[] };
  web: SearchSettings | null;
  pseudo: NameMap | null;
  send: (e: ServerChatEvent) => Promise<void>;
  signal: AbortSignal;
}): Promise<Presearch> {
  const { send, signal } = args;
  let sources: SourcesPart | null = null;
  const blocks: string[] = [];
  let libSources: WebSource[] = [];

  if (args.library) {
    const query = args.message.slice(0, 2000);
    await send({ type: "search", status: "searching", query, provider: "Library" });
    try {
      const hits = await args.library.search(query, { signal, ...(args.libraryScope ?? {}) });
      libSources = hits.map(hitSource);
      sources = { type: "sources", query, provider: "Library", results: [...libSources] };
      await send({ type: "search", status: "done", query, provider: "Library", results: sources.results });
      if (hits.length) blocks.push(libraryBlock(hits));
    } catch (err) {
      await send({ type: "search", status: "error", query, provider: "Library", error: (err as Error).message });
    }
  }

  if (args.web) {
    // with pseudonymization, names and identifiers stay out of the search provider's query
    const query = args.pseudo ? stripPlaceholders(args.pseudo.pseudonymize(queryFrom(args.message))) : queryFrom(args.message);
    await send({ type: "search", status: "searching", query });
    try {
      const r = await webSearch(query, args.web, { limit: 6, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) });
      sources = { type: "sources", query, provider: libSources.length ? `Library + ${r.provider}` : r.provider, results: [...libSources, ...r.results] };
      await send({ type: "search", status: "done", query, provider: sources.provider, results: sources.results });
      if (r.results.length) blocks.push(sourcesBlock(query, r.results, undefined, libSources.length));
    } catch (err) {
      const error = signal.aborted ? "stopped" : (err as Error).message;
      sources = { type: "sources", query, results: [], error };
      await send({ type: "search", status: "error", query, error });
    }
  }
  return { sources, blocks };
}

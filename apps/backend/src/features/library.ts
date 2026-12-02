// The library (DESIGN.md §5): folders indexed for search, the library_search tool, the Library page.
import { estimateTokens } from "@myllama/core";
import type { Feature } from "../kernel/feature.ts";
import { hitLabel, hitSource, Library } from "@myllama/retrieval/library";
import { mountLibraryRoutes } from "../routes/libraryRoutes.ts";
import { join } from "node:path";
import { DATA_DIR } from "../config.ts";

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export function libraryFeature(): Feature {
  let library: Library;
  return {
    id: "library",
    title: "Library",
    init(k) {
      library = new Library({
        store: k.store,
        worker: k.worker,
        providers: k.providers,
        config: () => k.settings.config,
        cacheDir: join(DATA_DIR, "files"),
        expand: (q) => k.hooks.expandQuery(q),
        // a cross-encoder in the worker (M31): installed and loaded only when chosen
        rerank: async (query, texts, model, labels) => {
          await k.worker.settled(10_000);
          if (!k.worker.rerank) throw new Error("the worker can't rerank");
          return (await k.worker.rerankScores(query, texts, model, labels)).scores;
        },
      });
      const extras = () => (k.settings.config.library.rerank !== "off" ? ["rerank"] : []);
      k.worker.addExtras(extras);
      let extrasKey = extras().join(",");
      k.library = library;
      library.start();
      // folders or the embedding model edited in config.yaml: rescan (the reranker needs no rescan)
      const indexKey = () => JSON.stringify({ ...k.settings.config.library, rerank: undefined });
      let key = indexKey();
      k.settings.on("change", () => {
        const next = indexKey();
        if (next !== key) {
          key = next;
          library.start();
        }
        // a reranker chosen or dropped: restart the worker with or without PyTorch
        const ex = extras().join(",");
        if (ex !== extrasKey) {
          extrasKey = ex;
          k.worker.restart();
        }
      });
    },
    tools: () => [
      {
        local: true,
        // ready() also counts a project's indexed documents and long attachments (M31)
        unavailable: () => (library.ready() ? undefined : "nothing indexed yet (add folders on the Library page)"),
        info: { name: "library_search", title: "Library", description: "The model searches your indexed document folders and cites file and page." },
        def: {
          name: "library_search",
          description:
            "Search the user's document library (indexed folders of PDFs, Office files and notes). Returns numbered passages with file and page. Cite them as [n]. Search again with other words if the first results don't answer the question.",
          parameters: { type: "object", properties: { query: { type: "string", description: "what to look for, in natural language" } }, required: ["query"] },
        },
        async run(args, ctx) {
          const query = str(args.query);
          if (!query) return { content: "Missing query.", summary: "Library search without a query", isError: true };
          // the chat's scope (M31): its folders, its project's indexed documents, its long attachments
          const hits = await library.search(query, { signal: ctx.signal, ...(ctx.libraryScope ?? {}) });
          const lines: string[] = [];
          for (const h of hits) {
            const src = hitSource(h);
            let n = ctx.sources.findIndex((s) => s.url === src.url && s.title === src.title) + 1;
            if (!n) {
              ctx.sources.push(src);
              n = ctx.sources.length;
            }
            lines.push(`[${n}] ${hitLabel(h)}${h.heading ? ` — ${h.heading}` : ""}\n${h.text}`);
          }
          const files = new Set(hits.map((h) => h.rel)).size;
          const content = lines.length ? lines.join("\n\n") : `Nothing in the library matches "${query}".`;
          // the passages are what this search pulled into the context (M21: counted with what's read by handle)
          const pulled = lines.length ? estimateTokens(content) : 0;
          if (ctx.retrieval) ctx.retrieval.budget.used += pulled;
          return {
            content,
            summary: `Searched the library for “${query}” · ${hits.length} passage${hits.length === 1 ? "" : "s"} from ${files} file${files === 1 ? "" : "s"}`,
            ...(pulled ? { pulled } : {}),
          };
        },
      },
    ],
    routes: (app, k) => mountLibraryRoutes(app, library, k.settings),
  };
}

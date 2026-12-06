// Library endpoints (DESIGN.md §5, §11):
//   GET  /api/library/status               index state, roots, counts
//   GET  /api/library/files?root&status&q  indexed files
//   GET  /api/library/files/:id            one file;  /text: its extracted markdown
//   POST /api/library/files/:id/reveal     show it in Finder
//   POST /api/library/query {query, k}     hybrid search (the test box)
//   POST /api/library/reindex {full}       rescan (full: re-read and re-embed everything)
//   PUT  /api/library/roots {roots}        set the folders (config.yaml library.roots)
//   PUT  /api/library/embed-model {model}  set the embedding model (rebuilds the vectors)
import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import type { Context, Hono } from "hono";
import { z } from "zod";
import type { Settings } from "../config.ts";
import { expandHome, type Library } from "@myllama/retrieval/library";

async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T | Response> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  return parsed.success ? parsed.data : c.json({ error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") }, 400);
}

const Roots = z.object({
  roots: z
    .array(
      z.object({
        path: z.string().min(1).max(1000),
        name: z.string().max(100).optional(),
        include: z.array(z.string()).optional(),
        exclude: z.array(z.string()).optional(),
      }),
    )
    .max(50),
});

export function mountLibraryRoutes(app: Hono, library: Library, settings: Settings): void {
  app.get("/api/library/status", (c) => c.json(library.status()));
  app.get("/api/library/files", (c) =>
    c.json(library.files({ root: c.req.query("root") || undefined, status: c.req.query("status") || undefined, q: c.req.query("q") || undefined })),
  );
  app.get("/api/library/files/:id", (c) => {
    const f = library.file(Number(c.req.param("id")));
    return f ? c.json(f) : c.json({ error: "not found" }, 404);
  });
  app.get("/api/library/files/:id/text", (c) => {
    const t = library.fileText(Number(c.req.param("id")));
    return t === null ? c.json({ error: "not indexed yet" }, 404) : c.text(t);
  });
  app.post("/api/library/files/:id/reveal", (c) => {
    const f = library.file(Number(c.req.param("id")));
    if (!f || !existsSync(f.path)) return c.json({ error: "file not found" }, 404);
    // macOS: select the file in Finder (an argument list, no shell)
    spawn("open", ["-R", f.path], { stdio: "ignore", detached: true }).unref();
    return c.json({ ok: true });
  });
  // the library's folders, for choosing which ones a chat searches (M31)
  app.get("/api/library/folders", (c) => c.json(library.folders()));
  app.post("/api/library/query", async (c) => {
    const b = await body(
      c,
      z.object({ query: z.string().min(1).max(4000), k: z.number().int().min(1).max(40).optional(), rerank: z.string().min(1).max(200).optional() }),
    );
    if (b instanceof Response) return b;
    // rerank: "off" or a model, instead of the setting (the retrieval eval compares them, M31)
    return c.json(await library.search(b.query, { k: b.k, rerank: b.rerank }));
  });
  app.post("/api/library/reindex", async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { full?: boolean };
    library.reindex(!!b.full);
    return c.json(library.status());
  });
  app.put("/api/library/roots", async (c) => {
    const b = await body(c, Roots);
    if (b instanceof Response) return b;
    for (const r of b.roots) {
      const abs = expandHome(r.path);
      if (!existsSync(abs) || !statSync(abs).isDirectory()) return c.json({ error: `${r.path} is not a folder` }, 400);
    }
    try {
      settings.apply("config", [b.roots.length ? { path: ["library", "roots"], value: b.roots } : { path: ["library", "roots"], delete: true }]);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
    library.start();
    return c.json(library.status());
  });
  app.put("/api/library/embed-model", async (c) => {
    const b = await body(c, z.object({ model: z.string().min(3).nullable() }));
    if (b instanceof Response) return b;
    try {
      settings.apply("config", [b.model ? { path: ["library", "embedModel"], value: b.model } : { path: ["library", "embedModel"], delete: true }]);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
    library.reindex(true);
    return c.json(library.status());
  });
}

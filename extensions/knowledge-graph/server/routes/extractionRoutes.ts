// Extraction runs (ROAD.md M15), under /api/ext/knowledge-graph:
//   GET  /files               indexed library files with how far extraction got in each
//   GET  /models              models to extract with, and the default
//   POST /run                 { fileIds, model?, maxMinutes? }  start extracting
//   POST /stop                stop the run (a new run continues where it stopped)
//   DELETE /files/:id         take a file out of the graph
//   POST /clear               empty the graph
//   GET  /updates, POST /update { model?, includeNew?, all? }  what changed in the library, and reading it
import { HttpError, parse } from "@myllama/extension-api/http";
import type { ExtensionContext } from "@myllama/extension-api/server";
import type { Hono } from "hono";
import { z } from "zod";
import type { Graphs } from "../graphs.ts";
import { type ExtractionRuns, pendingUpdates } from "../job.ts";
import { readNotes } from "../vault.ts";
import { type RequestKit, route } from "./kit.ts";

const Update = z.object({
  model: z.string().max(200).optional(),
  /** also the library files not in the graph yet */
  includeNew: z.boolean().optional(),
  /** read every file in the graph again from the start (after a new schema or model) */
  all: z.boolean().optional(),
});
const Run = z.object({
  fileIds: z.array(z.number().int()).min(1).max(5000),
  model: z.string().max(200).optional(),
  maxMinutes: z
    .number()
    .min(1)
    .max(24 * 60)
    .optional(),
});

interface Deps {
  ctx: Pick<ExtensionContext, "library" | "models">;
  graphs: Graphs;
  runs: ExtractionRuns;
  kit: RequestKit;
}

export function mountExtractionRoutes(app: Hono, d: Deps): void {
  const { ctx, graphs, runs } = d;
  const { pick, idle, changed } = d.kit;
  app.get(
    "/files",
    route(async (c) => {
      const { store } = pick(c);
      const states = new Map(store.files().map((f) => [f.fileId, f]));
      return {
        files: ctx.library.files({ status: "indexed", limit: 5000 }).map((f) => {
          const st = states.get(f.id);
          return {
            id: f.id,
            rel: f.rel,
            root: f.root,
            title: f.title ?? null,
            pages: f.pages ?? null,
            pieces: st?.pieces ?? null,
            done: st?.done ?? null,
          };
        }),
      };
    }),
  );
  app.get(
    "/models",
    route(async () => {
      const models = (await ctx.models.list()).filter((m) => m.capabilities.chat && !m.capabilities.embedding);
      return {
        default: (await runs.defaultModel())?.ref ?? null,
        models: models.map((m) => ({
          ref: m.ref,
          name: m.displayName,
          local: ctx.models.billing(m.provider) === "local",
        })),
      };
    }),
  );
  app.post(
    "/run",
    route(async (c) => {
      const { id } = pick(c, true);
      const body = await parse(c, Run);
      try {
        return await runs.start({ ...body, graph: id });
      } catch (e) {
        throw new HttpError(409, (e as Error).message);
      }
    }),
  );
  // update: drop files gone from the library, read changed and unfinished ones (and new ones, or all again)
  app.get(
    "/updates",
    route(async (c) => pendingUpdates(pick(c).store, ctx.library)),
  );
  app.post(
    "/update",
    route(async (c) => {
      const { id, store } = pick(c, true);
      const body = await parse(c, Update);
      if (runs.running()) throw new HttpError(409, "an extraction is already running");
      const u = pendingUpdates(store, ctx.library);
      for (const f of u.removed) store.forgetFile(f);
      // vault notes that changed are read again without a model
      if (u.vault.length) readNotes(store, u.vault.map((f) => ctx.library.file(f)!).filter(Boolean), (f) => ctx.library.fileText(f));
      const fileIds = [...(body.all ? [...u.current, ...u.changed, ...u.unfinished] : [...u.changed, ...u.unfinished]), ...(body.includeNew ? u.fresh : [])];
      if (u.removed.length || u.vault.length) changed();
      if (!fileIds.length) return { removed: u.removed.length, vault: u.vault.length, run: null };
      try {
        return { removed: u.removed.length, vault: u.vault.length, run: await runs.start({ fileIds, model: body.model, force: body.all, graph: id }) };
      } catch (e) {
        throw new HttpError(409, (e as Error).message);
      }
    }),
  );
  app.post(
    "/stop",
    route(async () => {
      runs.stop();
      return { ok: true };
    }),
  );
  app.delete(
    "/files/:id",
    route(async (c) => {
      const { id, store } = pick(c, true);
      idle(id);
      store.forgetFile(Number(c.req.param("id")));
      changed();
      return { ok: true };
    }),
  );
  app.post(
    "/clear",
    route(async (c) => {
      const { id, store } = pick(c, true);
      idle(id);
      store.clear();
      graphs.usesOntology(id, null);
      changed();
      return { ok: true };
    }),
  );
}

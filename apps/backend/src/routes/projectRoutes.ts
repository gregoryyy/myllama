// Project endpoints (DESIGN.md §3.3, §11).
import type { Context, Hono } from "hono";
import { z } from "zod";
import { EFFORTS } from "@myllama/core";
import type { Store } from "@myllama/store/db";
import { broadcast } from "@myllama/kernel/events";
import { ProjectError, type Projects } from "../projects.ts";

const Create = z.object({ name: z.string().min(1).max(120), description: z.string().max(2000).optional() });
const Patch = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(2000).optional(),
  defaults: z.object({ model: z.string().nullable().optional(), effort: z.enum(EFFORTS).nullable().optional() }).optional(),
  modules: z.array(z.object({ file: z.string(), enabled: z.boolean() })).optional(),
  pseudonymize: z.boolean().optional(),
  mask: z.boolean().optional(),
  library: z.boolean().optional(),
  libraryFolders: z.array(z.string().min(1).max(1000)).max(50).nullable().optional(),
  summary: z
    .object({
      keep: z.string().max(1000).nullable().optional(),
      maxWords: z.number().int().min(0).max(5000).nullable().optional(),
      model: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
  retrieval: z
    .object({ mode: z.enum(["eager", "lazy", "hybrid"]).optional(), budget: z.number().int().min(500).max(500_000).optional() })
    .nullable()
    .optional(),
  /** projects whose memory and graph this one reads (M45) */
  reads: z.array(z.string().min(1).max(64)).max(50).nullable().optional(),
  assistant: z.object({ on: z.boolean(), online: z.boolean() }).nullable().optional(),
});
const AddModule = z.object({ title: z.string().min(1).max(120) });

async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new ProjectError(400, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return parsed.data;
}

function wrap(fn: (c: Context) => Promise<Response> | Response) {
  return async (c: Context) => {
    try {
      return await fn(c);
    } catch (err) {
      if (err instanceof ProjectError) return c.json({ error: err.message }, err.status);
      throw err;
    }
  };
}

export function mountProjectRoutes(app: Hono, projects: Projects, store: Store): void {
  const changed = () => broadcast({ type: "projects_changed" });

  app.get("/api/projects", (c) => c.json(projects.list()));
  app.post(
    "/api/projects",
    wrap(async (c) => {
      const p = projects.create(await body(c, Create));
      changed();
      return c.json(p, 201);
    }),
  );
  app.get(
    "/api/projects/:id",
    wrap((c) => c.json(projects.get(c.req.param("id")!))),
  );
  app.patch(
    "/api/projects/:id",
    wrap(async (c) => {
      const p = projects.update(c.req.param("id")!, await body(c, Patch));
      changed();
      return c.json(p);
    }),
  );
  app.delete(
    "/api/projects/:id",
    wrap((c) => {
      const id = c.req.param("id")!;
      projects.remove(id);
      store.clearProject(id);
      changed();
      return c.body(null, 204);
    }),
  );
  app.post(
    "/api/projects/:id/modules",
    wrap(async (c) => {
      const id = c.req.param("id")!;
      const file = projects.addModule(id, (await body(c, AddModule)).title);
      changed();
      return c.json({ file, project: projects.get(id) }, 201);
    }),
  );
  app.delete(
    "/api/projects/:id/modules/:file",
    wrap((c) => {
      const id = c.req.param("id")!;
      projects.removeModule(id, c.req.param("file")!);
      changed();
      return c.json(projects.get(id));
    }),
  );
}

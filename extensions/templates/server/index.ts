// Project templates (ROAD.md M27): research strategies as files, and the steps a project made from
// one goes through. The first template is due diligence on a deal room.
//   GET   /templates                                  the templates there are
//   POST  /projects/:pid/apply {templateId, target, folder, modelRef}   make the project follow a template and run its steps
//   GET   /projects/:pid                              its setup, steps, documents and checklist
//   PATCH /projects/:pid {target?, modelRef?}
//   POST  /projects/:pid/run {from?, only?, items?}   run steps again
//   POST  /projects/:pid/stop
import type { Context } from "hono";
import { z } from "zod";
import { HttpError, parse, withErrors } from "@myllama/extension-api/http";
import { defineExtension } from "@myllama/extension-api/server";
import { Pipelines } from "./pipeline.ts";
import { STEPS, TemplateStore } from "./store.ts";
import { copyToProject, listTemplates, projectTemplate } from "./template.ts";

let store: TemplateStore;
let pipelines: Pipelines;

const Apply = z.object({
  templateId: z.string().min(1).max(64),
  target: z.string().max(200),
  folder: z.string().min(1).max(1000),
  modelRef: z.string().min(3).max(200),
});
const Run = z.object({ from: z.enum(STEPS).optional(), only: z.enum(STEPS).optional(), items: z.array(z.string().max(64)).max(60).optional() });

export default defineExtension({
  init(ctx) {
    store = new TemplateStore(ctx.db);
    pipelines = new Pipelines(ctx, store);
  },
  stop: () => {
    // a running pipeline ends with the server; its steps can be run again
  },
  routes(app, ctx) {
    const route = (fn: (c: Context) => Promise<unknown>) => (c: Context) => withErrors<null>(async (c) => c.json(await fn(c)))(c, null);
    const project = (c: Context) => {
      const pid = c.req.param("pid")!;
      if (!ctx.projects.exists(pid)) throw new HttpError(404, "no such project");
      return pid;
    };
    const view = (pid: string) => {
      const setup = store.setup(pid);
      if (!setup) return { setup: null };
      let template = null;
      let error: string | null = null;
      try {
        template = projectTemplate(ctx.home, pid).template;
      } catch (err) {
        error = `template.yaml: ${(err as Error).message}`;
      }
      return { setup, template, error, documents: store.documents(pid), checklist: store.checklist(pid), running: pipelines.isRunning(pid) };
    };

    app.get(
      "/templates",
      route(async () => ({ templates: listTemplates(ctx.home) })),
    );
    app.post(
      "/projects/:pid/apply",
      route(async (c) => {
        const pid = project(c);
        const b = await parse(c, Apply);
        const t = listTemplates(ctx.home).find((x) => x.id === b.templateId);
        if (!t || t.error) throw new HttpError(400, t?.error ?? "no such template");
        copyToProject(t, ctx.home, pid);
        store.create({ projectId: pid, templateId: t.id, target: b.target.trim(), folder: b.folder.trim(), modelRef: b.modelRef });
        pipelines.start(pid);
        return view(pid);
      }),
    );
    app.get(
      "/projects/:pid",
      route(async (c) => view(project(c))),
    );
    app.patch(
      "/projects/:pid",
      route(async (c) => {
        const pid = project(c);
        const b = await parse(c, z.object({ target: z.string().max(200).optional(), modelRef: z.string().min(3).max(200).optional() }));
        if (!store.update(pid, b)) throw new HttpError(404, "this project doesn't follow a template");
        return view(pid);
      }),
    );
    app.post(
      "/projects/:pid/run",
      route(async (c) => {
        const pid = project(c);
        if (!store.setup(pid)) throw new HttpError(404, "this project doesn't follow a template");
        const b = await parse(c, Run);
        try {
          pipelines.start(pid, b);
        } catch (err) {
          throw new HttpError(409, (err as Error).message);
        }
        return view(pid);
      }),
    );
    app.post(
      "/projects/:pid/stop",
      route(async (c) => ({ stopped: pipelines.stop(project(c)) })),
    );
  },
});

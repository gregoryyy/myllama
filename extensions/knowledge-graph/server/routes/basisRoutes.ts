// What deep research in a project starts from (ROAD.md M17), under /api/ext/knowledge-graph:
//   GET  /projects/:pid/basis  ·  PUT /projects/:pid/basis { selection }  a project's default
//   POST /basis/preview { question, projectId?, selection? }  what a question would start from
import type { GraphChoice } from "@myllama/core";
import { HttpError, parse } from "@myllama/extension-api/http";
import type { ExtensionContext, GraphBasis } from "@myllama/extension-api/server";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { projectFile, readProjectSelection, Selection, writeProjectSelection } from "../basis.ts";
import type { Graphs } from "../graphs.ts";
import { route } from "./kit.ts";

interface Deps {
  ctx: Pick<ExtensionContext, "home" | "projects">;
  graphs: Pick<Graphs, "get">;
  /** the graph part a research question starts from */
  basisFor: (question: string, projectId: string | null, choice: GraphChoice) => GraphBasis | null;
}

export function mountBasisRoutes(app: Hono, d: Deps): void {
  const { ctx, graphs, basisFor } = d;
  const project = (c: Context) => {
    const pid = c.req.param("pid")!;
    if (!ctx.projects.exists(pid)) throw new HttpError(404, "no such project");
    return pid;
  };
  app.get(
    "/projects/:pid/basis",
    route(async (c) => {
      const pid = project(c);
      return { selection: readProjectSelection(ctx.home, pid), file: projectFile(pid) };
    }),
  );
  app.put(
    "/projects/:pid/basis",
    route(async (c) => {
      const pid = project(c);
      const { selection } = await parse(c, z.object({ selection: Selection }));
      if (selection.graph && !graphs.get(selection.graph)) throw new HttpError(400, `no graph "${selection.graph}"`);
      return { selection: writeProjectSelection(ctx.home, pid, selection), file: projectFile(pid) };
    }),
  );
  // what a question would start from, with a project's default or a selection being edited
  app.post(
    "/basis/preview",
    route(async (c) => {
      const b = await parse(
        c,
        z.object({ question: z.string().min(1).max(4000), projectId: z.string().max(80).nullable().optional(), selection: Selection.optional() }),
      );
      if (b.projectId && !ctx.projects.exists(b.projectId)) throw new HttpError(404, "no such project");
      return { basis: basisFor(b.question, b.projectId ?? null, b.selection ?? "default") };
    }),
  );
}

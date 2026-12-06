// What the route files share: a handler whose result is sent as JSON, the graph (and snapshot) a
// request is about, the check that no extraction is running, and the event that tells the browser.
import { HttpError, withErrors } from "@myllama/extension-api/http";
import type { ExtensionContext } from "@myllama/extension-api/server";
import type { Context } from "hono";
import type { Graphs } from "../graphs.ts";
import type { ExtractionRuns } from "../job.ts";

// a handler whose result is sent as JSON (HttpErrors as JSON errors)
export const route = (fn: (c: Context) => Promise<unknown>) => (c: Context) => withErrors<null>(async (c) => c.json(await fn(c)))(c, null);

/** The request helpers, bound to the extension's graphs and extraction runs. */
export function requestKit(graphs: Graphs, runs: Pick<ExtractionRuns, "running" | "status">, ctx: Pick<ExtensionContext, "broadcast">) {
  /** the graph (and snapshot) a request is about; `write`: refuse a snapshot */
  const pick = (c: Context, write = false) => {
    const id = c.req.query("graph") || graphs.defaultId();
    const info = graphs.get(id);
    if (!info) throw new HttpError(404, "no such graph");
    const sid = c.req.query("snapshot") || null;
    const snap = sid ? (info.snapshots.find((x) => x.id === sid) ?? null) : null;
    if (sid && !snap) throw new HttpError(404, "no such snapshot");
    if (write && snap) throw new HttpError(409, "a snapshot can't be changed; switch to the graph itself");
    return { id, info, snap, store: graphs.store(id, sid) };
  };
  const idle = (graph?: string) => {
    if (runs.running() && (!graph || runs.status().graph === graph)) throw new HttpError(409, "wait until the extraction has finished, or stop it");
  };
  const changed = () => ctx.broadcast({ type: "graph_changed" });
  return { pick, idle, changed };
}

export type RequestKit = ReturnType<typeof requestKit>;

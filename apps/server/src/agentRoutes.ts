// Agent mode helpers (DESIGN.md §3.5): check a working folder, pick one with the macOS folder dialog,
// and the folders used recently.
import { execFile } from "node:child_process";
import type { Hono } from "hono";
import type { AgentSettings } from "@myllama/core";
import { agentFolder, HttpError } from "./chat.ts";
import type { Store } from "./db.ts";

export function mountAgentRoutes(app: Hono, store: Store) {
  app.post("/api/agent/folder", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { path?: string } | null;
    try {
      return c.json({ cwd: agentFolder(body?.path ?? "") });
    } catch (err) {
      return c.json({ error: (err as Error).message }, err instanceof HttpError ? 400 : 500);
    }
  });

  /** The native "Choose folder" dialog (macOS); null when cancelled. */
  app.post("/api/agent/choose", async (c) => {
    if (process.platform !== "darwin") return c.json({ error: "type the folder's path" }, 400);
    const path = await new Promise<string | null>((resolve) =>
      execFile(
        "osascript",
        ["-e", 'POSIX path of (choose folder with prompt "Folder for the agent to work in")'],
        { timeout: 5 * 60_000 },
        (err, out) => resolve(err ? null : out.trim().replace(/\/$/, "") || null),
      ),
    );
    if (!path) return c.json({ cwd: null });
    try {
      return c.json({ cwd: agentFolder(path) });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.get("/api/agent/recent", (c) => {
    const rows = store.db.prepare("SELECT agent FROM conversations WHERE agent IS NOT NULL AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 100").all() as Array<{ agent: string }>;
    const seen: string[] = [];
    for (const r of rows) {
      try {
        const a = JSON.parse(r.agent) as AgentSettings;
        if (a.cwd && !seen.includes(a.cwd)) seen.push(a.cwd);
      } catch {
        /* skip */
      }
      if (seen.length >= 8) break;
    }
    return c.json(seen);
  });
}

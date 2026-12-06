// Agent mode helpers (DESIGN.md §1.5): check a working folder, pick one with the macOS folder dialog,
// and the folders used recently.
import { execFile } from "node:child_process";
import type { Hono } from "hono";
import type { AgentSettings } from "@myllama/core";
import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import { HttpError, parse } from "../chat/http.ts";
import type { Store } from "@myllama/store/db";
import { z } from "zod";

/** A working folder for agent mode: an existing folder, by absolute path (~ allowed), not / or your home itself. */
export function agentFolder(path: string): string {
  const abs = resolvePath(path.trim().startsWith("~") ? join(homedir(), path.trim().slice(1)) : path.trim());
  let real: string;
  try {
    real = realpathSync(abs);
  } catch {
    throw new HttpError(400, `${path} doesn't exist`);
  }
  if (!statSync(real).isDirectory()) throw new HttpError(400, `${path} isn't a folder`);
  if (real === "/" || real === realpathSync(homedir())) throw new HttpError(400, "pick a project folder, not / or your whole home folder");
  return real;
}

export function mountAgentRoutes(app: Hono, store: Store) {
  app.post("/api/agent/folder", async (c) => {
    const body = await parse(c, z.object({ path: z.string().max(4000) }).nullable());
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
      execFile("osascript", ["-e", 'POSIX path of (choose folder with prompt "Folder for the agent to work in")'], { timeout: 5 * 60_000 }, (err, out) =>
        resolve(err ? null : out.trim().replace(/\/$/, "") || null),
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
    const rows = store.db
      .prepare("SELECT agent FROM conversations WHERE agent IS NOT NULL AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 100")
      .all() as Array<{ agent: string }>;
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

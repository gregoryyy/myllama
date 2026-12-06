// MCP servers API (Settings → MCP, the composer's Tools menu, @ and / in the composer).
//   POST /api/mcp/:name/resources/attach  {uri}             → an upload to attach (M32)
//   POST /api/mcp/:name/prompts/:prompt   {arguments}       → the prompt's text for the composer (M32)
import type { Hono } from "hono";
import type { McpStatus, ToolPolicy, UploadInfo } from "@myllama/core";
import { parseDesktopConfig, type Mcp } from "../mcp.ts";
import { OAUTH_CALLBACK_PATH, takeState } from "../mcpAuth.ts";

const page = (title: string, text: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:15px system-ui;margin:3rem;max-width:36rem"><h1 style="font-size:1.3rem">${title}</h1><p>${text}</p></body>`;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

const EXT: Record<string, string> = {
  "text/markdown": ".md",
  "text/plain": ".txt",
  "application/json": ".json",
  "text/csv": ".csv",
  "text/html": ".html",
  "application/pdf": ".pdf",
  "image/png": ".png",
  "image/jpeg": ".jpg",
};

/** A file name for a resource: its name, with an extension its type implies. */
export function resourceFileName(name: string, mimeType: string): string {
  const base =
    name
      .replace(/[^\w .()-]+/g, "-")
      .replace(/^[^\w]+/, "")
      .slice(0, 80) || "resource";
  const ext = EXT[mimeType.split(";")[0]!.trim()] ?? (mimeType.startsWith("text/") ? ".txt" : "");
  return /\.[a-z0-9]{1,5}$/i.test(base) ? base : `${base}${ext}`;
}

export function mountMcpRoutes(
  app: Hono,
  deps: { mcp: Mcp; policies: () => Record<string, ToolPolicy>; uploads: { add(name: string, data: Uint8Array, mime?: string): UploadInfo } },
) {
  const { mcp } = deps;
  const status = (): McpStatus => mcp.list(deps.policies());

  app.get("/api/mcp", (c) => c.json(status()));

  app.post("/api/mcp/reload", async (c) => {
    await mcp.load();
    return c.json(status());
  });

  app.post("/api/mcp/:name/restart", async (c) => {
    if (!(await mcp.restart(c.req.param("name")))) return c.json({ error: "no such server, or its config has an error" }, 404);
    return c.json(status());
  });

  app.put("/api/mcp/:name/enabled", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { enabled?: boolean } | null;
    if (typeof body?.enabled !== "boolean") return c.json({ error: "enabled must be true or false" }, 400);
    try {
      await mcp.setEnabled(c.req.param("name"), body.enabled);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
    return c.json(status());
  });

  /** A resource, read now and stored as an upload, to attach to the next message (@ in the composer). */
  app.post("/api/mcp/:name/resources/attach", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { uri?: unknown } | null;
    if (typeof body?.uri !== "string" || !body.uri) return c.json({ error: "uri is needed" }, 400);
    try {
      const r = await mcp.readResource(c.req.param("name"), body.uri);
      const name = resourceFileName(r.name, r.mimeType);
      const data = r.text !== undefined ? new TextEncoder().encode(r.text) : new Uint8Array(Buffer.from(r.blob ?? "", "base64"));
      return c.json({ ...deps.uploads.add(name, data, r.mimeType), name });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  /** A prompt filled in with its arguments, as text for the composer (/ in the composer). */
  app.post("/api/mcp/:name/prompts/:prompt", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { arguments?: Record<string, unknown> };
    const args = Object.fromEntries(Object.entries(body.arguments ?? {}).filter(([, v]) => typeof v === "string" && v !== "")) as Record<string, string>;
    try {
      return c.json(await mcp.getPrompt(c.req.param("name"), c.req.param("prompt"), args));
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  /** The OAuth provider sends the browser back here (M32): finish signing in, then start the server. */
  app.get(OAUTH_CALLBACK_PATH, async (c) => {
    const state = c.req.query("state") ?? "";
    const server = state ? takeState(state) : null;
    if (!server) return c.html(page("Sign-in failed", "This sign-in link is unknown or has expired. Start again from Settings → MCP."), 400);
    const error = c.req.query("error");
    if (error) return c.html(page("Sign-in failed", `${esc(server)}: ${esc(c.req.query("error_description") ?? error)}`), 400);
    try {
      await mcp.finishSignIn(server, c.req.query("code") ?? "");
      return c.html(page(`Signed in to ${esc(server)}`, "You can close this tab and go back to myllama."));
    } catch (err) {
      return c.html(page("Sign-in failed", `${esc(server)}: ${esc((err as Error).message)}`), 400);
    }
  });

  app.post("/api/mcp/:name/signout", async (c) =>
    (await mcp.signOut(c.req.param("name"))) ? c.json(status()) : c.json({ error: "this server has no sign-in" }, 404),
  );

  /** Add servers from pasted JSON (Claude Desktop's config, or just its mcpServers). */
  app.post("/api/mcp/servers", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { json?: string } | null;
    try {
      const added = await mcp.addServers(parseDesktopConfig(body?.json ?? ""));
      return c.json({ added, status: status() }, 201);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });
}

// MCP servers API (Settings → MCP, the composer's Tools menu).
import type { Hono } from "hono";
import type { McpStatus, ToolPolicy } from "@myllama/core";
import { parseDesktopConfig, type Mcp } from "../mcp.ts";

export function mountMcpRoutes(app: Hono, deps: { mcp: Mcp; policies: () => Record<string, ToolPolicy> }) {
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

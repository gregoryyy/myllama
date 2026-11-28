// myllama's own tools (library, skills, calculator, MCP servers…) offered to an agent provider as an
// in-process MCP server. The agent runs its own tool loop; each call comes back here and the host
// (chat.ts) runs it with the usual approval and UI.
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { HostTools } from "@myllama/core";

export const HOST_SERVER = "myllama";

/** The name the agent sees for a host tool. */
export function hostToolName(name: string): string {
  return `mcp__${HOST_SERVER}__${name}`;
}

export function hostMcpServer(tools: HostTools, newId: () => string): McpServer {
  const server = new McpServer({ name: HOST_SERVER, version: "0.1" });
  // raw JSON schemas (the tools aren't zod-typed), so the low-level handlers are used
  server.server.registerCapabilities({ tools: {} });
  server.server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.defs.map((d) => ({
      name: d.name,
      description: d.description,
      inputSchema: { type: "object" as const, ...(d.parameters as Record<string, unknown>) },
    })),
  }));
  server.server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const name = req.params.name;
    if (!tools.defs.some((d) => d.name === name)) return { content: [{ type: "text" as const, text: `There is no tool named ${name}.` }], isError: true };
    const out = await tools.run({ id: newId(), name, arguments: (req.params.arguments ?? {}) as Record<string, unknown> });
    return { content: [{ type: "text" as const, text: out.content }], isError: !!out.isError };
  });
  return server;
}

/**
 * Serve the host's tools for one answer as a streamable-HTTP MCP server on 127.0.0.1 (a random port
 * and a secret path), for agents that only connect to MCP servers by URL. Close it when the answer ends.
 */
export async function serveHostTools(tools: HostTools, newId: () => string): Promise<{ url: string; close: () => Promise<void> }> {
  const secret = randomBytes(18).toString("base64url");
  const path = `/${secret}/mcp`;
  const readBody = (req: IncomingMessage) =>
    new Promise<unknown>((resolve) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        try {
          resolve(text ? JSON.parse(text) : undefined);
        } catch {
          resolve(undefined);
        }
      });
    });
  const http = createServer(async (req, res) => {
    if (req.url !== path) {
      res.writeHead(404).end();
      return;
    }
    // stateless: a fresh server and transport per request
    const server = hostMcpServer(tools, newId);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.method === "POST" ? await readBody(req) : undefined);
    } catch {
      if (!res.headersSent) res.writeHead(500).end();
    }
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const { port } = http.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}${path}`,
    close: () =>
      new Promise<void>((resolve) => {
        http.closeAllConnections();
        http.close(() => resolve());
      }),
  };
}

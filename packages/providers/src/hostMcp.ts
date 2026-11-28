// myllama's own tools (library, skills, calculator, MCP servers…) offered to an agent provider as an
// in-process MCP server. The agent runs its own tool loop; each call comes back here and the host
// (chat.ts) runs it with the usual approval and UI.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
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

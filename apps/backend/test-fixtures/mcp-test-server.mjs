// A tiny stdio MCP server for tests and for trying the MCP client by hand:
//   mcpServers: { test: { command: node, args: [<path>/mcp-test-server.mjs] } }
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({ name: "myllama-test", version: "1.0.0" });
server.registerTool("add", { description: "Add two numbers", inputSchema: { a: z.number(), b: z.number() } }, async ({ a, b }) => ({
  content: [{ type: "text", text: String(a + b) }],
}));
server.registerTool("echo", { description: "Echo text back, with the server's MY_SECRET env var", inputSchema: { text: z.string() } }, async ({ text }) => ({
  content: [{ type: "text", text: `${text} (secret: ${process.env.MY_SECRET ?? "none"})` }],
}));
server.registerTool("fail", { description: "Always fails" }, async () => ({ content: [{ type: "text", text: "it broke" }], isError: true }));
console.error("myllama-test MCP server ready");
await server.connect(new StdioServerTransport());

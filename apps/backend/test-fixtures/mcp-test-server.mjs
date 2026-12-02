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
// resources and prompts (M32)
server.registerResource("readme", "notes://readme", { title: "Team readme", description: "How the team works", mimeType: "text/markdown" }, async (uri) => ({
  contents: [{ uri: uri.href, mimeType: "text/markdown", text: "# Team readme\n\nStand-up is at 9:30. Deploys happen on Thursdays." }],
}));
server.registerPrompt(
  "review",
  { title: "Review a change", description: "Ask for a careful review of a change", argsSchema: { topic: z.string().describe("what changed"), tone: z.string().optional() } },
  ({ topic, tone }) => ({
    messages: [{ role: "user", content: { type: "text", text: `Please review this change: ${topic}.${tone ? ` Keep it ${tone}.` : ""}` } }],
  }),
);
// sampling (M32): the server asks the client's model for an answer
server.registerTool("ask", { description: "Asks the client's model a question (MCP sampling)", inputSchema: { question: z.string() } }, async ({ question }) => {
  const r = await server.server.createMessage({ messages: [{ role: "user", content: { type: "text", text: question } }], maxTokens: 200, systemPrompt: "Answer in one sentence." });
  return { content: [{ type: "text", text: `the model said: ${r.content.type === "text" ? r.content.text : "(no text)"} [${r.model}]` }] };
});
console.error("myllama-test MCP server ready");
await server.connect(new StdioServerTransport());

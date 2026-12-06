import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { hostMcpServer, serveHostTools } from "./hostMcp.ts";

describe("hostMcpServer", () => {
  it("lists the host's tools with their JSON schemas and runs calls through the host", async () => {
    const ran: Array<{ name: string; args: unknown }> = [];
    const server = hostMcpServer(
      {
        defs: [
          {
            name: "calculator",
            description: "Exact arithmetic",
            parameters: { type: "object", properties: { expression: { type: "string" } }, required: ["expression"] },
          },
        ],
        run: async (c) => (
          ran.push({ name: c.name, args: c.arguments }), c.arguments.expression === "bad" ? { content: "no", isError: true } : { content: "4" }
        ),
      },
      () => "id1",
    );
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const client = new Client({ name: "t", version: "1" });
    await client.connect(b);
    const { tools } = await client.listTools();
    expect(tools).toEqual([
      {
        name: "calculator",
        description: "Exact arithmetic",
        inputSchema: { type: "object", properties: { expression: { type: "string" } }, required: ["expression"] },
      },
    ]);
    expect(await client.callTool({ name: "calculator", arguments: { expression: "2+2" } })).toMatchObject({
      content: [{ type: "text", text: "4" }],
      isError: false,
    });
    expect(await client.callTool({ name: "calculator", arguments: { expression: "bad" } })).toMatchObject({ isError: true });
    expect(await client.callTool({ name: "nope", arguments: {} })).toMatchObject({ isError: true });
    expect(ran).toEqual([
      { name: "calculator", args: { expression: "2+2" } },
      { name: "calculator", args: { expression: "bad" } },
    ]);
    await client.close();
  });
});

describe("serveHostTools", () => {
  it("serves the host's tools over loopback HTTP at a secret path, until closed", async () => {
    const ran: string[] = [];
    const served = await serveHostTools(
      {
        defs: [{ name: "calculator", description: "math", parameters: { type: "object", properties: { expression: { type: "string" } } } }],
        run: async (c) => (ran.push(String(c.arguments.expression)), { content: "4" }),
      },
      () => "id",
    );
    expect(served.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[\w-]{20,}\/mcp$/);
    const client = new Client({ name: "t", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(served.url)));
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["calculator"]);
    expect(await client.callTool({ name: "calculator", arguments: { expression: "2+2" } })).toMatchObject({ content: [{ type: "text", text: "4" }] });
    expect(ran).toEqual(["2+2"]);
    await client.close();
    // anything but the secret path is refused
    expect((await fetch(served.url.replace(/\/[\w-]+\/mcp$/, "/mcp"), { method: "POST" })).status).toBe(404);
    await served.close();
    await expect(fetch(served.url, { method: "POST" })).rejects.toThrow();
  });
});

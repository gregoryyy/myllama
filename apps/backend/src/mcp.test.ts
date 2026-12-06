import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sandboxAvailable } from "@myllama/agents/sandbox";
import { Mcp, mcpSandbox, mcpToolName, parseDesktopConfig, resultText } from "./mcp.ts";

const SERVER = join(import.meta.dirname, "../test-fixtures/mcp-test-server.mjs");
let open: Mcp[] = [];
afterEach(async () => {
  await Promise.all(open.map((m) => m.close()));
  open = [];
});

function setup(yaml: string) {
  const dir = mkdtempSync(join(tmpdir(), "myllama-mcp-"));
  const file = join(dir, "mcp.yaml");
  writeFileSync(file, yaml);
  const mcp = new Mcp({ file, resolve: (ref) => (ref === "${keychain:test}" ? "s3cret" : null) });
  open.push(mcp);
  return { mcp, file };
}

const ctx = { signal: new AbortController().signal } as Parameters<NonNullable<ReturnType<Mcp["tool"]>>["run"]>[1];

describe("Mcp", () => {
  it("starts a stdio server, lists its tools and calls them", async () => {
    const { mcp } = setup(
      `mcpServers:\n  test:\n    command: ${JSON.stringify(process.execPath)}\n    args: [${JSON.stringify(SERVER)}]\n    env: { MY_SECRET: "\${keychain:test}" }\n    policy: auto\n  off:\n    command: nothing\n    enabled: false\n  broken:\n    url: not a url\n`,
    );
    await mcp.load();
    const s = mcp.list({});
    const test = s.servers.find((x) => x.name === "test")!;
    expect(test.status).toBe("ready");
    expect(test.version).toBe("myllama-test 1.0.0");
    expect(test.tools.map((t) => t.fullName)).toEqual(["mcp__test__add", "mcp__test__echo", "mcp__test__fail", "mcp__test__ask"]);
    expect(test.tools[0]!.policy).toBe("auto");
    expect(s.servers.find((x) => x.name === "off")!.status).toBe("off");
    expect(s.servers.find((x) => x.name === "broken")).toMatchObject({ status: "error", error: expect.stringContaining("url") });

    expect(mcp.defs(["mcp:test"]).map((d) => d.name)).toHaveLength(4);
    expect(mcp.defs(["mcp__test__add"])[0]).toMatchObject({ name: "mcp__test__add", parameters: { type: "object", properties: { a: { type: "number" } } } });
    expect(mcp.defs(["mcp:off"])).toEqual([]);
    expect(await mcp.tool("mcp__test__add")!.run({ a: 2, b: 40 }, ctx)).toMatchObject({ content: "42", isError: false });
    expect((await mcp.tool("mcp__test__echo")!.run({ text: "hi" }, ctx)).content).toBe("hi (secret: s3cret)");
    expect(await mcp.tool("mcp__test__fail")!.run({}, ctx)).toMatchObject({ content: "it broke", isError: true });
    expect(test.stderr.join("\n")).toContain("ready");
  }, 30_000);

  it("lists resources and prompts, reads and fills them, and answers a sampling request in the calling chat (M32)", async () => {
    const { mcp } = setup(`mcpServers:\n  test:\n    command: ${JSON.stringify(process.execPath)}\n    args: [${JSON.stringify(SERVER)}]\n`);
    await mcp.load();
    const test = mcp.list({}).servers[0]!;
    expect(test.resources).toEqual([{ uri: "notes://readme", name: "Team readme", description: "How the team works", mimeType: "text/markdown" }]);
    expect(test.prompts).toEqual([
      {
        name: "review",
        title: "Review a change",
        description: "Ask for a careful review of a change",
        arguments: [
          { name: "topic", description: "what changed", required: true },
          { name: "tone", description: undefined, required: false },
        ],
      },
    ]);
    expect(await mcp.readResource("test", "notes://readme")).toMatchObject({
      name: "Team readme",
      mimeType: "text/markdown",
      text: expect.stringContaining("Deploys happen on Thursdays"),
    });
    expect((await mcp.getPrompt("test", "review", { topic: "the login page", tone: "short" })).text).toBe(
      "Please review this change: the login page. Keep it short.",
    );
    await expect(mcp.readResource("nope", "x")).rejects.toThrow(/isn't running/);

    // sampling: the server asks while its tool runs; the chat's sampler answers
    const asked: unknown[] = [];
    const sample = async (req: { server: string; messages: Array<{ role: string; text: string }>; systemPrompt?: string; maxTokens: number }) => {
      asked.push({ server: req.server, messages: req.messages, systemPrompt: req.systemPrompt, maxTokens: req.maxTokens });
      return { text: "Thursday.", model: "ollama:test", stopReason: "endTurn" as const };
    };
    const r = await mcp.tool("mcp__test__ask")!.run({ question: "When do we deploy?" }, { ...ctx, conversationId: "c1", sample });
    expect(r.content).toBe("the model said: Thursday. [ollama:test]");
    expect(asked).toEqual([
      { server: "test", messages: [{ role: "user", text: "When do we deploy?" }], systemPrompt: "Answer in one sentence.", maxTokens: 200 },
    ]);
    // without a chat to answer in, the request fails and the tool reports it
    const lone = await mcp.tool("mcp__test__ask")!.run({ question: "x" }, ctx);
    expect(lone.isError || /only while one of this server's tools runs/.test(lone.content)).toBe(true);
  }, 30_000);

  it("turns servers off and on in mcp.yaml, keeping comments", async () => {
    const { mcp, file } = setup(
      `# my servers\nmcpServers:\n  test:\n    command: ${JSON.stringify(process.execPath)}\n    args: [${JSON.stringify(SERVER)}]\n`,
    );
    await mcp.load();
    await mcp.setEnabled("test", false);
    expect(readFileSync(file, "utf8")).toMatch(/^# my servers[\s\S]*enabled: false/);
    expect(mcp.list({}).servers[0]).toMatchObject({ status: "off", tools: [] });
    await mcp.setEnabled("test", true);
    expect(mcp.list({}).servers[0]!.status).toBe("ready");
  }, 30_000);

  it("reports a missing command and a broken file", async () => {
    const { mcp, file } = setup("mcpServers:\n  gone:\n    command: definitely-not-a-command-xyz\n");
    await mcp.load();
    expect(mcp.list({}).servers[0]).toMatchObject({ status: "error", error: expect.stringMatching(/wasn't found|ENOENT|closed/) });
    writeFileSync(file, "mcpServers: [oops");
    await mcp.load();
    expect(mcp.list({}).error).toMatch(/^mcp\.yaml:/);
  }, 30_000);

  it("adds servers pasted from Claude Desktop's config", async () => {
    const { mcp, file } = setup("");
    const added = await mcp.addServers(parseDesktopConfig(JSON.stringify({ mcpServers: { x: { command: "nothing-here-xyz", args: ["a"] } } })));
    expect(added).toEqual(["x"]);
    expect(readFileSync(file, "utf8")).toContain("command: nothing-here-xyz");
    await expect(mcp.addServers({ x: { command: "y" } })).rejects.toThrow(/exists/);
    expect(() => parseDesktopConfig("nope")).toThrow(/JSON/);
  }, 30_000);
});

describe("MCP helpers", () => {
  it("makes tool names providers accept", () => {
    expect(mcpToolName("my server", "read.file")).toBe("mcp__my_server__read_file");
    const long = mcpToolName("a".repeat(40), "b".repeat(40));
    expect(long.length).toBe(64);
    expect(long).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("turns results into text", () => {
    expect(
      resultText({
        content: [
          { type: "text", text: "a" },
          { type: "image", mimeType: "image/png", data: "x" },
        ],
      }),
    ).toBe("a\n\n[image (image/png) returned; it can't be shown to the model here]");
    expect(resultText({ content: [], structuredContent: { n: 1 } })).toBe('{\n  "n": 1\n}');
    expect(resultText({ content: [{ type: "resource", resource: { uri: "file:///x", text: "hello" } }] })).toContain("hello");
  });
});

describe("MCP servers in the sandbox (M28)", () => {
  it("writes where it works and in the caches, with the network only when asked", () => {
    expect(mcpSandbox({ sandbox: true, cwd: "/srv/x" })).toMatchObject({ network: false, writable: expect.arrayContaining(["/srv/x", "/private/tmp"]) });
    expect(mcpSandbox({ sandbox: { network: true, write: ["/data/out"] } })).toMatchObject({ network: true, writable: expect.arrayContaining(["/data/out"]) });
  });

  it.runIf(sandboxAvailable())(
    "starts and answers inside it, and says so",
    async () => {
      const { mcp } = setup(
        `mcpServers:\n  boxed:\n    command: ${JSON.stringify(process.execPath)}\n    args: [${JSON.stringify(SERVER)}]\n    policy: auto\n    sandbox: true\n`,
      );
      await mcp.load();
      const sv = mcp.list({}).servers[0]!;
      expect(sv).toMatchObject({ status: "ready", sandboxed: { network: false } });
      const add = mcp.tool("mcp__boxed__add")!;
      expect((await add.run({ a: 2, b: 3 }, ctx)).content).toContain("5");
    },
    30_000,
  );
});

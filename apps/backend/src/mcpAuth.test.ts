import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Mcp } from "./mcp.ts";
import { McpOAuth, secretName, takeState } from "./mcpAuth.ts";

// the MCP SDK's example server with its demo OAuth provider (it signs in without a login page)
const sdk = dirname(createRequire(import.meta.url).resolve("@modelcontextprotocol/sdk/client/index.js"));
const EXAMPLE = join(sdk, "../examples/server/simpleStreamableHttp.js");
const MCP_PORT = 3911;
const AUTH_PORT = 3912;
let server: ChildProcess | null = null;
const open: Mcp[] = [];
afterAll(async () => {
  await Promise.all(open.map((m) => m.close()));
  server?.kill();
});

async function startServer(): Promise<void> {
  server = spawn(process.execPath, [EXAMPLE, "--oauth"], {
    env: { ...process.env, MCP_PORT: String(MCP_PORT), MCP_AUTH_PORT: String(AUTH_PORT) },
    stdio: "ignore",
  });
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(`http://localhost:${AUTH_PORT}/.well-known/oauth-authorization-server`).then(
        (r) => r.ok,
        () => false,
      )
    )
      return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("the example server didn't start");
}

describe("OAuth for HTTP MCP servers (M32)", () => {
  it("asks to sign in, finishes the sign-in from the callback, keeps the tokens, and signs out", async () => {
    await startServer();
    const kept = new Map<string, string>();
    const secrets = { get: (n: string) => kept.get(n) ?? null, set: (n: string, v: string) => void kept.set(n, v), delete: (n: string) => void kept.delete(n) };
    const dir = mkdtempSync(join(tmpdir(), "myllama-mcp-oauth-"));
    const file = join(dir, "mcp.yaml");
    writeFileSync(file, `mcpServers:\n  demo:\n    url: http://localhost:${MCP_PORT}/mcp\n`);
    const mcp = new Mcp({ file, resolve: () => null, oauth: { secrets, callback: "http://localhost:7331/api/mcp/oauth/callback" } });
    open.push(mcp);
    await mcp.load();
    const before = mcp.list({}).servers[0]!;
    expect(before).toMatchObject({ status: "error", error: "Sign in to use this server.", signedIn: false });
    expect(before.signIn?.url).toMatch(new RegExp(`^http://localhost:${AUTH_PORT}/authorize\\?`));

    // the browser follows the link; the demo provider sends it straight back with a code
    const back = await fetch(before.signIn!.url, { redirect: "manual" });
    const to = new URL(back.headers.get("location")!);
    expect(to.pathname).toBe("/api/mcp/oauth/callback");
    expect(takeState(to.searchParams.get("state")!)).toBe("demo");
    await mcp.finishSignIn("demo", to.searchParams.get("code")!);
    const after = mcp.list({}).servers[0]!;
    expect(after).toMatchObject({ status: "ready", signedIn: true, signIn: null });
    expect(after.tools.map((t) => t.name)).toContain("greet");
    expect(after.prompts?.map((p) => p.name)).toContain("greeting-template");
    expect(after.resources?.length).toBeGreaterThan(0);
    expect(JSON.parse(kept.get(secretName("demo"))!)).toMatchObject({
      client: { client_id: expect.any(String) },
      tokens: { access_token: expect.any(String) },
    });

    // a state is good once
    expect(takeState(to.searchParams.get("state")!)).toBeNull();
    await mcp.signOut("demo");
    // the tokens are gone; asking to sign in again registers anew
    expect(JSON.parse(kept.get(secretName("demo")) ?? "{}").tokens).toBeUndefined();
    expect(mcp.list({}).servers[0]).toMatchObject({ status: "error", signedIn: false });
  }, 60_000);
});

describe("the sign-in link an MCP server names (M28)", () => {
  it("is shown only when it is a web address", () => {
    const a = new McpOAuth("x", { get: () => null, set: () => undefined, delete: () => undefined } as never, "http://localhost:7331/api/mcp/oauth/callback");
    a.redirectToAuthorization(new URL("javascript:fetch('/api/x')"));
    expect(a.signInUrl).toBeNull();
    a.redirectToAuthorization(new URL("https://auth.example/authorize?x=1"));
    expect(a.signInUrl).toBe("https://auth.example/authorize?x=1");
  });
});

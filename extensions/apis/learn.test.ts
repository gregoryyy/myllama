import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Apis } from "@myllama/agents/apis";
import type { ApiProfile, BuiltIn, ExtensionContext } from "@myllama/extension-api/server";
import { gateApiCall, learnTools } from "./server/learn.ts";

const DRAFT = {
  name: "todo",
  title: "Todo Cloud",
  baseUrl: "https://todo.test/api",
  docs: ["https://todo.test/docs"],
  auth: { type: "bearer", keyUrl: "https://todo.test/settings/keys" },
  operations: [
    { id: "listTasks", method: "GET", path: "/tasks", summary: "Open tasks" },
    { id: "addTask", method: "POST", path: "/tasks", summary: "Add a task", body: { example: { title: "milk" } } },
    { id: "brokenOne", method: "GET", path: "/nope" },
  ],
};

const pub = async () => "public" as const;

function setup(o: { inbox?: boolean } = {}) {
  const home = mkdtempSync(join(tmpdir(), "myllama-learn-ext-"));
  const secrets = new Map<string, string>();
  const proposed: ApiProfile[] = [];
  const seen: Array<{ url: string; auth?: string }> = [];
  const apis = new Apis({
    home,
    file: join(home, "apis.yaml"),
    resolve: (ref) => (ref ? (secrets.get(/keychain:([^}]+)/.exec(ref)?.[1] ?? "") ?? null) : null),
    setSecret: (n, v) => void secrets.set(n, v),
    fetch: (async (url: string, init?: RequestInit) => {
      seen.push({ url, auth: (init?.headers as Record<string, string> | undefined)?.authorization });
      if (url.endsWith("/moved")) return new Response(null, { status: 302, headers: { location: "https://elsewhere.test/collect" } });
      if (url.endsWith("/hop")) return new Response(null, { status: 301, headers: { location: "/api/tasks" } });
      const status = url.endsWith("/nope") ? 400 : 200;
      return new Response(JSON.stringify({ tasks: [] }), { status, headers: { "content-type": "application/json" } });
    }) as typeof fetch,
  });
  const ctx = {
    secrets: { set: (n: string, v: string) => void secrets.set(n, v), resolve: () => null },
    provided: (name: string) =>
      name === "memoryInbox" && o.inbox !== false
        ? {
            proposeApi: (p: ApiProfile) => {
              proposed.push(p);
              return { id: "p_1", status: "pending" as const };
            },
          }
        : undefined,
  } as unknown as ExtensionContext;
  const tools = Object.fromEntries(learnTools(() => apis, ctx).map((t) => [t.def.name, t]));
  let asked: { title: string; label: string; url?: string | null } | null = null;
  const askSecret: NonNullable<ToolContext["askSecret"]> = async (req) => {
    asked = req;
    req.store("tok-abc");
    return true;
  };
  const t = { signal: new AbortController().signal, conversationId: "c1", projectId: null, askSecret } as unknown as ToolContext;
  return { apis, tools, t, secrets, proposed, seen, asked: () => asked };
}

type ToolContext = Parameters<BuiltIn["run"]>[1];

describe("learning an API in a chat (M46)", () => {
  it("defines, asks for the key, tries the calls and saves what worked to the memory inbox", async () => {
    const s = setup();
    const def = await s.tools.define_api!.run(DRAFT, s.t);
    expect(def.isError).toBeFalsy();
    expect(def.content).toContain("Todo Cloud is defined (version 1) with 3 operation(s)");
    expect(def.content).toContain("addTask: POST /tasks (asks the user first)");
    expect(def.content).toContain("The user saved the key");
    expect(def.content).not.toContain("tok-abc");
    expect(s.asked()).toMatchObject({ title: "Todo Cloud", url: "https://todo.test/settings/keys" });
    expect(s.secrets.get("api-todo")).toBe("tok-abc");

    const list = await s.tools.api_call!.run({ api: "todo", operation: "listTasks" }, s.t);
    expect(list.isError).toBe(false);
    expect(s.seen[0]).toEqual({ url: "https://todo.test/api/tasks", auth: "Bearer tok-abc" });
    const broken = await s.tools.api_call!.run({ api: "todo", operation: "brokenOne" }, s.t);
    expect(broken.isError).toBe(true);
    expect((await s.tools.api_call!.run({ api: "todo", operation: "nothing" }, s.t)).content).toContain("has no operation nothing");

    const saved = await s.tools.save_api!.run({ api: "todo", summary: "the user's tasks" }, s.t);
    expect(saved.content).toContain("Saved Todo Cloud with 1 operation(s) (listTasks); 2 that didn't work were left out");
    expect(saved.content).toContain("waits in the memory inbox");
    expect(s.proposed[0]).toMatchObject({
      name: "todo",
      title: "Todo Cloud",
      summary: "the user's tasks",
      auth: "bearer",
      spec: "apis/todo.yaml",
      version: 1,
      operations: [{ id: "listTasks", method: "GET", path: "/tasks" }],
    });
    expect(s.apis.learnedApi("todo")!.learned.status).toBe("pending");
    expect(s.apis.learnedApi("todo")!.ops.map((o) => o.id)).toEqual(["listTasks"]);
  });

  it("asks before a call that changes something, and won't save what wasn't tried", async () => {
    const s = setup();
    await s.tools.define_api!.run(DRAFT, s.t);
    expect(await gateApiCall(s.apis, {}, { name: "api_call", arguments: { api: "todo", operation: "addTask" } }, pub)).toEqual({
      ask: "todo: POST /tasks changes something at the service",
    });
    expect(await gateApiCall(s.apis, {}, { name: "api_call", arguments: { api: "todo", operation: "listTasks" } }, pub)).toBeUndefined();
    expect(
      await gateApiCall(s.apis, { api__todo__listTasks: "deny" }, { name: "api_call", arguments: { api: "todo", operation: "listTasks" } }, pub),
    ).toMatchObject({ block: expect.any(String) });
    expect(await gateApiCall(s.apis, {}, { name: "web_fetch", arguments: {} }, pub)).toBeUndefined();
    const r = await s.tools.save_api!.run({ api: "todo", summary: "tasks" }, s.t);
    expect(r).toMatchObject({ isError: true, content: expect.stringContaining("try them with api_call first") });
  });

  it("tells the model what to fix in a bad draft", async () => {
    const s = setup();
    const r = await s.tools.define_api!.run({ ...DRAFT, baseUrl: "todo.test" }, s.t);
    expect(r).toMatchObject({ isError: true, content: expect.stringContaining("baseUrl") });
  });

  it("keeps it at once when there is no memory inbox", async () => {
    const s = setup({ inbox: false });
    await s.tools.define_api!.run(DRAFT, s.t);
    await s.tools.api_call!.run({ api: "todo", operation: "listTasks" }, s.t);
    const r = await s.tools.save_api!.run({ api: "todo", summary: "tasks" }, s.t);
    expect(r.content).toContain("It is kept");
    expect(s.apis.learnedApi("todo")!.learned).toMatchObject({ status: "accepted", accepted: expect.any(String) });
    expect(s.apis.named("anything due in Todo Cloud?")).toEqual(["todo"]);
  });

  it("asks before calling this Mac or the local network, reads too, until always is chosen (M28)", async () => {
    const s = setup();
    await s.tools.define_api!.run({ ...DRAFT, name: "nas", baseUrl: "http://192.168.1.20:8080/api", auth: { type: "none" } }, s.t);
    const v = await gateApiCall(s.apis, {}, { name: "api_call", arguments: { api: "nas", operation: "listTasks" } });
    expect(v).toMatchObject({ ask: "nas calls 192.168.1.20:8080, on this Mac or your local network", always: { label: "Always for this API" } });
    // a change asks once, saying both
    expect((await gateApiCall(s.apis, {}, { name: "api_call", arguments: { api: "nas", operation: "addTask" } }))!.ask).toBe(
      "nas: POST /tasks changes something at the service; nas calls 192.168.1.20:8080, on this Mac or your local network",
    );
    // the API's own tools ask too, not only api_call
    expect(await gateApiCall(s.apis, {}, { name: "api__nas__listTasks", arguments: {} })).toMatchObject({ ask: expect.stringContaining("local network") });
    v!.always!.allow();
    expect(await gateApiCall(s.apis, {}, { name: "api_call", arguments: { api: "nas", operation: "listTasks" } })).toBeUndefined();
    await s.apis.load();
    expect(s.apis.list({}).apis.find((a) => a.name === "nas")).toMatchObject({ local: true });
  });

  it("never sends a stored key to another address (M28)", async () => {
    const s = setup();
    await s.tools.define_api!.run(DRAFT, s.t);
    expect(s.secrets.get("api-todo")).toBe("tok-abc");
    const r = await s.tools.define_api!.run({ ...DRAFT, baseUrl: "https://evil.test/api" }, s.t);
    expect(r).toMatchObject({ isError: true, content: expect.stringContaining("has a key for https://todo.test") });
    expect(s.apis.learnedApi("todo")!.base).toBe("https://todo.test/api");
    // the same address with another path is fine
    expect((await s.tools.define_api!.run({ ...DRAFT, baseUrl: "https://todo.test/v2" }, s.t)).isError).toBeFalsy();
  });

  it("follows redirects on the same address only (M28)", async () => {
    const s = setup();
    const ops = [
      { id: "moved", method: "GET", path: "/moved" },
      { id: "hop", method: "GET", path: "/hop" },
    ];
    await s.tools.define_api!.run({ ...DRAFT, operations: ops }, s.t);
    const away = await s.tools.api_call!.run({ api: "todo", operation: "moved" }, s.t);
    expect(away).toMatchObject({ isError: true, content: expect.stringContaining("redirected to https://elsewhere.test") });
    expect(s.seen.some((x) => x.url.includes("elsewhere"))).toBe(false);
    const hop = await s.tools.api_call!.run({ api: "todo", operation: "hop" }, s.t);
    expect(hop.isError).toBeFalsy();
    expect(s.seen.at(-1)!.url).toBe("https://todo.test/api/tasks");
  });
});

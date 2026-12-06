import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { readManifest } from "@myllama/extension-api/manifest";
import type { ExtensionContext } from "@myllama/extension-api/server";
import { HookBus } from "@myllama/kernel/hooks";
import { ServiceRegistry } from "@myllama/kernel/services";
import { findTool } from "@myllama/tools/tools";
import { EXTENSIONS_DIR, extensionFeatures, findExtensions } from "./extensions.ts";
import { loadFeatures, type Kernel } from "./feature.ts";

const API = resolve(import.meta.dirname, "../../../../packages/extension-api/src/server.ts");

function pkg(dir: string, name: string, manifest: object | null, server?: string) {
  mkdirSync(join(dir, name, "server"), { recursive: true });
  writeFileSync(join(dir, name, "package.json"), JSON.stringify({ name: `@test/${name}`, ...(manifest ? { myllama: manifest } : {}) }));
  if (server) writeFileSync(join(dir, name, "server", "index.ts"), server);
}

describe("extension manifests", () => {
  it("accepts a manifest and says why one isn't usable", () => {
    expect(readManifest({ myllama: { id: "voice", title: "Voice", api: 1, server: "./server/index.ts" } })).toMatchObject({
      id: "voice",
      optional: true,
      order: 100,
    });
    expect(readManifest({})).toEqual({ error: "no myllama field in package.json" });
    expect(readManifest({ myllama: { id: "Bad Id", title: "x", api: 1 } })).toMatchObject({ error: /lower-case/ });
    expect(readManifest({ myllama: { id: "x", title: "x", api: 99 } })).toMatchObject({ error: /extension API 99/ });
  });
});

describe("extensions", () => {
  it("load from their folder, mount routes under /api/ext/<id>, and can be turned off while running", async () => {
    const dir = mkdtempSync(join(tmpdir(), "myllama-ext-"));
    pkg(
      dir,
      "hello",
      { id: "hello", title: "Hello", api: 1, order: 2, server: "./server/index.ts", web: "./web/index.tsx" },
      `import { defineExtension } from ${JSON.stringify(API)};
       export default defineExtension({
         init(ctx) { ctx.provide("research", { start() {}, subscribe: () => null, steer: () => ctx.id === "hello" }); },
         hooks: () => ({ offer_tools: (s) => void s.want.add("hello_tool") }),
         tools: () => [{ info: { name: "hello_tool", title: "Hello", description: "" }, def: { name: "hello_tool", description: "", parameters: {} }, run: async () => ({ content: "hi", summary: "hi" }) }],
         routes(app) { app.get("/", (c) => c.json({ hello: "world" })); },
       });`,
    );
    pkg(dir, "broken", { id: "broken", title: "Broken", api: 1, order: 1, server: "./server/index.ts" }, `export const nothing = 1;`);
    pkg(dir, "nomanifest", null);
    const found = findExtensions(dir);
    expect(found.map((f) => [f.manifest?.id ?? null, f.error ?? null])).toEqual([
      ["broken", null],
      ["hello", null],
      [null, "no myllama field in package.json"],
    ]);

    const k = { hooks: new HookBus(), services: new ServiceRegistry(), provided: {} } as unknown as Kernel;
    const ctx = (kk: Kernel, id: string) => ({ id, provide: (n: "research", impl: never) => void (kk.provided[n] = impl) }) as unknown as ExtensionContext;
    const app = new Hono();
    const loaded = await loadFeatures(k, app, await extensionFeatures(found, ctx), []);
    const info = (id: string) => loaded.infos().find((i) => i.id === id)!;
    expect(info("broken").error).toMatch(/no default export/);
    expect(info("nomanifest").error).toMatch(/no myllama field/);
    expect(info("hello")).toMatchObject({ active: true, enabled: true, tools: ["hello_tool"], hooks: ["offer_tools"], extension: { web: true, api: 1 } });
    expect(k.provided.research?.steer("n", "t")).toBe(true);
    expect(await (await app.request("/api/ext/hello")).json()).toEqual({ hello: "world" });

    // turned off: routes answer 404, hooks and tools stop at once
    loaded.setDisabled(["hello"]);
    expect(info("hello")).toMatchObject({ active: false, enabled: false });
    expect((await app.request("/api/ext/hello")).status).toBe(404);
    const want = new Set<string>();
    k.hooks.each("offer_tools", { projectId: null, want });
    expect(want.size).toBe(0);
    expect(findTool("hello_tool")).toBeUndefined();
    // and back on, without a restart (it was started)
    loaded.setDisabled([]);
    expect(info("hello").active).toBe(true);
    expect(findTool("hello_tool")?.info.title).toBe("Hello");
    await loaded.stop();
  });

  it("serve public endpoints only at the path they name, and stop them when turned off (M26)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "myllama-ext-"));
    pkg(
      dir,
      "pub",
      { id: "pub", title: "Pub", api: 1, server: "./server/index.ts" },
      `export default { publicPath: "/v9", publicRoutes(app) { app.get("/ping", (c) => c.json({ pong: true })); } };`,
    );
    const k = { hooks: new HookBus(), services: new ServiceRegistry(), provided: {} } as unknown as Kernel;
    const app = new Hono();
    const loaded = await loadFeatures(k, app, await extensionFeatures(findExtensions(dir), (_k, id) => ({ id }) as ExtensionContext), []);
    app.get("/other", (c) => c.text("other"));
    expect(await (await app.request("/v9/ping")).json()).toEqual({ pong: true });
    loaded.setDisabled(["pub"]);
    expect((await app.request("/v9/ping")).status).toBe(404);
    // the check covers its own path only
    expect(await (await app.request("/other")).text()).toBe("other");
  });

  it("aren't started when they're off at start, and say a restart is needed to turn them on", async () => {
    const dir = mkdtempSync(join(tmpdir(), "myllama-ext-"));
    pkg(
      dir,
      "later",
      { id: "later", title: "Later", api: 1, server: "./server/index.ts" },
      `export default { init() { throw new Error("should not start"); } };`,
    );
    const k = { hooks: new HookBus(), services: new ServiceRegistry(), provided: {} } as unknown as Kernel;
    const loaded = await loadFeatures(k, new Hono(), await extensionFeatures(findExtensions(dir), (_k, id) => ({ id }) as ExtensionContext), ["later"]);
    loaded.setDisabled([]);
    expect(loaded.infos()[0]).toMatchObject({ enabled: true, active: false });
  });

  it("use only the extension API, never the apps", () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        if (n === "node_modules") continue;
        const p = join(d, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(n)) files.push(p);
      }
    };
    walk(EXTENSIONS_DIR);
    expect(files.length).toBeGreaterThan(6);
    const bad = files.flatMap((f) =>
      [...readFileSync(f, "utf8").matchAll(/from\s+["']([^"']+)["']/g)]
        .map((m) => m[1]!)
        .filter((spec) => spec.includes("apps/") || spec.startsWith("@myllama/backend") || spec.startsWith("@myllama/frontend") || /^\.\.\/\.\.\//.test(spec))
        .map((spec) => `${f}: ${spec}`),
    );
    expect(bad).toEqual([]);
  });

  it("are the six features M34 moved out, the notebook (M19), the OpenAI endpoint (M26), agent memory, the knowledge graph (M15) and its RDF parsers (M16), the assistant and the calendar (M45)", () => {
    expect(
      findExtensions()
        .map((f) => f.manifest?.id)
        .sort(),
    ).toEqual([
      "agent-memory",
      "apis",
      "assistant",
      "calendar",
      "knowledge-graph",
      "memory",
      "notebook",
      "notes",
      "openai",
      "rdf",
      "research",
      "stars",
      "templates",
      "voice",
    ]);
  });
});

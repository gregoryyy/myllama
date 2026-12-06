import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { findTool } from "@myllama/tools/tools";
import { loadFeatures, type Feature, type Kernel } from "./feature.ts";
import { HookBus } from "@myllama/kernel/hooks";
import { ServiceRegistry } from "@myllama/kernel/services";

const conversation = { id: "c1" } as never;

describe("hook bus", () => {
  it("runs hooks by priority, then in the order they were added", () => {
    const bus = new HookBus();
    const seen: string[] = [];
    bus.on("offer_tools", () => void seen.push("b"), { feature: "b" });
    bus.on("offer_tools", () => void seen.push("a"), { feature: "a", priority: 10 });
    bus.on("offer_tools", () => void seen.push("c"), { feature: "c" });
    bus.each("offer_tools", { projectId: null, want: new Set() });
    expect(seen).toEqual(["a", "b", "c"]);
    expect(bus.describe()).toEqual([{ hook: "offer_tools", features: ["a", "b", "c"] }]);
  });

  it("lets a before_tool hook block a call, and keeps going when a hook fails", async () => {
    const bus = new HookBus();
    bus.on(
      "before_tool",
      () => {
        throw new Error("broken rule");
      },
      { feature: "broken" },
    );
    bus.on("before_tool", ({ call }) => (call.name === "web_fetch" ? { block: "no fetching here" } : undefined), { feature: "rules" });
    expect((await bus.gate("before_tool", { conversation, call: { id: "1", name: "calculator", arguments: {} } })).block).toBeUndefined();
    expect(await bus.gate("before_tool", { conversation, call: { id: "2", name: "web_fetch", arguments: {} } })).toMatchObject({
      block: "no fetching here",
      feature: "rules",
    });
    let ran = 0;
    bus.on("before_compact", () => {
      throw new Error("x");
    });
    bus.on("before_compact", () => void ran++);
    await bus.emit("before_compact", { conversationId: "c" });
    expect(ran).toBe(1);
  });

  it("passes changed arguments and results from hook to hook, and collects asks", async () => {
    const bus = new HookBus();
    const firing = { rule: "r", source: "rules.yaml", event: "before_tool" as const, action: "rewrite" as const, detail: "d", at: "" };
    bus.on("before_tool", ({ call }) => ({ arguments: { ...call.arguments, q: String(call.arguments.q).replace("secret", "x") }, firings: [firing] }));
    bus.on("before_tool", ({ call }) => (call.arguments.q === "a x" ? { ask: "check it" } : undefined));
    const g = await bus.gate("before_tool", { conversation, call: { id: "1", name: "t", arguments: { q: "a secret" } } });
    expect(g).toMatchObject({ arguments: { q: "a x" }, ask: "check it", firings: [firing] });
    bus.on("after_tool", ({ content }) => ({ content: content.replace(/\d{4}/g, "####") }));
    expect((await bus.afterTool({ conversation, call: { id: "1", name: "t", arguments: {} }, content: "pin 1234" })).content).toBe("pin ####");
    bus.on("before_send", ({ messages }) =>
      messages.some((m) => m.content.includes("forbidden")) ? { block: "no" } : { messages: [...messages, { role: "system", content: "note" }] },
    );
    expect((await bus.beforeSend({ conversation, providerId: "p", messages: [{ role: "user", content: "hi" }] })).messages).toHaveLength(2);
    expect((await bus.beforeSend({ conversation, providerId: "p", messages: [{ role: "user", content: "forbidden" }] })).block).toBe("no");
  });

  it("merges context contributions and takes the first privacy map", () => {
    const bus = new HookBus();
    bus.on("context", () => ({ memory: { text: "# Memory", items: [] } }));
    bus.on("context", () => null);
    expect(bus.collect("context", { projectId: null, conversationId: null }).memory?.text).toBe("# Memory");
    expect(bus.first("privacy", { conv: {}, providerId: "x" })).toBeNull();
    const map = {} as never;
    bus.on("privacy", () => null);
    bus.on("privacy", () => map);
    expect(bus.first("privacy", { conv: {}, providerId: "x" })).toBe(map);
  });
});

describe("feature loader", () => {
  it("starts features in order, registers hooks, tools and services, skips optional ones turned off, and mounts routes after all started", async () => {
    const k = { hooks: new HookBus(), services: new ServiceRegistry() } as unknown as Kernel & { log: string[] };
    k.log = [];
    const app = new Hono();
    const a: Feature = {
      id: "a",
      title: "A",
      init: () => void k.log.push("init a"),
      routes: (r) => {
        k.log.push("routes a");
        r.get("/a", (c) => c.text("a"));
      },
      hooks: () => ({ offer_tools: ({ want }) => void want.add("kernel_test_tool") }),
      tools: () => [
        {
          info: { name: "kernel_test_tool", title: "T", description: "" },
          def: { name: "kernel_test_tool", description: "", parameters: {} },
          run: async () => ({ content: "ok", summary: "ok" }),
        },
      ],
      services: () => [{ id: "svc", title: "Svc", kind: "command", status: () => ({ state: "ready" }) }],
    };
    const b: Feature = { id: "b", title: "B", optional: true, init: () => void k.log.push("init b") };
    const c: Feature = { id: "c", title: "C", init: () => void k.log.push("init c"), routes: () => void k.log.push("routes c") };
    const loaded = await loadFeatures(k, app, [a, b, c], ["b"]);
    expect(k.log).toEqual(["init a", "init c", "routes a", "routes c"]);
    const { stop } = loaded;
    expect(loaded.infos().map((i) => [i.id, i.enabled, i.tools, i.services])).toEqual([
      ["a", true, ["kernel_test_tool"], ["svc"]],
      ["b", false, [], []],
      ["c", true, [], []],
    ]);
    expect(findTool("kernel_test_tool")?.info.title).toBe("T");
    const want = new Set<string>();
    k.hooks.each("offer_tools", { projectId: null, want });
    expect(want.has("kernel_test_tool")).toBe(true);
    expect((await k.services.list()).map((s) => [s.id, s.feature, s.state, s.canRestart])).toEqual([["svc", "a", "ready", false]]);
    expect(await (await app.request("/a")).text()).toBe("a");
    await stop();
    await expect(loadFeatures(k, new Hono(), [a, { ...a }], [])).rejects.toThrow(/listed twice/);
  });
});

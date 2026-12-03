// API tools (ROAD.md §2 M18): OpenAPI specs in apis.yaml become tools; with web search on, the model
// can learn a service's API itself (M46, learn.ts). Routes, under /api/ext/apis:
//   GET    /                     the APIs, their operations and state
//   POST   /                     {name, spec, baseUrl?, auth?: {type, name?}, key?}  add or change one
//   PUT    /:name/operations     {operations: [operationId…]}  which become tools
//   PUT    /:name/enabled        {enabled}
//   PUT    /:name/local          {local}  calls to this Mac or the local network run without asking (M28)
//   POST   /:name/reload         load the spec again
//   DELETE /:name
import type { Context } from "hono";
import { z } from "zod";
import { Apis } from "@myllama/agents/apis";
import { HttpError, parse, withErrors } from "@myllama/extension-api/http";
import { defineExtension } from "@myllama/extension-api/server";
import { gateApiCall, LEARN_TOOLS, learnTools } from "./learn.ts";

const SaveBody = z.object({
  name: z.string().min(1).max(32),
  spec: z.string().min(1).max(2000),
  baseUrl: z.string().max(2000).nullable().optional(),
  auth: z.object({ type: z.enum(["none", "bearer", "header", "query"]), name: z.string().max(100).optional() }).optional(),
  key: z.string().max(4000).optional(),
});

let apis: Apis;

export default defineExtension({
  init(ctx) {
    apis = new Apis({
      home: ctx.home,
      resolve: (ref) => ctx.secrets.resolve(ref),
      setSecret: (name, value) => ctx.secrets.set(name, value),
      onChange: () => ctx.broadcast({ type: "apis_changed" }),
    });
    void apis.load().then(() => apis.watch());
    // what you decide in the memory inbox about a learned API (M46)
    ctx.provide("apiProfiles", {
      decided: (name, decision) => {
        if (!apis.learnedApi(name)) return;
        apis.setLearned(name, (l) => {
          if (decision === "rejected") l.status = "rejected";
          else {
            l.status = l.stale.length ? "stale" : "accepted";
            l.accepted ??= new Date().toISOString();
          }
        });
      },
    });
  },
  hooks: (ctx) => ({
    extra_tools: ({ want }) => apis.defs(want),
    tool_impl: ({ name }) => apis.tool(name),
    offer_tools: (s) => {
      // with web search on, the model can learn a service's API (and read its docs)
      if (s.web) for (const t of [...LEARN_TOOLS, "web_fetch"]) s.want.add(t);
      // a message that names a learned API gets its tools
      for (const name of apis.named(s.text ?? "")) s.want.add(`api:${name}`);
    },
    before_tool: ({ call }) => gateApiCall(apis, ctx.config().toolPolicies, call),
  }),
  tools: (ctx) => learnTools(() => apis, ctx),
  stop: () => apis.close(),
  routes(app, ctx) {
    const list = () => apis.list(ctx.config().toolPolicies);
    // each change answers with the new list
    const run = (fn: (c: Context) => Promise<void>) =>
      withErrors<null>(async (c) => {
        await fn(c);
        await apis.load();
        return c.json(list());
      });
    const failsWith = (status: 400 | 404, fn: () => void) => {
      try {
        fn();
      } catch (err) {
        throw new HttpError(status, (err as Error).message);
      }
    };
    app.get("/", (c) => c.json(list()));
    const save = run(async (c) => {
      const b = await parse(c, SaveBody);
      failsWith(400, () => apis.save(b.name, { spec: b.spec, baseUrl: b.baseUrl, auth: b.auth, key: b.key }));
    });
    app.post("/", (c) => save(c, null));
    const choose = run(async (c) => {
      const b = await parse(c, z.object({ operations: z.array(z.string().max(200)).max(1000) }));
      failsWith(404, () => apis.choose(c.req.param("name")!, b.operations));
    });
    app.put("/:name/operations", (c) => choose(c, null));
    const enable = run(async (c) => {
      const b = await parse(c, z.object({ enabled: z.boolean() }));
      failsWith(404, () => apis.setEnabled(c.req.param("name")!, b.enabled));
    });
    app.put("/:name/enabled", (c) => enable(c, null));
    // "Always for this API" (M28): calls to this Mac or the local network without asking; turned off here
    const local = run(async (c) => {
      const b = await parse(c, z.object({ local: z.boolean() }));
      failsWith(404, () => apis.allowLocal(c.req.param("name")!, b.local));
    });
    app.put("/:name/local", (c) => local(c, null));
    const reload = run(async () => undefined);
    app.post("/:name/reload", (c) => reload(c, null));
    const remove = run(async (c) => {
      apis.remove(c.req.param("name")!);
    });
    app.delete("/:name", (c) => remove(c, null));
  },
});

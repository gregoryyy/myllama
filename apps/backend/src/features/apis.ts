// API tools (DESIGN.md §10.1 M18): OpenAPI specs in apis.yaml become tools (see apis.ts).
//   GET    /api/apis                     the APIs, their operations and state
//   POST   /api/apis                     {name, spec, baseUrl?, auth?: {type, name?}, key?}  add or change one
//   PUT    /api/apis/:name/operations    {operations: [operationId…]}  which become tools
//   PUT    /api/apis/:name/enabled       {enabled}
//   POST   /api/apis/:name/reload        load the spec again
//   DELETE /api/apis/:name
import { z } from "zod";
import { Apis } from "@myllama/agents/apis";
import { HttpError, parse, withErrors } from "../chat/http.ts";
import { broadcast } from "@myllama/kernel/events";
import type { Feature } from "../kernel/feature.ts";

const SaveBody = z.object({
  name: z.string().min(1).max(32),
  spec: z.string().min(1).max(2000),
  baseUrl: z.string().max(2000).nullable().optional(),
  auth: z.object({ type: z.enum(["none", "bearer", "header", "query"]), name: z.string().max(100).optional() }).optional(),
  key: z.string().max(4000).optional(),
});

export function apisFeature(): Feature {
  let apis: Apis;
  return {
    id: "apis",
    title: "API tools",
    optional: true,
    init(k) {
      apis = new Apis({
        resolve: (ref) => k.secrets.resolve(ref).value,
        setSecret: (name, value) => k.secrets.set(name, value),
        onChange: () => broadcast({ type: "apis_changed" }),
      });
      void apis.load().then(() => apis.watch());
    },
    hooks: () => ({
      extra_tools: ({ want }) => apis.defs(want),
      tool_impl: ({ name }) => apis.tool(name),
    }),
    stop: () => apis.close(),
    routes(app, k) {
      const list = () => apis.list(k.settings.config.toolPolicies);
      const run = (fn: (c: Parameters<Parameters<typeof withErrors<null>>[0]>[0]) => Promise<void>) =>
        withErrors<null>(async (c) => {
          await fn(c);
          await apis.load();
          return c.json(list());
        });
      app.get("/api/apis", (c) => c.json(list()));
      const save = run(async (c) => {
        const b = await parse(c, SaveBody);
        try {
          apis.save(b.name, { spec: b.spec, baseUrl: b.baseUrl, auth: b.auth, key: b.key });
        } catch (err) {
          throw new HttpError(400, (err as Error).message);
        }
      });
      app.post("/api/apis", (c) => save(c, null));
      const choose = run(async (c) => {
        const b = await parse(c, z.object({ operations: z.array(z.string().max(200)).max(1000) }));
        try {
          apis.choose(c.req.param("name")!, b.operations);
        } catch (err) {
          throw new HttpError(404, (err as Error).message);
        }
      });
      app.put("/api/apis/:name/operations", (c) => choose(c, null));
      const enable = run(async (c) => {
        const b = await parse(c, z.object({ enabled: z.boolean() }));
        try {
          apis.setEnabled(c.req.param("name")!, b.enabled);
        } catch (err) {
          throw new HttpError(404, (err as Error).message);
        }
      });
      app.put("/api/apis/:name/enabled", (c) => enable(c, null));
      const reload = run(async () => undefined);
      app.post("/api/apis/:name/reload", (c) => reload(c, null));
      const remove = run(async (c) => {
        apis.remove(c.req.param("name")!);
      });
      app.delete("/api/apis/:name", (c) => remove(c, null));
    },
  };
}

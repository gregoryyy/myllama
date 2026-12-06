import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Apis, operations } from "./server/apis.ts";
import { draftToSpec, names, readDraft, type ApiDraft } from "./server/learnApi.ts";

const DRAFT = {
  name: "weather",
  title: "Weather Service",
  baseUrl: "https://api.weather.test/v1",
  docs: ["https://weather.test/docs"],
  auth: { type: "header", name: "X-Key", keyUrl: "https://weather.test/keys" },
  operations: [
    {
      id: "forecast",
      method: "GET",
      path: "/forecast",
      summary: "Forecast for a place",
      params: [
        { name: "city", required: true },
        { name: "days", type: "integer" },
      ],
    },
    { id: "station", method: "get", path: "/stations/{id}", params: [{ name: "id", in: "path" }] },
    { id: "report", method: "POST", path: "/reports", body: { description: "an observation", example: { temp: 3 } } },
  ],
};

function setup() {
  const home = mkdtempSync(join(tmpdir(), "myllama-learn-"));
  const secrets = new Map<string, string>();
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  let status = 200;
  const apis = new Apis({
    home,
    file: join(home, "apis.yaml"),
    resolve: (ref) => (ref ? (secrets.get(/keychain:([^}]+)/.exec(ref)?.[1] ?? "") ?? null) : null),
    setSecret: (n, v) => void secrets.set(n, v),
    fetch: (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ ok: true }), { status, headers: { "content-type": "application/json" } });
    }) as typeof fetch,
  });
  return { home, apis, secrets, calls, setStatus: (s: number) => (status = s) };
}

const ctx = { signal: new AbortController().signal } as never;

describe("learning an API (M46)", () => {
  it("checks a draft and says what to fix", () => {
    expect(readDraft(DRAFT)).toHaveProperty("draft");
    const noPathParam = { ...DRAFT, operations: [{ id: "station", method: "GET", path: "/stations/{id}" }] };
    expect(readDraft(noPathParam)).toEqual({ problems: expect.stringContaining("{id}") });
    const twice = { ...DRAFT, operations: [DRAFT.operations[0], DRAFT.operations[0]] };
    expect(readDraft(twice)).toEqual({ problems: expect.stringContaining("used twice") });
    expect(readDraft({ ...DRAFT, name: "Weather API" })).toEqual({ problems: expect.stringContaining("name") });
    expect(readDraft({ ...DRAFT, operations: [{ id: "x", method: "GET", path: "forecast" }] })).toEqual({ problems: expect.stringContaining("starts with /") });
  });

  it("turns a draft into an OpenAPI spec the API tools run", () => {
    const d = (readDraft(DRAFT) as { draft: ApiDraft }).draft;
    const spec = draftToSpec(d, { version: 2, learnedAt: "2026-12-03T10:00:00Z" });
    const ops = operations("weather", spec);
    expect(ops.map((o) => [o.id, o.method, o.path])).toEqual([
      ["forecast", "get", "/forecast"],
      ["station", "get", "/stations/{id}"],
      ["report", "post", "/reports"],
    ]);
    expect(ops[0]!.params).toEqual([
      { name: "city", in: "query", required: true, schema: { type: "string" }, description: undefined },
      { name: "days", in: "query", required: false, schema: { type: "integer" }, description: undefined },
    ]);
    expect(ops[1]!.params[0]).toMatchObject({ name: "id", in: "path", required: true });
    expect(ops[2]!.body).toMatchObject({ required: true, schema: { type: "object", example: { temp: 3 } } });
  });

  it("finds a service named in a message, as whole words", () => {
    const a = { name: "open-meteo", title: "Open-Meteo" };
    expect(names("What will the weather be in Lyon? Use Open-Meteo.", a)).toBe(true);
    expect(names("ask open meteo for tomorrow", a)).toBe(true);
    expect(names("the openmeteorology society", a)).toBe(false);
  });

  it("keeps a learned API with its spec file, tests its calls and marks it stale when the API changed", async () => {
    const { home, apis, secrets, calls, setStatus } = setup();
    const d = (readDraft(DRAFT) as { draft: ApiDraft }).draft;
    expect(await apis.learn(d, { conversationId: "c1" })).toEqual({ version: 1 });
    expect(readFileSync(join(home, "apis", "weather.yaml"), "utf8")).toContain("openapi: 3.0.3");
    const yaml = readFileSync(join(home, "apis.yaml"), "utf8");
    expect(yaml).toContain("spec: apis/weather.yaml");
    expect(yaml).toMatch(/secret: "?\$\{keychain:api-weather\}"?/);
    expect(apis.keyMissing("weather")).toBe(true);
    secrets.set("api-weather", "k-123");
    expect(apis.keyMissing("weather")).toBe(false);

    const learned = apis.learnedApi("weather")!;
    expect(learned).toMatchObject({
      title: "Weather Service",
      status: "ready",
      learned: { status: "draft", version: 1, conversationId: "c1", docs: ["https://weather.test/docs"] },
    });
    const forecast = apis.tool(learned.ops[0]!.tool)!;
    const r = await forecast.run({ city: "Lyon" }, ctx);
    expect(r.isError).toBe(false);
    expect(calls[0]!.url).toBe("https://api.weather.test/v1/forecast?city=Lyon");
    expect((calls[0]!.init!.headers as Record<string, string>)["X-Key"]).toBe("k-123");
    expect(apis.learnedApi("weather")!.learned.tested.forecast).toMatchObject({ status: 200 });

    // not offered in other chats until accepted
    expect(apis.named("weather in Lyon from the Weather Service")).toEqual([]);
    apis.setLearned("weather", (l) => {
      l.status = "accepted";
      l.accepted = "2026-12-03T10:00:00Z";
    });
    await apis.load();
    expect(apis.named("weather in Lyon from the Weather Service")).toEqual(["weather"]);

    // the operation is gone: stale, and the model is told to read the docs again
    setStatus(404);
    const gone = await apis.tool(learned.ops[0]!.tool)!.run({ city: "Lyon" }, ctx);
    expect(gone.content).toContain("suggests the API changed");
    expect(gone.content).toContain("https://weather.test/docs");
    expect(apis.learnedApi("weather")!.learned).toMatchObject({ status: "stale", stale: ["forecast"] });
    expect(apis.list({}).apis[0]).toMatchObject({
      learned: { status: "stale" },
      operations: [{ id: "forecast", stale: true }, { stale: false }, { stale: false }],
    });

    // learned again: version 2, the old spec kept in the history, still offered elsewhere meanwhile
    expect(await apis.learn(d, { conversationId: "c2" })).toEqual({ version: 2 });
    expect(existsSync(join(home, "apis", "history", "weather.v1.yaml"))).toBe(true);
    expect(apis.learnedApi("weather")!.learned).toMatchObject({ status: "pending", version: 2, accepted: "2026-12-03T10:00:00Z", stale: [], tested: {} });
    expect(apis.named("the Weather Service")).toEqual(["weather"]);
  });

  it("won't replace an API added by hand, and saving a key keeps its header name", async () => {
    const { apis, home } = setup();
    const d = (readDraft(DRAFT) as { draft: ApiDraft }).draft;
    await apis.learn(d, { conversationId: null });
    apis.save("weather", { spec: "apis/weather.yaml", auth: { type: "header" }, key: "k" });
    expect(readFileSync(join(home, "apis.yaml"), "utf8")).toContain("name: X-Key");
    apis.save("notes", { spec: "notes.json" });
    await apis.load();
    await expect(apis.learn({ ...d, name: "notes" }, { conversationId: null })).rejects.toThrow(/added by hand/);
  });
});

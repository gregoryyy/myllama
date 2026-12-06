import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Apis, buildRequest, operationDef, operations } from "./server/apis.ts";

const SPEC = {
  openapi: "3.0.3",
  info: { title: "Notes API" },
  servers: [{ url: "http://localhost:9999/v1" }],
  paths: {
    "/notes": {
      get: { operationId: "listNotes", summary: "List notes", parameters: [{ $ref: "#/components/parameters/Limit" }] },
      post: {
        operationId: "addNote",
        summary: "Add a note",
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/Note" } } } },
      },
    },
    "/notes/{id}": {
      parameters: [{ name: "id", in: "path", schema: { type: "string" } }],
      delete: { summary: "Delete a note" },
    },
  },
  components: {
    parameters: { Limit: { name: "limit", in: "query", schema: { type: "integer" }, description: "at most this many" } },
    schemas: { Note: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
  },
};

describe("API tools", () => {
  it("turns an OpenAPI spec's operations into tools, following $refs", () => {
    const ops = operations("notes", SPEC);
    expect(ops.map((o) => [o.tool, o.method, o.path])).toEqual([
      ["api__notes__listNotes", "get", "/notes"],
      ["api__notes__addNote", "post", "/notes"],
      ["api__notes__delete_notes_by_id", "delete", "/notes/{id}"],
    ]);
    const def = operationDef("notes", ops[1]!);
    expect(def.parameters).toEqual({
      type: "object",
      properties: { body: { type: "object", properties: { text: { type: "string" } }, required: ["text"], description: "the JSON request body" } },
      required: ["body"],
    });
    expect(operationDef("notes", ops[0]!).parameters).toMatchObject({ properties: { limit: { type: "integer", description: "at most this many" } } });
    expect(def.description).toBe("Add a note (API “notes”: POST /notes)");
  });

  it("builds requests with path and query parameters, a JSON body and each kind of key", () => {
    const [list, add, del] = operations("notes", SPEC);
    const r1 = buildRequest("http://h/v1", list!, { limit: 5 }, { type: "query", name: "key", value: "k1" });
    expect(r1.url).toBe("http://h/v1/notes?limit=5&key=k1");
    const r2 = buildRequest("http://h/v1/", add!, { body: { text: "hi" } }, { type: "bearer", value: "t" });
    expect(r2.init).toMatchObject({ method: "POST", body: '{"text":"hi"}', headers: { authorization: "Bearer t", "content-type": "application/json" } });
    const r3 = buildRequest("http://h/v1", del!, { id: "a b" }, { type: "header", name: "X-Key", value: "s" });
    expect(r3.url).toBe("http://h/v1/notes/a%20b");
    expect((r3.init.headers as Record<string, string>)["X-Key"]).toBe("s");
    expect(() => buildRequest("http://h", del!, {}, { type: "none", value: null })).toThrow(/id is needed/);
    expect(() => buildRequest("http://h", list!, {}, { type: "bearer", value: null })).toThrow(/key isn't set/);
  });

  it("loads APIs from apis.yaml, offers the chosen operations and calls them", async () => {
    const dir = mkdtempSync(join(tmpdir(), "myllama-apis-"));
    writeFileSync(join(dir, "notes.json"), JSON.stringify(SPEC));
    const file = join(dir, "apis.yaml");
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const secrets = new Map<string, string>();
    const apis = new Apis({
      file,
      resolve: (ref) => (ref ? (secrets.get(/keychain:([^}]+)/.exec(ref)?.[1] ?? "") ?? null) : null),
      setSecret: (n, v) => void secrets.set(n, v),
      fetch: (async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        return new Response(JSON.stringify([{ id: "1", text: "milk" }]), { status: 200, headers: { "content-type": "application/json" } });
      }) as typeof fetch,
    });
    apis.save("notes", { spec: join(dir, "notes.json"), auth: { type: "bearer" }, key: "sekret" });
    expect(readFileSync(file, "utf8")).toMatch(/^ {2}notes:\n {4}spec: .*\n {4}auth:\n {6}type: bearer\n {6}secret: "?\$\{keychain:api-notes\}"?$/m);
    expect(readFileSync(file, "utf8")).not.toContain("sekret");
    await apis.load();
    const view = apis.list({}).apis[0]!;
    expect(view).toMatchObject({ name: "notes", title: "Notes API", status: "ready", keySet: true, baseUrl: "http://localhost:9999/v1" });
    expect(view.operations.map((o) => o.policy)).toEqual(["auto", "ask", "ask"]);
    expect(apis.defs(["api:notes"]).map((d) => d.name)).toHaveLength(3);
    apis.choose("notes", ["listNotes"]);
    await apis.load();
    expect(apis.defs(["api:notes"]).map((d) => d.name)).toEqual(["api__notes__listNotes"]);
    expect(apis.tool("api__notes__addNote")).toBeUndefined();
    const tool = apis.tool("api__notes__listNotes")!;
    expect(tool.defaultPolicy).toBe("auto");
    const out = await tool.run({ limit: 2 }, { signal: AbortSignal.timeout(1000) } as never);
    expect(out.content).toContain('"text": "milk"');
    expect(out.summary).toBe("notes · GET /notes → 200");
    expect(calls[0]!.url).toBe("http://localhost:9999/v1/notes?limit=2");
    expect((calls[0]!.init!.headers as Record<string, string>).authorization).toBe("Bearer sekret");
    apis.remove("notes");
    await apis.load();
    expect(apis.list({}).apis).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import { OllamaAdmin, parameterLines, parseModelfile } from "./ollamaAdmin.ts";

describe("parseModelfile", () => {
  it("turns a Modelfile into the structured create request", () => {
    const p = parseModelfile(`# a comment
FROM llama3.2:3b
PARAMETER num_ctx 16384
PARAMETER temperature 0.4
PARAMETER stop "<|eot_id|>"
PARAMETER stop "<|end|>"
SYSTEM """You are terse.
Answer in German."""
MESSAGE user Hi
MESSAGE assistant "Hallo!"`);
    expect(p.errors).toEqual([]);
    expect(p.from).toBe("llama3.2:3b");
    expect(p.parameters).toEqual({ num_ctx: 16384, temperature: 0.4, stop: ["<|eot_id|>", "<|end|>"] });
    expect(p.system).toBe("You are terse.\nAnswer in German.");
    expect(p.messages).toEqual([
      { role: "user", content: "Hi" },
      { role: "assistant", content: "Hallo!" },
    ]);
  });
  it("reports what it can't use", () => {
    expect(parseModelfile("PARAMETER num_ctx").errors).toEqual(["line 1: PARAMETER needs a name and a value", "FROM is required (the model to start from)"]);
    expect(parseModelfile("FROM x\nFOO bar").errors).toEqual(["line 2: unknown instruction FOO"]);
  });
  it("reads /api/show parameters", () => {
    expect(parameterLines('num_ctx                        8192\nstop                           "<|eot_id|>"')).toEqual([
      "PARAMETER num_ctx 8192",
      'PARAMETER stop "<|eot_id|>"',
    ]);
  });
});

describe("OllamaAdmin pull", () => {
  it("sums layer progress and finishes the job", async () => {
    const lines = [
      { status: "pulling manifest" },
      { status: "pulling a", digest: "a", total: 100, completed: 50 },
      { status: "pulling b", digest: "b", total: 300, completed: 300 },
      { status: "pulling a", digest: "a", total: 100, completed: 100 },
      { status: "success" },
    ];
    const fetchImpl = (async () =>
      new Response(new Blob([`${lines.map((l) => JSON.stringify(l)).join("\n")}\n`]).stream(), { status: 200 })) as unknown as typeof fetch;
    let changed = 0;
    const admin = new OllamaAdmin(
      () => "http://ollama",
      () => changed++,
      fetchImpl,
    );
    const job = admin.pull("x:1");
    for (let i = 0; i < 50 && admin.pulls()[0]!.status === "running"; i++) await new Promise((r) => setTimeout(r, 5));
    const done = admin.pulls().find((j) => j.id === job.id)!;
    expect(done).toMatchObject({ status: "done", total: 400, completed: 400 });
    expect(changed).toBe(1);
  });
  it("reports Ollama errors", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ error: "pull model manifest: file does not exist" }), { status: 404 })) as unknown as typeof fetch;
    const admin = new OllamaAdmin(
      () => "http://ollama",
      () => undefined,
      fetchImpl,
    );
    admin.pull("nope:1");
    for (let i = 0; i < 50 && admin.pulls()[0]!.status === "running"; i++) await new Promise((r) => setTimeout(r, 5));
    expect(admin.pulls()[0]).toMatchObject({ status: "error", error: "pull model manifest: file does not exist" });
  });
});

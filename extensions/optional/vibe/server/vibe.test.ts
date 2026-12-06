import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ChatEvent, ChatRequest } from "@myllama/core";
import { serveAgentSocket, VibeProvider, type VibeRun } from "./vibe.ts";

async function collect(gen: AsyncIterable<ChatEvent>): Promise<ChatEvent[]> {
  const out: ChatEvent[] = [];
  for await (const e of gen) out.push(e);
  return out;
}

interface Call {
  args: string[];
  cwd: string;
  env: Record<string, string>;
  prompt: string;
  system: string;
}

/** A fake `vibe`: records the call and writes the export a run would. */
function fakeVibe(reply: (c: Call, n: number) => { code: number; stdout: string; export?: Record<string, unknown> }) {
  const calls: Call[] = [];
  const run = async (_bin: string, args: string[], opts: { cwd: string; env: Record<string, string> }): Promise<VibeRun> => {
    const arg = (k: string) => args[args.indexOf(k) + 1]!;
    const { readFileSync } = await import("node:fs");
    const c: Call = {
      args,
      cwd: opts.cwd,
      env: opts.env,
      prompt: args.includes("--prompt-file") ? readFileSync(arg("--prompt-file"), "utf8") : "",
      system: args.includes("--system-prompt-file") ? readFileSync(arg("--system-prompt-file"), "utf8") : "",
    };
    calls.push(c);
    const r = reply(c, calls.length - 1);
    if (r.export && args.includes("--output-dir")) {
      mkdirSync(arg("--output-dir"), { recursive: true });
      writeFileSync(join(arg("--output-dir"), "export.json"), JSON.stringify(r.export));
    }
    return { code: r.code, stdout: r.stdout, stderr: "" };
  };
  return { calls, run };
}

const base = (extra: Partial<ChatRequest> = {}): ChatRequest => ({
  model: "default",
  messages: [
    { role: "system", content: "Answer in German." },
    { role: "user", content: "Hi" },
    { role: "assistant", content: "Hallo!" },
    { role: "user", content: "Wie geht's?" },
  ],
  ...extra,
});

describe("Mistral Vibe", () => {
  const cwd = mkdtempSync(join(tmpdir(), "myllama-vibe-test-"));

  it("runs a chat headless with its tools off and reads the run's export", async () => {
    process.env.MISTRAL_API_KEY = "should-not-leak";
    const v = fakeVibe(() => ({
      code: 0,
      stdout: "Gut, danke!\n",
      export: { session_id: "s-1", outcome: "finished", usage: { prompt_tokens: 900, completion_tokens: 12, total_tokens: 912 }, steps: 1 },
    }));
    const p = new VibeProvider({ executable: "/bin/vibe", cwd, run: v.run, models: ["mistral-medium-3.5"] });
    expect((await p.listModels()).map((m) => m.ref)).toEqual(["vibe:default", "vibe:mistral-medium-3.5"]);
    const evs = await collect(p.chat(base({ effort: "high" }), new AbortController().signal));
    const c = v.calls[0]!;
    expect(c.args).toEqual(expect.arrayContaining(["--output", "text", "--disabled-tools", "*", "--thinking", "high"]));
    expect(c.args).not.toContain("--model");
    expect(c.cwd).toBe(cwd);
    expect(c.env.MISTRAL_API_KEY).toBeUndefined();
    expect(c.system).toMatch(/myllama[\s\S]*Answer in German\./);
    expect(c.prompt).toMatch(/<assistant>\nHallo!\n<\/assistant>[\s\S]*Wie geht's\?$/);
    expect(
      evs
        .filter((e) => e.type === "text_delta")
        .map((e) => (e as { text: string }).text)
        .join(""),
    ).toBe("Gut, danke!");
    expect(evs.find((e) => e.type === "usage")).toMatchObject({ usage: { inputTokens: 900, outputTokens: 12, contextTokens: 900 } });
    expect(evs.find((e) => e.type === "provider_state")).toEqual({ type: "provider_state", state: { sessionId: "s-1", model: "default", turns: 1 } });
    expect(evs.at(-1)).toEqual({ type: "done", stopReason: "end" });
    delete process.env.MISTRAL_API_KEY;
  });

  it("continues its session with only the new message, and starts over when it can't", async () => {
    const v = fakeVibe((_c, n) =>
      n === 0
        ? { code: 1, stdout: "" }
        : { code: 0, stdout: "ok", export: { session_id: "s-new", outcome: "finished", usage: { prompt_tokens: 5, completion_tokens: 1 } } },
    );
    const p = new VibeProvider({ executable: "/bin/vibe", cwd, run: v.run });
    const evs = await collect(
      p.chat(base({ model: "mistral-medium-3.5", resume: { sessionId: "s-old", model: "mistral-medium-3.5", turns: 2 } }), new AbortController().signal),
    );
    expect(v.calls[0]!.args).toEqual(expect.arrayContaining(["--resume", "s-old"]));
    expect(v.calls[0]!.args).not.toContain("--model"); // fixed when the session started
    expect(v.calls[0]!.prompt).toBe("Wie geht's?");
    expect(v.calls[1]!.args).toEqual(expect.arrayContaining(["--model", "mistral-medium-3.5"]));
    expect(v.calls[1]!.args).not.toContain("--resume");
    expect(evs.find((e) => e.type === "provider_state")).toMatchObject({ state: { sessionId: "s-new", turns: 1 } });
  });

  it("works in the agent's folder and reports calls a headless run had to deny", async () => {
    const folder = mkdtempSync(join(tmpdir(), "myllama-vibe-agent-"));
    const v = fakeVibe(() => ({
      code: 0,
      stdout: "I'd edit main.py.",
      export: {
        session_id: "s-2",
        outcome: "finished",
        steps: 3,
        usage: { prompt_tokens: 50, completion_tokens: 9 },
        warnings: [{ message: "Tool call denied: bash (needs approval, which a headless run cannot give)", source: "bash" }],
      },
    }));
    const p = new VibeProvider({ executable: "/bin/vibe", cwd, run: v.run });
    const evs = await collect(p.chat(base({ agent: { cwd: folder, approvals: "edits", approve: async () => true } }), new AbortController().signal));
    expect(v.calls[0]!.cwd).toBe(folder);
    expect(v.calls[0]!.args).toEqual(expect.arrayContaining(["--approval-policy", "accept-edits"]));
    expect(v.calls[0]!.args).not.toContain("--disabled-tools");
    expect(
      evs
        .filter((e) => e.type === "text_delta")
        .map((e) => (e as { text: string }).text)
        .join(""),
    ).toMatch(/Tool call denied: bash/);
    expect(evs.find((e) => e.type === "usage")).toMatchObject({ usage: { contextTokens: null } });
    expect(evs.find((e) => e.type === "provider_state")).toMatchObject({ state: { cwd: folder } });
  });

  it("turns its own tools off in an agent chat that masks (M30)", async () => {
    const folder = mkdtempSync(join(tmpdir(), "myllama-vibe-masked-"));
    const v = fakeVibe(() => ({
      code: 0,
      stdout: "ok",
      export: { session_id: "s-3", outcome: "finished", usage: { prompt_tokens: 5, completion_tokens: 1 } },
    }));
    const p = new VibeProvider({ executable: "/bin/vibe", cwd, run: v.run });
    await collect(p.chat(base({ agent: { cwd: folder, approvals: "ask", approve: async () => true, ownTools: false } }), new AbortController().signal));
    expect(v.calls[0]!.args).toEqual(expect.arrayContaining(["--approval-policy", "ask", "--disabled-tools", "*"]));
  });

  it("turns a failed run into a plain error", async () => {
    const v = fakeVibe(() => ({ code: 2, stdout: "", export: { outcome: "infrastructure_failure", error: { message: "401 Unauthorized" } } }));
    const p = new VibeProvider({ executable: "/bin/vibe", cwd, run: v.run });
    const evs = await collect(p.chat(base(), new AbortController().signal));
    expect(evs.at(-1)).toMatchObject({ type: "done", stopReason: "error", error: expect.stringMatching(/isn't signed in/) });
    expect(evs.some((e) => e.type === "provider_state")).toBe(false);
  });

  it("serves myllama's tools on the agent socket the way Vibe calls them", async () => {
    const ran: string[] = [];
    const sock = await serveAgentSocket(
      {
        defs: [{ name: "library_search", description: "search", parameters: { type: "object", properties: { query: { type: "string" } } } }],
        run: async (call) => {
          ran.push(`${call.name}:${JSON.stringify(call.arguments)}`);
          return call.arguments.query === "bad" ? { content: "no index", isError: true } : { content: "3 hits" };
        },
      },
      () => "id-1",
    );
    const ask = (msg: unknown) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const c = connect(sock.path);
        let buf = "";
        c.on("data", (d) => (buf += d.toString()));
        c.on("end", () => resolve(JSON.parse(buf.trim()) as Record<string, unknown>));
        c.on("error", reject);
        c.write(`${JSON.stringify(msg)}\n`);
      });
    expect(sock.path.length).toBeLessThan(104);
    const init = await ask({ jsonrpc: "2.0", id: 1, method: "agent/initialize", params: { protocolVersion: 2, vibeVersion: "3.1.5" } });
    expect(init.result).toMatchObject({ protocolVersion: 2, tools: [{ namespace: "myllama", name: "library_search", modelAccess: "direct" }] });
    const ok = await ask({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { callbackId: "cb", name: "myllama.library_search", input: { query: "x" }, toolCallId: "t1" },
    });
    expect(ok).toEqual({ jsonrpc: "2.0", id: 2, result: { output: "3 hits" } });
    const bad = await ask({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { callbackId: "cb2", name: "myllama.library_search", input: { query: "bad" }, toolCallId: "t2" },
    });
    expect(bad.result).toEqual({ error: { message: "no index" } });
    const unknown = await ask({ jsonrpc: "2.0", id: 4, method: "sandbox/execute", params: {} });
    expect(unknown.error).toMatchObject({ code: -32601 });
    expect(ran).toEqual(['library_search:{"query":"x"}', 'library_search:{"query":"bad"}']);
    await sock.close();
  });
});

import type { ChatEvent, ChatRequest } from "@myllama/core";
import { describe, expect, it } from "vitest";
import { delegateEachTool, delegateTool, pool, runSubchat, SUBCHAT_PROMPT } from "./subchat.ts";

describe("sub-chats", () => {
  it("runs its own rounds with tools and returns only the result", async () => {
    const seen: ChatRequest[] = [];
    const chat = async function* (req: ChatRequest): AsyncGenerator<ChatEvent> {
      seen.push(req);
      if (seen.length === 1) {
        yield { type: "tool_call", call: { id: "t1", name: "read_section", arguments: { document: "lib:7", section: "§5" } } };
        yield { type: "usage", usage: { inputTokens: 10, outputTokens: 5 } };
        yield { type: "done", stopReason: "tool_use" };
      } else {
        yield { type: "text_delta", text: "lib:7 §5: the seller may terminate within 30 days." };
        yield { type: "done", stopReason: "end" };
      }
    };
    const usage: number[] = [];
    const r = await runSubchat({
      chat,
      request: { model: "m" },
      task: "Find change-of-control clauses.",
      toolDefs: [{ name: "read_section", description: "", parameters: {} }],
      runTool: async () => ({ content: "If control changes, the seller may terminate within 30 days.", summary: "Read §5 of spa.md" }),
      signal: AbortSignal.timeout(1000),
      onUsage: (u) => void usage.push(u.inputTokens ?? 0),
    });
    expect(r).toEqual({ text: "lib:7 §5: the seller may terminate within 30 days.", steps: ["Read §5 of spa.md"], rounds: 2 });
    expect(seen[0]!.messages[0]).toEqual({ role: "system", content: SUBCHAT_PROMPT });
    expect(seen[1]!.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool"]);
    expect(usage).toEqual([10]);
  });

  it("stops calling tools in the last round", async () => {
    const reqs: ChatRequest[] = [];
    const chat = async function* (req: ChatRequest): AsyncGenerator<ChatEvent> {
      reqs.push(req);
      if (req.toolChoice === "none") yield { type: "text_delta", text: "done" };
      else yield { type: "tool_call", call: { id: `c${reqs.length}`, name: "outline", arguments: {} } };
      yield { type: "done", stopReason: "end" };
    };
    const r = await runSubchat({
      chat,
      request: { model: "m" },
      task: "x",
      toolDefs: [{ name: "outline", description: "", parameters: {} }],
      runTool: async () => ({ content: "o" }),
      signal: AbortSignal.timeout(1000),
      maxRounds: 3,
    });
    expect(r.rounds).toBe(3);
    expect(r.text).toBe("done");
    expect(reqs.map((q) => q.toolChoice)).toEqual([undefined, undefined, "none"]);
  });

  it("delegates through the turn and summarizes the helper's steps", async () => {
    const out = await delegateTool().run({ task: "Read the contracts." }, {
      signal: AbortSignal.timeout(1000),
      delegate: async () => ({ text: "Two contracts.", steps: ["Listed 3 documents", "Read §2 of a.md"] }),
    } as never);
    expect(out.content).toContain("Two contracts.");
    expect(out.summary).toBe("Sub-chat: Read the contracts. · 2 steps (Listed 3 documents; Read §2 of a.md)");
    expect((await delegateTool().run({ task: "x" }, { signal: AbortSignal.timeout(1000) } as never)).isError).toBe(true);
  });

  it("runs one helper per item, a few at a time, keeping the order", async () => {
    let running = 0;
    let most = 0;
    const out = await pool([5, 1, 3, 2], 2, async (n) => {
      running++;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, n * 5));
      running--;
      return n * 10;
    });
    expect(out).toEqual([50, 10, 30, 20]);
    expect(most).toBe(2);
    const tasks: string[] = [];
    const kept: string[] = [];
    const r = await delegateEachTool().run({ task: "Summarize {item} in one line.", items: ["a.md", "b.md", "bad.md"] }, {
      signal: AbortSignal.timeout(1000),
      delegate: async (t: string) => {
        tasks.push(t);
        if (t.includes("bad")) throw new Error("model failed");
        return { text: `summary of ${t.split(" ")[1]}`, steps: [] };
      },
      saveScratch: (i: { text: string }) => (kept.push(i.text), { id: 9, tokens: 10 }),
    } as never);
    expect(tasks.sort()).toEqual(["Summarize a.md in one line.", "Summarize b.md in one line.", "Summarize bad.md in one line."]);
    expect(r.content).toContain("3 results (1 failed); also kept as scratch:9");
    expect(r.content).toContain("## a.md\nsummary of a.md");
    expect(r.content).toContain("## bad.md\n(failed: model failed)");
    expect(r.summary).toBe("Sub-agents: 3 items, 1 failed · Summarize {item} in one line.");
    expect(kept[0]).toContain("## b.md");
  });
});

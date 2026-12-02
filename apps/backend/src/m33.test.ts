import { describe, expect, it } from "vitest";
import type { ChatEvent, ServerChatEvent } from "@myllama/core";
import { RunningAnswer } from "./chat/running.ts";
import { cleanRewrite, rewritePrompt } from "./chat/rewrite.ts";
import { afterAnswer, oneLine } from "./features/helper.ts";
import { yamlProblems } from "./yamlCheck.ts";
import { subscribe } from "@myllama/kernel/events";
import { z } from "zod";

describe("answers that outlive the page (M33)", () => {
  it("keep their events for a later follower, merged, and send what comes after", async () => {
    const r = new RunningAnswer("c1", "n1");
    await r.emit({ type: "text_delta", text: "Hel" });
    await r.emit({ type: "text_delta", text: "lo" });
    await r.emit({ type: "thinking_delta", text: "hm" });
    const got: ServerChatEvent[] = [];
    const gone = new AbortController();
    const following = r.follow((e) => void got.push(e), gone.signal);
    await new Promise((res) => setTimeout(res, 5));
    expect(got).toEqual([{ type: "text_delta", text: "Hello" }, { type: "thinking_delta", text: "hm" }]);
    await r.emit({ type: "text_delta", text: "!" });
    expect(got.at(-1)).toEqual({ type: "text_delta", text: "!" });
    r.finish();
    await following;
    // a follower who leaves doesn't stop it; a late one gets everything
    const late: ServerChatEvent[] = [];
    await r.follow((e) => void late.push(e), new AbortController().signal);
    expect(late).toEqual([{ type: "text_delta", text: "Hello" }, { type: "thinking_delta", text: "hm" }, { type: "text_delta", text: "!" }]);
  });

  it("lose nothing that happens while a new follower catches up", async () => {
    const r = new RunningAnswer("c1", "n3");
    await r.emit({ type: "text_delta", text: "a" });
    const got: string[] = [];
    // a slow follower: while it writes the past, more happens
    const f = r.follow(async (e) => {
      got.push(e.type === "text_delta" ? e.text : e.type);
      await new Promise((res) => setTimeout(res, 5));
    }, new AbortController().signal);
    await r.emit({ type: "thinking_delta", text: "t" });
    await r.emit({ type: "text_delta", text: "b" });
    r.finish();
    await f;
    expect(got).toEqual(["a", "thinking_delta", "b"]);
  });

  it("stop following when the follower leaves, while the answer goes on", async () => {
    const r = new RunningAnswer("c1", "n2");
    const gone = new AbortController();
    const got: ServerChatEvent[] = [];
    const f = r.follow((e) => void got.push(e), gone.signal);
    gone.abort();
    await f;
    await r.emit({ type: "text_delta", text: "later" });
    expect(got).toEqual([]);
    expect(r.abort.signal.aborted).toBe(false);
  });
});

/** a kernel whose local model answers from a script */
function kernel(replies: string[], o: { titles?: boolean; nextPrompt?: boolean; title?: string } = {}) {
  const asked: unknown[] = [];
  const conv = { id: "c1", title: o.title ?? "What is a good name for a cat?" };
  const k = {
    settings: { config: { helper: { model: null, titles: o.titles ?? true, nextPrompt: o.nextPrompt ?? true } } },
    providers: {
      models: async () => [{ ref: "ollama:small:8b", provider: "ollama", capabilities: { chat: true }, details: { sizeBytes: 5e9, parameterSize: "8B" } }],
      billingOf: () => "local",
      get: () => ({
        chat: async function* (req: unknown): AsyncGenerator<ChatEvent> {
          asked.push(req);
          yield { type: "text_delta", text: replies.shift() ?? "" };
          yield { type: "done", stopReason: "end" };
        },
      }),
    },
    store: {
      getConversation: () => conv,
      updateConversation: (_id: string, p: { title: string }) => void (conv.title = p.title),
    },
  } as never;
  return { k, asked, conv };
}

describe("the helper model (M33)", () => {
  it("titles a chat after its first answer, and proposes the next message", async () => {
    const events: unknown[] = [];
    const off = subscribe((e) => events.push(e));
    const { k, conv } = kernel(['"Naming a cat."', "Which of these suits a black cat?"]);
    await afterAnswer(k, { conversation: { ...conv } as never, nodeId: "n1", question: "What is a good name for a cat?", answer: "Try Luna, Milo or Pepper.", firstAnswer: true });
    off();
    expect(conv.title).toBe("Naming a cat");
    expect(events).toContainEqual({ type: "conversation_changed", id: "c1" });
    expect(events).toContainEqual({ type: "next_prompt", conversationId: "c1", nodeId: "n1", text: "Which of these suits a black cat?" });
  });

  it("leaves a renamed chat's title, and asks nothing when switched off", async () => {
    const { k, asked, conv } = kernel(["Should not be used"], { title: "My cats", nextPrompt: false });
    await afterAnswer(k, { conversation: { ...conv } as never, nodeId: "n1", question: "What is a good name for a cat?", answer: "Luna.", firstAnswer: true });
    expect(conv.title).toBe("My cats");
    expect(asked).toHaveLength(0);
  });

  it("cleans one-line replies", () => {
    expect(oneLine("<think>hmm</think>\nTitle: “Budget for Q3”.", 60)).toBe("Budget for Q3");
    expect(oneLine("\n\n  Next message: Can you shorten it?\nextra", 200)).toBe("Can you shorten it?");
    expect(oneLine("x".repeat(80), 20)).toHaveLength(20);
  });
});

describe("⌘K rewrite (M33)", () => {
  it("asks for the passage only, and keeps the selection's surrounding line breaks", () => {
    expect(rewritePrompt("A long sentence.", "shorter")[1]!.content).toContain("How to rewrite it: shorter");
    expect(cleanRewrite("```markdown\nShort.\n```", "\nA long sentence.\n")).toBe("\nShort.\n");
    expect(cleanRewrite("<think>x</think>Kurz.", "Short.")).toBe("Kurz.");
  });
});

describe("YAML problems by line (M33)", () => {
  it("name the line of a syntax error and of a value the schema rejects", () => {
    expect(yamlProblems("a: [1, 2\nb: 3\n")[0]).toMatch(/^line \d: /);
    const schema = z.object({ mcpServers: z.record(z.string(), z.object({ url: z.string().url() })) });
    const text = "# servers\nmcpServers:\n  notes:\n    url: not a url\n";
    expect(yamlProblems(text, schema)).toEqual([expect.stringMatching(/^line 4: mcpServers\.notes\.url: /)]);
    expect(yamlProblems("mcpServers:\n  notes:\n    url: http://x.io\n", schema)).toEqual([]);
  });
});

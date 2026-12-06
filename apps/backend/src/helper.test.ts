import { describe, expect, it } from "vitest";
import { afterAnswer, oneLine } from "./features/helper.ts";
import { subscribe } from "@myllama/kernel/events";

/** a kernel whose local model answers from a script */
function kernel(replies: string[], o: { titles?: boolean; nextPrompt?: boolean; title?: string } = {}) {
  const asked: unknown[] = [];
  const conv = { id: "c1", title: o.title ?? "What is a good name for a cat?" };
  const k = {
    settings: { config: { helper: { model: null, titles: o.titles ?? true, nextPrompt: o.nextPrompt ?? true } } },
    providers: {
      models: async () => [{ ref: "ollama:small:8b", provider: "ollama", capabilities: { chat: true }, details: { sizeBytes: 5e9, parameterSize: "8B" } }],
      billingOf: () => "local",
    },
    calls: {
      ask: async (_ref: string, messages: unknown) => {
        asked.push(messages);
        return replies.shift() ?? "";
      },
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
    await afterAnswer(k, {
      conversation: { ...conv } as never,
      nodeId: "n1",
      question: "What is a good name for a cat?",
      answer: "Try Luna, Milo or Pepper.",
      firstAnswer: true,
    });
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
    // Markdown that small local models add stays out of titles
    expect(oneLine("Here is a short answer about **local models**", 60)).toBe("Here is a short answer about local models");
    expect(oneLine("## Title: `npm` vs *pnpm* in [monorepos](https://x.test)", 60)).toBe("npm vs pnpm in monorepos");
    expect(oneLine("snake_case_names and 2*3*4 stay", 60)).toBe("snake_case_names and 2*3*4 stay");
    expect(oneLine("x".repeat(80), 20)).toHaveLength(20);
  });
});

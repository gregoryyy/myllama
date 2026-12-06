import type { MessageNode } from "@myllama/core";
import { describe, expect, it } from "vitest";
import { keptBlock, keptFrom, summarizePrompt } from "./compaction.ts";

const node = (id: string, role: "user" | "assistant", text: string, kept?: boolean): MessageNode =>
  ({ id, conversationId: "c", parentId: null, role, content: [{ type: "text", text }], createdAt: "", kept }) as MessageNode;

describe("kept through compaction", () => {
  it("keeps rule: lines and kept messages word for word, across several compactions", () => {
    // first compaction: one rule
    const first = keptFrom([
      node("1", "user", "Plan the trip.\nRule: amounts always in EUR, never USD."),
      node("2", "assistant", "Sure. rule: not from the assistant"),
    ]);
    expect(first).toEqual([{ text: "amounts always in EUR, never USD.", nodeId: "1", kind: "rule" }]);
    // second: a kept message, and the same rule again (not twice)
    const second = keptFrom(
      [node("3", "user", "The budget is 2,000 EUR for two people.", true), node("4", "user", "rule: Amounts always in EUR, never USD.")],
      first,
    );
    expect(second.map((k) => k.kind)).toEqual(["rule", "message"]);
    // third: another rule (German), nothing lost
    const third = keptFrom([node("5", "user", "Regel: keine Nachtzüge"), node("6", "assistant", "ok")], second);
    expect(third.map((k) => k.text)).toEqual(["amounts always in EUR, never USD.", "The budget is 2,000 EUR for two people.", "keine Nachtzüge"]);
    const block = keptBlock(third);
    expect(block).toContain("## Kept word for word");
    expect(block).toContain("- amounts always in EUR, never USD.\n- keine Nachtzüge");
    expect(block).toContain("The user's message:\n\nThe budget is 2,000 EUR for two people.");
    expect(keptBlock([])).toBe("");
  });

  it("tells the summarizer about kept lines and the project's preferences", () => {
    const [sys] = summarizePrompt(null, [node("1", "user", "hi")], undefined, { keep: "decisions, amounts, deadlines", maxWords: 300 });
    expect(sys!.content).toContain("For this project, the summary must keep: decisions, amounts, deadlines.");
    expect(sys!.content).toContain("Keep the summary under 300 words.");
    expect(sys!.content).toContain('Lines starting with "rule:"');
  });
});

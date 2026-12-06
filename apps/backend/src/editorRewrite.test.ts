import { describe, expect, it } from "vitest";
import { cleanRewrite, rewritePrompt } from "./chat/rewrite.ts";

describe("⌘K rewrite (M33)", () => {
  it("asks for the passage only, and keeps the selection's surrounding line breaks", () => {
    expect(rewritePrompt("A long sentence.", "shorter")[1]!.content).toContain("How to rewrite it: shorter");
    expect(cleanRewrite("```markdown\nShort.\n```", "\nA long sentence.\n")).toBe("\nShort.\n");
    expect(cleanRewrite("<think>x</think>Kurz.", "Short.")).toBe("Kurz.");
  });
});

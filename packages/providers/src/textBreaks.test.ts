import { describe, expect, it } from "vitest";
import { TextBreaks } from "./textBreaks.ts";

describe("TextBreaks", () => {
  it("starts a new paragraph after a search, and leaves split text blocks alone", () => {
    const b = new TextBreaks();
    b.interrupt(); // a search before any text: nothing to separate
    expect(b.text("I'll check the dates.")).toBe("I'll check the dates.");
    expect(b.text(" Cited part")).toBe(" Cited part"); // the next block, no interruption
    b.interrupt();
    expect(b.text("## Heads-up")).toBe("\n\n## Heads-up");
    b.interrupt();
    expect(b.text("\nalready on a new line")).toBe("\nalready on a new line");
  });
});

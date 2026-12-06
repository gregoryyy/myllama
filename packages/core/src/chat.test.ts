import { describe, expect, it } from "vitest";
import { nodeText, type ContentPart } from "./index.ts";

const call = { type: "tool_call", call: { id: "t", name: "web_search", arguments: {}, status: "done" } } as unknown as ContentPart;

describe("nodeText", () => {
  it("starts a new paragraph for text after a tool call, not glued to the sentence before", () => {
    const content = [
      { type: "text", text: "Let me check." },
      call,
      { type: "text", text: "One flag first." },
      call,
      call,
      { type: "text", text: "Done." },
    ] as ContentPart[];
    expect(nodeText({ content })).toBe("Let me check.\n\nOne flag first.\n\nDone.");
  });

  it("keeps text that already breaks, and parts written in one go", () => {
    const content = [
      { type: "text", text: "A\n" },
      call,
      { type: "text", text: "B" },
      { type: "text", text: "C" },
      call,
      { type: "text", text: "\n\nD" },
    ] as ContentPart[];
    expect(nodeText({ content })).toBe("A\nBC\n\nD");
    expect(nodeText({ content: [call, { type: "text", text: "only" }] as ContentPart[] })).toBe("only");
  });
});

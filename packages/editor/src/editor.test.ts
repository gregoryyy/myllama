import { describe, expect, it } from "vitest";
import { countWords, headings } from "./commands.ts";
import { lineDiff } from "./diff.ts";

describe("headings", () => {
  it("finds ATX headings outside code fences", () => {
    expect(headings("# A\ntext\n```\n# not\n```\n## B ##\n#nope")).toEqual([
      { level: 1, text: "A", line: 1 },
      { level: 2, text: "B", line: 6 },
    ]);
  });
});

describe("countWords", () => {
  it("counts words in any script", () => {
    expect(countWords("Hello, world — it's **über** 2026!")).toBe(5);
    expect(countWords("")).toBe(0);
  });
});

describe("lineDiff", () => {
  it("marks added and removed lines", () => {
    expect(lineDiff("a\nb\nc", "a\nB\nc\nd").map((l) => `${l.kind[0]}${l.text}`)).toEqual(["sa", "db", "aB", "sc", "ad"]);
    expect(lineDiff("same", "same")).toEqual([{ kind: "same", text: "same" }]);
  });
});

import { describe, expect, it } from "vitest";
import { openInbox, steerAnswer, steerNote } from "./steering.ts";

describe("steering inbox", () => {
  it("collects messages for a running answer until it ends", () => {
    expect(steerAnswer("n1", "too early")).toBe(false);
    const { inbox, close } = openInbox("n1");
    expect(steerAnswer("n1", "shorter please")).toBe(true);
    expect(steerAnswer("n1", "in German")).toBe(true);
    expect(inbox.take()).toEqual(["shorter please", "in German"]);
    expect(inbox.take()).toEqual([]);
    close();
    expect(steerAnswer("n1", "too late")).toBe(false);
    expect(steerNote(["a", "b"])).toContain("a\n\nb");
  });
});

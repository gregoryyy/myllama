import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Memory } from "./server/memory.ts";

describe("memory", () => {
  it("adds lines to memory.md and a project's memory.md, once each, and builds the context block", () => {
    const home = mkdtempSync(join(tmpdir(), "myllama-mem-"));
    mkdirSync(join(home, "projects", "trip"), { recursive: true });
    const m = new Memory(home);
    expect(m.block(null)).toBeNull();
    expect(m.add("Prefers metric units", null)).toBe(true);
    expect(m.add("prefers  metric units", null)).toBe(false);
    expect(m.add("Budget is €2,000", "trip")).toBe(true);
    expect(() => m.add("x", "nope")).toThrow(/project not found/);
    expect(readFileSync(join(home, "memory.md"), "utf8")).toMatch(/<!--[\s\S]*-->\n\n- Prefers metric units\n$/);
    expect(m.items(null)).toEqual(["Prefers metric units"]);
    const block = m.block("trip")!;
    expect(block.text).toContain("## About the user\n- Prefers metric units");
    expect(block.text).toContain("## This project\n- Budget is €2,000");
    expect(m.block(null)!.text).not.toContain("This project");
  });

  it("replaces a line in place, keeping its bullet, and says when it is gone", () => {
    const home = mkdtempSync(join(tmpdir(), "myllama-mem-"));
    const m = new Memory(home);
    m.add("Lives in Freiburg", null);
    m.add("Prefers trains", null);
    expect(m.replace(null, "lives in  freiburg", "Lives in Basel since November 2026")).toBe(true);
    expect(m.items(null)).toEqual(["Lives in Basel since November 2026", "Prefers trains"]);
    expect(readFileSync(join(home, "memory.md"), "utf8")).toContain("- Lives in Basel since November 2026\n- Prefers trains\n");
    expect(m.replace(null, "Lives in Freiburg", "x")).toBe(false);
  });
});

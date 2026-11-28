import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assembleContext } from "./context.ts";
import { Memory } from "./memory.ts";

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
    const ctx = assembleContext({ prompts: { global: null, project: null, chatSystem: null, memory: block }, path: [], summary: null, modelRef: "x:y" });
    expect(ctx.segments.map((s) => s.kind)).toEqual(["memory"]);
    expect(ctx.messages[0]!.content).toContain("# Memory");
  });
});

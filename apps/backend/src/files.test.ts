import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveEditable } from "./files.ts";

const home = mkdtempSync(join(tmpdir(), "myllama-files-"));

describe("resolveEditable", () => {
  it("allows prompt files only", () => {
    expect(resolveEditable("AGENTS.md", home)).toBe(join(home, "AGENTS.md"));
    expect(resolveEditable("projects/thesis/AGENTS.md", home)).toBeTruthy();
    expect(resolveEditable("projects/thesis/prompts/10-role.md", home)).toBeTruthy();
    expect(resolveEditable("skills/pdf/SKILL.md", home)).toBeTruthy();
    expect(resolveEditable("config.yaml", home)).toBeNull();
    expect(resolveEditable("secrets.env", home)).toBeNull();
    expect(resolveEditable("projects/thesis/project.yaml", home)).toBeNull();
    expect(resolveEditable("data/myllama.db", home)).toBeNull();
  });
  it("rejects traversal and symlinks", () => {
    expect(resolveEditable("projects/../AGENTS.md", home)).toBeNull();
    expect(resolveEditable("projects/x/prompts/../../../../etc/passwd.md", home)).toBeNull();
    mkdirSync(join(home, "projects", "evil", "prompts"), { recursive: true });
    const outside = join(mkdtempSync(join(tmpdir(), "outside-")), "x.md");
    writeFileSync(outside, "secret");
    symlinkSync(outside, join(home, "projects", "evil", "prompts", "link.md"));
    expect(resolveEditable("projects/evil/prompts/link.md", home)).toBeNull();
  });
});

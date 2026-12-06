import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { skillCommand, userMessage } from "./context/attachments.ts";
import { existsSync, readFileSync } from "node:fs";
import { claudeSkills, importSkill, mayBeSkillRequest, skillRequest, Skills } from "./skills.ts";

function skill(root: string, dir: string, md: string, files: Record<string, string> = {}) {
  mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, dir, "SKILL.md"), md);
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(root, dir, f, ".."), { recursive: true });
    writeFileSync(join(root, dir, f), text);
  }
}

function setup(disabled: string[] = []) {
  const root = mkdtempSync(join(tmpdir(), "myllama-skills-"));
  const mine = join(root, "mine");
  const claude = join(root, "claude");
  const projects = join(root, "projects");
  skill(mine, "gist", "---\nname: gist\ndescription: Distill a spec\n  through a lens.\n---\n\nRead lenses.md first.\n", {
    "lenses.md": "# Lenses\nvcoo",
    "scripts/run.py": "print(1)",
    "img.png": "x",
  });
  skill(claude, "gist", "---\nname: gist\ndescription: Claude's copy\n---\nshadowed");
  skill(claude, "design", "---\nname: design\ndescription: Improve a design\n---\nCompare.");
  skill(claude, "synced/abc/pdf", "---\nname: pdf\ndescription: PDFs\n---\nnested");
  skill(claude, ".trash/old", "---\nname: old\ndescription: gone\n---\n");
  skill(projects, "p1/skills/design", "---\nname: design\ndescription: The project's own design skill\n---\nProject version.");
  writeFileSync(join(root, "secret.txt"), "nope");
  symlinkSync(join(root, "secret.txt"), join(mine, "gist", "link.md"));
  const sources = (depth: number) => [
    { dir: mine, kind: "myllama" as const, depth: 1 },
    { dir: claude, kind: "claude" as const, depth },
  ];
  return {
    root,
    top: new Skills(
      () => sources(1),
      () => disabled,
      (id) => join(projects, id, "skills"),
    ),
    all: new Skills(
      () => sources(3),
      () => disabled,
    ),
  };
}

describe("Skills", () => {
  it("indexes SKILL.md folders: the first source wins, dot folders and nested ones are skipped", () => {
    const { top, all } = setup();
    expect(top.list().map((s) => [s.name, s.source, s.description])).toEqual([
      ["design", "claude", "Improve a design"],
      ["gist", "myllama", "Distill a spec through a lens."],
    ]);
    expect(all.list().map((s) => `${s.name}:${s.source}`)).toEqual(["design:claude", "gist:myllama", "pdf:claude-synced"]);
    const gist = top.list().find((s) => s.name === "gist")!;
    expect(gist.resources).toEqual(["img.png", "lenses.md", "scripts/run.py"]);
    expect(gist.editable).toBe(true);
    expect(top.get("design")!.editable).toBe(false);
  });

  it("a project's own skills come first in its chats", () => {
    const { top } = setup();
    expect(top.get("design", "p1")!.body).toBe("Project version.");
    expect(top.get("design", "p1")!.source).toBe("project");
    expect(top.get("design")!.body).toBe("Compare.");
    expect(top.indexBlock(true, "p1")).toContain("- design: The project's own design skill");
  });

  it("the index tells tool models to call load_skill and others to reply LOAD_SKILL", () => {
    const { top } = setup();
    expect(top.indexBlock(true)).toMatch(/call load_skill/);
    expect(top.indexBlock(false)).toMatch(/LOAD_SKILL: <name>/);
    expect(setup(["gist", "design"]).top.indexBlock(true)).toBeNull();
  });

  it("loads a skill with its file list and reads files inside it only", () => {
    const { top } = setup(["design"]);
    const r = top.loadText("Gist");
    expect(r.ok && r.text).toContain("# Skill: gist\n\nRead lenses.md first.");
    expect(r.ok && r.text).toContain("- lenses.md");
    expect(r.ok && r.text).toContain("scripts can be run only in agent mode");
    // in agent mode, the skill says how (M32)
    const agent = top.loadText("Gist", null, true, true);
    expect(agent.ok && agent.text).toContain("run_skill_script (in a sandbox: no network");
    expect(top.loadText("design")).toMatchObject({ ok: false, text: expect.stringContaining("turned off") });
    expect(top.loadText("nope")).toMatchObject({ ok: false });
    expect(top.readFile("gist", "lenses.md")).toEqual({ ok: true, text: "# Lenses\nvcoo" });
    expect(top.readFile("gist", "../../secret.txt").ok).toBe(false);
    expect(top.readFile("gist", join(top.get("gist")!.path, "lenses.md")).ok).toBe(true);
    expect(top.readFile("gist", "/etc/hosts").ok).toBe(false);
    expect(top.readFile("gist", "link.md")).toMatchObject({ ok: false, text: expect.stringContaining("inside the skill") });
    expect(top.readFile("gist", "img.png").ok).toBe(false);
    expect(top.readFile("gist", "scripts")).toMatchObject({ ok: false, text: expect.stringContaining("scripts/run.py") });
  });
});

describe("importing Claude Code skills", () => {
  it("lists Claude's skills and copies one into myllama's folder (no dot files or symlinks)", () => {
    const { root } = setup();
    const claude = join(root, "claude");
    writeFileSync(join(claude, "design", ".secret"), "x");
    symlinkSync(join(root, "secret.txt"), join(claude, "design", "link.md"));
    writeFileSync(join(claude, "design", "notes.md"), "notes");
    expect(claudeSkills(claude).map((s) => `${s.name}:${s.source}`)).toEqual(["design:claude", "gist:claude", "pdf:claude-synced"]);
    const mine = join(root, "imported");
    mkdirSync(mine);
    const dst = importSkill(join(claude, "design"), claude, mine, "design");
    expect(readFileSync(join(dst, "SKILL.md"), "utf8")).toContain("Compare.");
    expect(existsSync(join(dst, "notes.md"))).toBe(true);
    expect(existsSync(join(dst, ".secret"))).toBe(false);
    expect(existsSync(join(dst, "link.md"))).toBe(false);
    expect(() => importSkill(join(claude, "design"), claude, mine, "design")).toThrow(/exists already/);
    expect(() => importSkill(join(root, "mine", "gist"), claude, mine, "gist")).toThrow(/isn't a Claude Code skill/);
  });

  it("reads a file named by its path in the folder the skill was imported from", () => {
    const { top, root } = setup();
    // gist's SKILL.md (as an imported copy) may still say ~/.claude/skills/gist/lenses.md
    expect(top.readFile("gist", join(root, "claude", "gist", "lenses.md"))).toEqual({ ok: true, text: "# Lenses\nvcoo" });
    expect(top.readFile("gist", join(root, "elsewhere", "lenses.md")).ok).toBe(false);
  });
});

describe("asking for a skill", () => {
  it("parses LOAD_SKILL replies and holds text that may become one", () => {
    expect(skillRequest("LOAD_SKILL: spec-gist")).toEqual({ kind: "load", name: "spec-gist" });
    expect(skillRequest("  `LOAD_SKILL: spec-gist`\n")).toEqual({ kind: "load", name: "spec-gist" });
    expect(skillRequest("READ_SKILL_FILE: spec-gist lenses/vcoo.md")).toEqual({ kind: "read", name: "spec-gist", path: "lenses/vcoo.md" });
    expect(mayBeSkillRequest("READ_SK")).toBe(true);
    expect(skillRequest("Sure! LOAD_SKILL: x")).toBeNull();
    for (const t of ["", "LO", "LOAD_SKILL", "LOAD_SKILL: spe", "`LOAD"]) expect(mayBeSkillRequest(t)).toBe(true);
    for (const t of ["Hello", "LOADS", "L "]) expect(mayBeSkillRequest(t)).toBe(false);
  });

  it("/skill name puts the skill in front of the message", () => {
    expect(skillCommand("/skill spec-gist summarize this")).toEqual({ name: "spec-gist", rest: "summarize this" });
    expect(skillCommand("/skill gist")).toEqual({ name: "gist", rest: "" });
    expect(skillCommand("please /skill gist")).toBeNull();
    const m = userMessage("/skill gist the Acme spec", [], { skillText: (n) => (n === "gist" ? "# Skill: gist\nbody" : null) }).message;
    expect(m.content).toMatch(/^# Skill: gist\nbody[\s\S]*Follow it for this message:\n\nthe Acme spec$/);
    expect(userMessage("/skill nope hi", [], { skillText: () => null }).message.content).toBe("/skill nope hi");
  });
});

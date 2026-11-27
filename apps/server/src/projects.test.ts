import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { matchesModel, Projects, renderVars, slugify, splitFrontmatter } from "./projects.ts";

let dir: string;
let projects: Projects;
beforeEach(() => {
  dir = join(mkdtempSync(join(tmpdir(), "myllama-proj-")), "projects");
  projects = new Projects(dir);
});

describe("helpers", () => {
  it("slugifies names", () => {
    expect(slugify("Thesis: Über Graphs!")).toBe("thesis-uber-graphs");
    expect(slugify("   ")).toBe("project");
  });
  it("splits frontmatter", () => {
    expect(splitFrontmatter("---\ntitle: Role\nenabled: false\n---\nBody\n")).toEqual({ data: { title: "Role", enabled: false }, body: "Body\n" });
    expect(splitFrontmatter("No frontmatter").body).toBe("No frontmatter");
    expect(splitFrontmatter("---\ntitle: [\n---\nx").error).toBeTruthy();
  });
  it("renders known variables only", () => {
    expect(renderVars("{{ date }} {{project.name}} {{other}}", { date: "2026-11-27", "project.name": "P" })).toBe("2026-11-27 P {{other}}");
  });
  it("matches model globs", () => {
    expect(matchesModel(["ollama:*"], "ollama:llama3.2:3b")).toBe(true);
    expect(matchesModel(["anthropic:claude-*"], "ollama:llama3.2:3b")).toBe(false);
    expect(matchesModel(["openai:gpt-5.1"], "openai:gpt-5.1")).toBe(true);
  });
});

describe("Projects", () => {
  it("creates a project with a unique id", () => {
    const a = projects.create({ name: "My Thesis" });
    const b = projects.create({ name: "My Thesis" });
    expect([a.id, b.id]).toEqual(["my-thesis", "my-thesis-2"]);
    expect(projects.list().map((p) => p.name)).toEqual(["My Thesis", "My Thesis"]);
    expect(existsSync(join(dir, "my-thesis", "AGENTS.md"))).toBe(true);
  });

  it("orders modules by project.yaml, then by file name, and applies enable flags and when", () => {
    const p = projects.create({ name: "P" });
    const prompts = join(dir, p.id, "prompts");
    writeFileSync(join(prompts, "10-role.md"), "---\ntitle: Role\n---\nYou are a {{project.name}} helper.");
    writeFileSync(join(prompts, "20-style.md"), "Be brief.");
    writeFileSync(join(prompts, "30-local.md"), "---\nwhen: ollama:*\n---\nKeep answers short; you are a small model.");
    writeFileSync(join(prompts, "40-off.md"), "---\nenabled: false\n---\nNever shown.");
    expect(projects.get(p.id).modules.map((m) => [m.file, m.title, m.enabled])).toEqual([
      ["10-role.md", "Role", true],
      ["20-style.md", "Style", true],
      ["30-local.md", "Local", true],
      ["40-off.md", "Off", false],
    ]);

    const claude = projects.promptFor(p.id, "anthropic:claude-x")!;
    expect(claude.modules.map((m) => m.text)).toEqual(["You are a P helper.", "Be brief."]);
    expect(projects.promptFor(p.id, "ollama:llama3.2:3b")!.modules).toHaveLength(3);

    // reorder and toggle through project.yaml; comments in the file survive
    writeFileSync(join(dir, p.id, "project.yaml"), "# keep me\nname: P\n");
    projects.update(p.id, {
      modules: [
        { file: "20-style.md", enabled: false },
        { file: "10-role.md", enabled: true },
      ],
    });
    expect(readFileSync(join(dir, p.id, "project.yaml"), "utf8")).toContain("# keep me");
    expect(projects.get(p.id).modules.map((m) => [m.file, m.enabled])).toEqual([
      ["20-style.md", false],
      ["10-role.md", true],
      ["30-local.md", true],
      ["40-off.md", false],
    ]);
  });

  it("adds and removes modules, updates defaults", () => {
    const p = projects.create({ name: "P" });
    const f1 = projects.addModule(p.id, "Role");
    const f2 = projects.addModule(p.id, "Glossary terms");
    expect([f1, f2]).toEqual(["10-role.md", "20-glossary-terms.md"]);
    projects.removeModule(p.id, f1);
    expect(projects.get(p.id).modules.map((m) => m.file)).toEqual([f2]);
    expect(existsSync(join(dir, p.id, ".trash"))).toBe(true);
    const d = projects.update(p.id, { defaults: { model: "ollama:llama3.2:3b", effort: "low" } });
    expect(d.defaults).toEqual({ model: "ollama:llama3.2:3b", effort: "low" });
    expect(projects.update(p.id, { defaults: { model: null, effort: null } }).defaults).toEqual({});
  });

  it("drops HTML comments from AGENTS.md", () => {
    const p = projects.create({ name: "P" });
    writeFileSync(join(dir, p.id, "AGENTS.md"), "<!-- note to self -->\nAnswer in German.");
    expect(projects.promptFor(p.id, "x:y")!.agents).toBe("Answer in German.");
  });

  it("rejects bad ids and reports a broken project.yaml", () => {
    expect(() => projects.get("../etc")).toThrow();
    const p = projects.create({ name: "P" });
    writeFileSync(join(dir, p.id, "project.yaml"), "name: [");
    expect(projects.get(p.id).error).toBeTruthy();
  });
});

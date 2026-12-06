import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { lines, parseInvocation, parseWorkflow, render, renderDeep, Workflows } from "./workflows.ts";

const YAML = `
name: Summarize a folder
description: One summary per file, then a report
inputs:
  folder: { description: the folder, default: contracts }
  style: {}
model: ollama:llama3.1:8b
steps:
  - id: files
    tool: list_files
    args: { path: "{{inputs.folder}}" }
  - id: summaries
    each: "{{steps.files.lines}}"
    prompt: "Summarize {{item}} in two sentences."
  - id: report
    prompt: "Write a {{inputs.style}} report:\\n{{steps.summaries.output}}"
`;

describe("workflows", () => {
  it("reads a workflow and checks its steps", () => {
    const w = parseWorkflow(YAML, "summarize", "workflows/summarize.yaml");
    expect(w.title).toBe("Summarize a folder");
    expect(w.inputs).toEqual([
      { name: "folder", description: "the folder", default: "contracts" },
      { name: "style", description: undefined, default: undefined },
    ]);
    expect(w.steps.map((s) => s.id)).toEqual(["files", "summaries", "report"]);
    expect(() => parseWorkflow("steps:\n  - id: a\n    tool: x\n    prompt: y\n", "x", "x")).toThrow(/either tool or prompt/);
    expect(() => parseWorkflow("steps:\n  - id: a\n    tool: x\n  - id: a\n    tool: y\n", "x", "x")).toThrow(/used twice/);
    expect(() => parseWorkflow("steps: []\n", "x", "x")).toThrow();
  });

  it("fills templates from inputs, earlier steps and the item", () => {
    const scope = { inputs: { folder: "hr" }, steps: { files: { output: "12 files:\nhr/a.md\nhr/b.md\n" } } };
    expect(render("{{inputs.folder}}/{{ steps.files.lines }}", scope)).toBe("hr/hr/a.md\nhr/b.md");
    expect(render("{{item}} {{unknown.x}}", { ...scope, item: "x.md" })).toBe("x.md {{unknown.x}}");
    expect(() => render("{{steps.later.output}}", scope)).toThrow(/hasn't run yet/);
    expect(lines("- a\n\n2. b\n  c  ")).toEqual(["a", "b", "c"]);
    expect(renderDeep({ path: "{{inputs.folder}}", n: 2, list: ["{{inputs.folder}}"] }, scope)).toEqual({ path: "hr", n: 2, list: ["hr"] });
  });

  it("parses /workflow invocations", () => {
    expect(parseInvocation('/workflow summarize folder=hr style="short and plain"')).toEqual({
      name: "summarize",
      inputs: { folder: "hr", style: "short and plain" },
    });
    expect(parseInvocation("/workflow summarize")).toEqual({ name: "summarize", inputs: {} });
    expect(parseInvocation("please /workflow x")).toBeNull();
  });

  it("finds workflows in ~/.myllama/workflows and a project's, the project's first", () => {
    const home = mkdtempSync(join(tmpdir(), "myllama-wf-"));
    mkdirSync(join(home, "workflows"));
    mkdirSync(join(home, "projects", "deal", "workflows"), { recursive: true });
    writeFileSync(join(home, "workflows", "summarize.yaml"), YAML);
    writeFileSync(join(home, "workflows", "broken.yaml"), "steps: nope");
    writeFileSync(join(home, "projects", "deal", "workflows", "summarize.yaml"), YAML.replace("Summarize a folder", "Deal summary"));
    const w = new Workflows({ global: join(home, "workflows"), project: (id) => join(home, "projects", id, "workflows") });
    expect(w.list(null).map((x) => [x.name, x.title, !!x.error])).toEqual([
      ["broken", "broken", true],
      ["summarize", "Summarize a folder", false],
    ]);
    expect(w.get("summarize", "deal").title).toBe("Deal summary");
    expect(() => w.get("nope", null)).toThrow(/no workflow/);
  });
});

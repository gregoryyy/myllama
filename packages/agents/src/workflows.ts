// Workflows (ROAD.md §3 M22): steps written down in a YAML file and run the same way every time,
// each step a row in the answer, so a run can be read, compared and re-run. They live in
// ~/.myllama/workflows/<name>.yaml and a project's workflows/ folder; `/workflow name key=value…` in
// the composer runs one.
//
//   name: Summarize a folder
//   description: One summary per file, then a short report
//   inputs:
//     folder: { description: the folder to read, default: contracts }
//   model: ollama:llama3.1:8b        # for prompt steps (else the chat's model)
//   steps:
//     - id: files
//       tool: list_files                             # a tool, with arguments
//       args: { path: "{{inputs.folder}}" }
//     - id: summaries
//       each: "{{steps.files.lines}}"                # once per line (or list item) …
//       prompt: "Read {{item}} and summarize it in two sentences."   # … a helper with the reading tools
//     - id: report
//       prompt: "Write a one-paragraph report from these summaries:\n{{steps.summaries.output}}"
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { WorkflowInfo } from "@myllama/core";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { HOME } from "@myllama/common/paths";

export const WORKFLOWS_DIR = join(HOME, "workflows");
const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const StepSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z][\w-]{0,40}$/, "letters, digits, _ and -"),
    /** a tool to call (its arguments in args) */
    tool: z.string().optional(),
    args: z.record(z.string(), z.unknown()).optional(),
    /** a model step: the prompt (a helper with its own context runs it) */
    prompt: z.string().optional(),
    /** tools the helper may use in a prompt step (default: the reading tools) */
    tools: z.array(z.string()).optional(),
    /** run the step once per item: a template that gives lines, or a list */
    each: z.union([z.string(), z.array(z.string())]).optional(),
    /** a different model for this step */
    model: z.string().optional(),
  })
  .refine((s) => !!s.tool !== !!s.prompt, "a step has either tool or prompt");

const FileSchema = z.object({
  name: z.string().optional(),
  description: z.string().optional(),
  inputs: z
    .record(z.string(), z.union([z.object({ description: z.string().optional(), default: z.union([z.string(), z.number()]).optional() }), z.null()]))
    .default({}),
  model: z.string().optional(),
  steps: z.array(StepSchema).min(1),
});

export type WorkflowStep = z.infer<typeof StepSchema>;
export interface Workflow {
  name: string;
  title: string;
  description?: string;
  inputs: Array<{ name: string; description?: string; default?: string }>;
  model?: string;
  steps: WorkflowStep[];
  source: string;
}

/** Read and check one workflow file. */
export function parseWorkflow(text: string, name: string, source: string): Workflow {
  const data = FileSchema.parse(parseYaml(text));
  const ids = new Set<string>();
  for (const s of data.steps) {
    if (ids.has(s.id)) throw new Error(`step id ${s.id} is used twice`);
    ids.add(s.id);
  }
  return {
    name,
    title: data.name ?? name,
    description: data.description,
    inputs: Object.entries(data.inputs).map(([k, v]) => ({
      name: k,
      description: v?.description,
      default: v?.default === undefined ? undefined : String(v.default),
    })),
    model: data.model,
    steps: data.steps,
    source,
  };
}

export interface StepOutput {
  output: string;
}

/** Fill {{inputs.x}}, {{steps.id.output}}, {{steps.id.lines}} (one per line, for each:) and {{item}}. */
export function render(template: string, scope: { inputs: Record<string, string>; steps: Record<string, StepOutput>; item?: string }): string {
  return template.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (m, path: string) => {
    if (path === "item") return scope.item ?? m;
    const [head, key, field] = path.split(".");
    if (head === "inputs" && key) return scope.inputs[key] ?? m;
    if (head === "steps" && key) {
      const s = scope.steps[key];
      if (!s) throw new Error(`{{${path}}}: step ${key} hasn't run yet`);
      return field === "lines" ? lines(s.output).join("\n") : s.output;
    }
    return m;
  });
}

/** Non-empty lines without list markers (the items of a step's output). */
export function lines(text: string): string[] {
  return text
    .split("\n")
    .map((l) => l.replace(/^\s*(?:[-*]|\d+[.)])\s+/, "").trim())
    .filter((l) => l && !/^\d+\+? files?:$/.test(l));
}

/** Render a JSON value's strings (tool arguments). */
export function renderDeep<T>(value: T, scope: Parameters<typeof render>[1]): T {
  if (typeof value === "string") return render(value, scope) as T;
  if (Array.isArray(value)) return value.map((v) => renderDeep(v, scope)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, renderDeep(v, scope)])) as T;
  return value;
}

/** `name key=value key="two words"` → the name and the inputs. */
export function parseInvocation(text: string): { name: string; inputs: Record<string, string> } | null {
  const m = /^\/workflow\s+([a-z0-9][a-z0-9_-]{0,63})\b([\s\S]*)$/i.exec(text.trim());
  if (!m) return null;
  const inputs: Record<string, string> = {};
  for (const a of m[2]!.matchAll(/(\w+)=(?:"([^"]*)"|'([^']*)'|(\S+))/g)) inputs[a[1]!] = a[2] ?? a[3] ?? a[4] ?? "";
  return { name: m[1]!.toLowerCase(), inputs };
}

export class Workflows {
  constructor(
    private readonly dirs: { global: string; project: (id: string) => string } = {
      global: WORKFLOWS_DIR,
      project: (id) => join(HOME, "projects", id, "workflows"),
    },
  ) {}

  private files(projectId: string | null): Array<{ name: string; path: string; source: string }> {
    const out: Array<{ name: string; path: string; source: string }> = [];
    const add = (dir: string, source: string) => {
      if (!existsSync(dir)) return;
      for (const f of readdirSync(dir).sort()) {
        const m = /^(.+)\.ya?ml$/.exec(f);
        if (m && NAME.test(m[1]!) && !out.some((x) => x.name === m[1])) out.push({ name: m[1]!, path: join(dir, f), source: `${source}${f}` });
      }
    };
    // a project's workflow wins over a global one of the same name
    if (projectId) add(this.dirs.project(projectId), `projects/${projectId}/workflows/`);
    add(this.dirs.global, "workflows/");
    return out;
  }

  list(projectId: string | null): WorkflowInfo[] {
    return this.files(projectId).map((f) => {
      try {
        const w = parseWorkflow(readFileSync(f.path, "utf8"), f.name, f.source);
        return { name: w.name, title: w.title, description: w.description, inputs: w.inputs, steps: w.steps.map((s) => s.id), source: w.source };
      } catch (err) {
        return { name: f.name, title: f.name, inputs: [], steps: [], source: f.source, error: (err as Error).message };
      }
    });
  }

  get(name: string, projectId: string | null): Workflow {
    const f = this.files(projectId).find((x) => x.name === name);
    if (!f) throw new Error(`no workflow “${name}” (workflows/${name}.yaml)`);
    return parseWorkflow(readFileSync(f.path, "utf8"), f.name, f.source);
  }
}

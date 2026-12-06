// Project templates (ROAD.md M27): a research strategy as files. Built-in ones ship with this
// extension (templates/<id>/template.yaml); your own go in ~/.myllama/templates/<id>/. A project made
// from one gets a copy (projects/<id>/template.yaml and its ontology), which the steps read, so you can
// adjust it per project.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { z } from "zod";

const BUILT_IN = join(dirname(fileURLToPath(import.meta.url)), "..", "templates");
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

const Level = z.enum(["library", "web", "research"]);
export type Level = z.infer<typeof Level>;

export const Criteria = z.object({
  /** sources a good answer cites (distinct) */
  minSources: z.number().int().min(0).max(10).default(1),
  /** every citation comes with a quote that is in its source */
  quotes: z.boolean().default(true),
  minConfidence: z.enum(["low", "medium", "high"]).default("medium"),
});
export type Criteria = z.infer<typeof Criteria>;

const Item = z.object({
  id: z.string().regex(ID),
  question: z.string().min(5).max(500),
  /** what makes it a risk, for the model's judgement */
  risk: z.string().max(500).optional(),
  /** the web search for it; {target} is the company's name */
  web: z.string().max(300).optional(),
  escalate: z.array(Level).min(1).default(["library"]),
  criteria: Criteria.partial().optional(),
});
export type ChecklistItem = z.infer<typeof Item>;

interface SeedQ {
  question: string;
  notes?: string;
  children?: SeedQ[];
}
const Seed: z.ZodType<SeedQ> = z.lazy(() =>
  z.object({ question: z.string().min(3).max(500), notes: z.string().max(2000).optional(), children: z.array(Seed).optional() }),
);

export const Template = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(2000).optional(),
  documentTypes: z
    .array(z.object({ id: z.string().regex(ID), label: z.string().max(60), description: z.string().max(300).optional() }))
    .min(1)
    .max(30),
  /** a file next to template.yaml (CSV or RDF) */
  ontology: z.string().max(200).optional(),
  basis: z
    .object({
      types: z.array(z.string()).optional(),
      predicates: z.array(z.string()).optional(),
      hops: z.number().int().min(0).max(2).optional(),
      limit: z.number().int().min(1).max(200).optional(),
    })
    .optional(),
  checklist: z.object({ criteria: Criteria.default({ minSources: 1, quotes: true, minConfidence: "medium" }), items: z.array(Item).max(60) }),
  questions: z.array(Seed).max(50).default([]),
  report: z.object({ title: z.string().max(200).default("Report") }).default({ title: "Report" }),
});
export type Template = z.infer<typeof Template>;

export interface TemplateInfo {
  id: string;
  name: string;
  description: string | null;
  /** built in, or yours in ~/.myllama/templates */
  source: "built-in" | "yours";
  dir: string;
  error?: string;
}

/** Read and check a template.yaml. */
export function readTemplate(dir: string): Template {
  const raw = parse(readFileSync(join(dir, "template.yaml"), "utf8")) as unknown;
  const r = Template.safeParse(raw);
  if (!r.success) throw new Error(r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return r.data;
}

/** The templates there are: built-in ones, then yours (a template of yours with the same id wins). */
export function listTemplates(home: string, builtIn = BUILT_IN): TemplateInfo[] {
  const out = new Map<string, TemplateInfo>();
  for (const [base, source] of [
    [builtIn, "built-in"],
    [join(home, "templates"), "yours"],
  ] as const) {
    if (!existsSync(base)) continue;
    for (const id of readdirSync(base).sort()) {
      const dir = join(base, id);
      if (!ID.test(id) || !existsSync(join(dir, "template.yaml"))) continue;
      try {
        const t = readTemplate(dir);
        out.set(id, { id, name: t.name, description: t.description ?? null, source, dir });
      } catch (err) {
        out.set(id, { id, name: id, description: null, source, dir, error: (err as Error).message });
      }
    }
  }
  return [...out.values()];
}

/** projects/<id>, relative to the myllama home. */
export const projectDir = (home: string, projectId: string) => join(home, "projects", projectId);

/** Copy a template into a project (template.yaml and its ontology), unless the project has one already. */
export function copyToProject(t: TemplateInfo, home: string, projectId: string): void {
  const to = projectDir(home, projectId);
  mkdirSync(to, { recursive: true });
  if (existsSync(join(to, "template.yaml"))) return;
  const tpl = readTemplate(t.dir);
  copyFileSync(join(t.dir, "template.yaml"), join(to, "template.yaml"));
  if (tpl.ontology && existsSync(join(t.dir, tpl.ontology))) copyFileSync(join(t.dir, tpl.ontology), join(to, tpl.ontology));
}

/** A project's copy of its template, and the folder it is in (for its ontology). */
export function projectTemplate(home: string, projectId: string): { template: Template; dir: string } {
  const dir = projectDir(home, projectId);
  return { template: readTemplate(dir), dir };
}

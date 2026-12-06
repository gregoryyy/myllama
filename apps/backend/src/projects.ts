// Projects (DESIGN.md §3.3): folders under ~/.myllama/projects/<id>/ with project.yaml, AGENTS.md and
// prompts/*.md modules. The files are the source of truth (editable in the app or by hand); nothing
// about a project's prompts is stored in the database.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseDocument } from "yaml";
import { z } from "zod";
import { EFFORTS, estimateTokens, type ProjectDetail, type ProjectPatch, type ProjectSummary, type PromptModuleInfo } from "@myllama/core";
import { HOME } from "@myllama/common/paths";
import { writeAtomic } from "@myllama/common/atomicWrite";

export const PROJECTS_DIR = join(HOME, "projects");
/** tokens a turn may pull through handles (read_section, read_pages…) when a project doesn't say */
export const DEFAULT_RETRIEVAL_BUDGET = 20_000;
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MODULE_FILE = /^[\w][\w .-]{0,120}\.md$/;

const ProjectYaml = z.looseObject({
  name: z.string().min(1).max(120),
  description: z.string().max(2000).optional(),
  defaults: z.looseObject({ model: z.string().optional(), effort: z.enum(EFFORTS).optional() }).optional(),
  modules: z.array(z.looseObject({ file: z.string(), enabled: z.boolean().optional() })).optional(),
  pseudonymize: z.boolean().optional(),
  mask: z.boolean().optional(),
  library: z.boolean().optional(),
  /** skills turned off or on for this project's chats, over the global switches (M32) */
  skills: z.looseObject({ off: z.array(z.string()).optional(), on: z.array(z.string()).optional() }).optional(),
  libraryFolders: z.array(z.string()).optional(),
  summary: z
    .looseObject({ keep: z.string().max(1000).optional(), maxWords: z.number().int().min(50).max(5000).optional(), model: z.string().optional() })
    .optional(),
  retrieval: z.looseObject({ mode: z.enum(["eager", "lazy", "hybrid"]).optional(), budget: z.number().int().min(500).max(500_000).optional() }).optional(),
  /** projects this one reads (their memory and graph), M45 */
  reads: z.array(z.string()).optional(),
  assistant: z.looseObject({ on: z.boolean().optional(), online: z.boolean().optional() }).optional(),
});
type ProjectYaml = z.infer<typeof ProjectYaml>;

const ModuleFrontmatter = z.looseObject({
  title: z.string().optional(),
  enabled: z.boolean().optional(),
  when: z.union([z.string(), z.array(z.string())]).optional(),
});

export class ProjectError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

export function slugify(name: string): string {
  const s = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return s || "project";
}

/** Split `---\nyaml\n---\n` frontmatter from a markdown file. */
export function splitFrontmatter(text: string): { data: Record<string, unknown>; body: string; error?: string } {
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return { data: {}, body: text };
  const doc = parseDocument(m[1]!);
  const body = text.slice(m[0].length);
  if (doc.errors.length) return { data: {}, body, error: doc.errors[0]!.message.split("\n")[0] };
  const js = doc.toJS() as unknown;
  return { data: js && typeof js === "object" ? (js as Record<string, unknown>) : {}, body };
}

/** {{date}}, {{project.name}}, {{user.name}}; unknown variables are left as written. */
export function renderVars(text: string, vars: Record<string, string | undefined>): string {
  return text.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, key: string) => vars[key] ?? m);
}

export function promptVars(opts: { projectName?: string; userName?: string | null; now?: Date }): Record<string, string | undefined> {
  const d = opts.now ?? new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    "project.name": opts.projectName,
    "user.name": opts.userName ?? undefined,
  };
}

/** "ollama:*", "anthropic:claude-*", or an exact ref. */
export function matchesModel(patterns: string[], modelRef: string): boolean {
  return patterns.some((p) =>
    new RegExp(
      `^${p
        .trim()
        .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
        .replace(/\*/g, ".*")}$`,
      "i",
    ).test(modelRef),
  );
}

function titleFromFile(file: string): string {
  const base = file
    .replace(/\.md$/, "")
    .replace(/^\d+[-_ ]*/, "")
    .replace(/[-_]+/g, " ")
    .trim();
  return base ? base[0]!.toUpperCase() + base.slice(1) : file;
}

interface LoadedModule extends PromptModuleInfo {
  body: string;
}

export interface LoadedProject {
  detail: ProjectDetail;
  agents: string;
  modules: LoadedModule[];
}

export class Projects {
  constructor(private readonly dir = PROJECTS_DIR) {}

  private pathOf(id: string): string {
    if (!ID.test(id)) throw new ProjectError(400, "invalid project id");
    return join(this.dir, id);
  }

  private readYaml(id: string): { data: ProjectYaml; error?: string } {
    const p = join(this.pathOf(id), "project.yaml");
    if (!existsSync(p)) throw new ProjectError(404, "project not found");
    const doc = parseDocument(readFileSync(p, "utf8"));
    const parsed = ProjectYaml.safeParse(doc.errors.length ? null : doc.toJS());
    if (parsed.success) return { data: parsed.data };
    const error = doc.errors.length ? doc.errors[0]!.message.split("\n")[0]! : parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    return { data: { name: id }, error };
  }

  list(): ProjectSummary[] {
    if (!existsSync(this.dir)) return [];
    const out: ProjectSummary[] = [];
    for (const id of readdirSync(this.dir)) {
      if (!ID.test(id) || !existsSync(join(this.dir, id, "project.yaml"))) continue;
      const { data } = this.readYaml(id);
      out.push({ id, name: data.name, description: data.description, ...(data.assistant?.on ? { kind: "assistant" as const } : {}) });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  exists(id: string): boolean {
    return ID.test(id) && existsSync(join(this.dir, id, "project.yaml"));
  }

  load(id: string): LoadedProject {
    const root = this.pathOf(id);
    const { data, error } = this.readYaml(id);
    const agentsPath = join(root, "AGENTS.md");
    const agents = existsSync(agentsPath) ? readFileSync(agentsPath, "utf8") : "";
    const promptsDir = join(root, "prompts");
    const files = existsSync(promptsDir)
      ? readdirSync(promptsDir)
          .filter((f) => MODULE_FILE.test(f) && statSync(join(promptsDir, f)).isFile())
          .sort()
      : [];
    // order: as listed in project.yaml, then any other files by name
    const listed = (data.modules ?? []).filter((m) => files.includes(m.file));
    const order = [...listed.map((m) => m.file), ...files.filter((f) => !listed.some((m) => m.file === f))];
    const modules = order.map((file): LoadedModule => {
      const raw = readFileSync(join(promptsDir, file), "utf8");
      const fm = splitFrontmatter(raw);
      const parsed = ModuleFrontmatter.safeParse(fm.data);
      const meta = parsed.success ? parsed.data : {};
      const when = meta.when === undefined ? undefined : Array.isArray(meta.when) ? meta.when : [meta.when];
      const entry = data.modules?.find((m) => m.file === file);
      const body = fm.body.trim();
      return {
        file,
        title: meta.title?.trim() || titleFromFile(file),
        enabled: entry?.enabled ?? meta.enabled ?? true,
        when: when?.length ? when : undefined,
        tokens: estimateTokens(stripComments(body).trim()),
        error: fm.error ?? (parsed.success ? undefined : parsed.error.issues[0]?.message),
        body,
      };
    });
    const detail: ProjectDetail = {
      id,
      name: data.name,
      description: data.description,
      path: `projects/${id}`,
      defaults: { model: data.defaults?.model, effort: data.defaults?.effort },
      agentsTokens: estimateTokens(stripComments(agents).trim()),
      modules: modules.map(({ body: _b, ...m }) => m),
      pseudonymize: data.pseudonymize === true,
      mask: data.mask === true,
      library: data.library === true,
      skills: data.skills?.off?.length || data.skills?.on?.length ? { off: data.skills.off ?? [], on: data.skills.on ?? [] } : undefined,
      libraryFolders: data.libraryFolders?.length ? data.libraryFolders : undefined,
      summary:
        data.summary && (data.summary.keep || data.summary.maxWords || data.summary.model)
          ? { keep: data.summary.keep, maxWords: data.summary.maxWords, model: data.summary.model }
          : undefined,
      retrieval: { mode: data.retrieval?.mode ?? "eager", budget: data.retrieval?.budget ?? DEFAULT_RETRIEVAL_BUDGET },
      reads: data.reads?.length ? data.reads.filter((r) => r !== id) : undefined,
      assistant: data.assistant?.on ? { on: true, online: data.assistant.online === true } : undefined,
      error,
    };
    return { detail, agents, modules };
  }

  get(id: string): ProjectDetail {
    return this.load(id).detail;
  }

  /**
   * The projects a project reads (M45), with the ones they read in turn: a hierarchy, so an assistant
   * that reads "work" also sees what "work" reads. Itself and projects that no longer exist are left out.
   */
  reads(id: string): string[] {
    const out: string[] = [];
    const queue = [id];
    while (queue.length && out.length < 50) {
      const cur = queue.shift()!;
      let next: string[] = [];
      try {
        next = this.exists(cur) ? (this.readYaml(cur).data.reads ?? []) : [];
      } catch {
        next = [];
      }
      for (const r of next) if (r !== id && !out.includes(r) && this.exists(r)) out.push(r), queue.push(r);
    }
    return out;
  }

  create(input: { name: string; description?: string }): ProjectDetail {
    const name = input.name.trim();
    if (!name) throw new ProjectError(400, "name is required");
    mkdirSync(this.dir, { recursive: true });
    const base = slugify(name);
    let id = base;
    for (let n = 2; existsSync(join(this.dir, id)); n++) id = `${base}-${n}`;
    const root = join(this.dir, id);
    mkdirSync(join(root, "prompts"), { recursive: true });
    const doc = parseDocument("# myllama project. Edited by the project page too; comments are kept.\n");
    doc.set("name", name);
    if (input.description?.trim()) doc.set("description", input.description.trim());
    writeFileSync(join(root, "project.yaml"), String(doc), "utf8");
    writeFileSync(
      join(root, "AGENTS.md"),
      `<!-- Project instructions for "${name}": added after the global AGENTS.md in every chat of this project. -->\n`,
      "utf8",
    );
    return this.get(id);
  }

  update(id: string, patch: ProjectPatch): ProjectDetail {
    const p = join(this.pathOf(id), "project.yaml");
    if (!existsSync(p)) throw new ProjectError(404, "project not found");
    const doc = parseDocument(readFileSync(p, "utf8"));
    if (doc.errors.length) throw new ProjectError(409, `project.yaml has errors; fix them first (${doc.errors[0]!.message.split("\n")[0]})`);
    if (patch.name !== undefined) {
      if (!patch.name.trim()) throw new ProjectError(400, "name can't be empty");
      doc.set("name", patch.name.trim());
    }
    if (patch.description !== undefined) {
      if (patch.description.trim()) doc.set("description", patch.description.trim());
      else doc.delete("description");
    }
    if (patch.defaults) {
      for (const k of ["model", "effort"] as const) {
        const v = patch.defaults[k];
        if (v === undefined) continue;
        if (v === null || v === "") doc.deleteIn(["defaults", k]);
        else doc.setIn(["defaults", k], v);
      }
      const d = doc.get("defaults");
      if (d && typeof d === "object" && "items" in d && (d as { items: unknown[] }).items.length === 0) doc.delete("defaults");
    }
    for (const k of ["pseudonymize", "mask", "library"] as const) {
      if (patch[k] === undefined) continue;
      if (patch[k]) doc.set(k, true);
      else doc.delete(k);
    }
    if (patch.skills !== undefined) {
      if (!patch.skills || (!patch.skills.off.length && !patch.skills.on.length)) doc.delete("skills");
      else
        doc.set(
          "skills",
          doc.createNode({ ...(patch.skills.off.length ? { off: patch.skills.off } : {}), ...(patch.skills.on.length ? { on: patch.skills.on } : {}) }),
        );
    }
    if (patch.libraryFolders !== undefined) {
      if (patch.libraryFolders?.length) doc.set("libraryFolders", patch.libraryFolders);
      else doc.delete("libraryFolders");
    }
    if (patch.reads !== undefined) {
      const reads = [...new Set((patch.reads ?? []).filter((r) => r !== id))];
      for (const r of reads) if (!this.exists(r)) throw new ProjectError(400, `no project ${r}`);
      if (reads.length) doc.set("reads", reads);
      else doc.delete("reads");
    }
    if (patch.assistant !== undefined) {
      if (!patch.assistant?.on) doc.delete("assistant");
      else {
        doc.set("assistant", doc.createNode({ on: true, ...(patch.assistant.online ? { online: true } : {}) }));
        // online models in an assistant project are always masked
        if (patch.assistant.online) {
          doc.set("pseudonymize", true);
          doc.set("mask", true);
        }
      }
    }
    if (patch.summary !== undefined) {
      if (patch.summary === null) doc.delete("summary");
      else
        for (const k of ["keep", "maxWords", "model"] as const) {
          const v = patch.summary[k];
          if (v === undefined) continue;
          if (v === null || v === "" || v === 0) doc.deleteIn(["summary", k]);
          else doc.setIn(["summary", k], v);
        }
    }
    if (patch.retrieval !== undefined) {
      if (patch.retrieval === null) doc.delete("retrieval");
      else {
        if (patch.retrieval.mode) doc.setIn(["retrieval", "mode"], patch.retrieval.mode);
        if (patch.retrieval.budget) doc.setIn(["retrieval", "budget"], patch.retrieval.budget);
      }
    }
    if (patch.modules) {
      const files = new Set(this.load(id).modules.map((m) => m.file));
      const list = patch.modules.filter((m) => files.has(m.file)).map((m) => ({ file: m.file, enabled: m.enabled }));
      doc.set("modules", list);
    }
    const parsed = ProjectYaml.safeParse(doc.toJS());
    if (!parsed.success) throw new ProjectError(400, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    writeAtomic(p, String(doc));
    return this.get(id);
  }

  /** New prompt module file, numbered after the last one. Returns the file name. */
  addModule(id: string, title: string): string {
    const t = title.trim();
    if (!t) throw new ProjectError(400, "title is required");
    const { modules } = this.load(id);
    const dir = join(this.pathOf(id), "prompts");
    mkdirSync(dir, { recursive: true });
    const nums = modules.map((m) => Number(/^(\d+)/.exec(m.file)?.[1] ?? 0));
    const next = Math.ceil((Math.max(0, ...nums) + 1) / 10) * 10;
    let file = `${String(next).padStart(2, "0")}-${slugify(t)}.md`;
    for (let n = 2; existsSync(join(dir, file)); n++) file = `${String(next).padStart(2, "0")}-${slugify(t)}-${n}.md`;
    writeFileSync(join(dir, file), `---\ntitle: ${JSON.stringify(t)}\n---\n\n`, "utf8");
    // keep the explicit order (if any) and append
    const yaml = this.readYaml(id).data;
    if (yaml.modules) this.update(id, { modules: [...modules.map((m) => ({ file: m.file, enabled: m.enabled })), { file, enabled: true }] });
    return file;
  }

  /** Move a module to the project's .trash folder (recoverable by hand). */
  removeModule(id: string, file: string): void {
    if (!MODULE_FILE.test(file)) throw new ProjectError(400, "invalid module file");
    const root = this.pathOf(id);
    const src = join(root, "prompts", file);
    if (!existsSync(src)) throw new ProjectError(404, "module not found");
    const trash = join(root, ".trash");
    mkdirSync(trash, { recursive: true });
    renameSync(src, join(trash, `${Date.now()}-${file}`));
    const yaml = this.readYaml(id).data;
    if (yaml.modules) this.update(id, { modules: yaml.modules.filter((m) => m.file !== file).map((m) => ({ file: m.file, enabled: m.enabled ?? true })) });
  }

  /** Move the whole project folder to ~/.myllama/.trash (recoverable by hand). */
  remove(id: string): void {
    const root = this.pathOf(id);
    if (!existsSync(root)) throw new ProjectError(404, "project not found");
    const trash = join(this.dir, "..", ".trash"); // ~/.myllama/.trash
    mkdirSync(trash, { recursive: true });
    renameSync(root, join(trash, `project-${id}-${Date.now()}`));
  }

  /**
   * The project's part of the context for a model: its AGENTS.md and the enabled modules that apply to
   * it, with variables rendered.
   */
  promptFor(
    id: string,
    modelRef: string,
    vars: { userName?: string | null; now?: Date } = {},
  ): {
    name: string;
    agents: string;
    modules: Array<{ file: string; title: string; text: string }>;
  } | null {
    if (!this.exists(id)) return null;
    const p = this.load(id);
    const v = promptVars({ projectName: p.detail.name, userName: vars.userName, now: vars.now });
    return {
      name: p.detail.name,
      agents: renderVars(stripComments(p.agents).trim(), v),
      modules: p.modules
        .filter((m) => m.enabled && m.body && (!m.when || matchesModel(m.when, modelRef)))
        .map((m) => ({ file: `projects/${id}/prompts/${m.file}`, title: m.title, text: renderVars(stripComments(m.body).trim(), v) })),
    };
  }
}

/** HTML comments are notes for the person editing the file, not for the model. */
export function stripComments(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, "");
}

export { writeAtomic };

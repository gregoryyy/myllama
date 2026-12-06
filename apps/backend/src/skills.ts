// Skills (DESIGN.md §3.4): folders with SKILL.md (frontmatter name + description) and optional
// resources — the same format as Claude Code / Agent Skills, so existing skills work unchanged.
// Only a one-line index goes into the context; the model loads a skill's body when it needs it.
import { cpSync, existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync, watch, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { estimateTokens, type SkillInfo } from "@myllama/core";
import { HOME } from "./config.ts";
import { splitFrontmatter } from "./projects.ts";

/**
 * A reply that asks for a skill or one of its files (models without tools): `LOAD_SKILL: name` or
 * `READ_SKILL_FILE: name path` on its own line.
 */
export type SkillRequest = { kind: "load"; name: string } | { kind: "read"; name: string; path: string };
const PREFIXES = ["LOAD_SKILL:", "READ_SKILL_FILE:"];
export function skillRequest(text: string): SkillRequest | null {
  const load = /^\s*`*LOAD_SKILL:\s*`?([A-Za-z0-9][\w-]{0,63})`?/.exec(text);
  if (load) return { kind: "load", name: load[1]! };
  const read = /^\s*`*READ_SKILL_FILE:\s*`?([A-Za-z0-9][\w-]{0,63})\s+([^\s`]+)`?/.exec(text);
  return read ? { kind: "read", name: read[1]!, path: read[2]! } : null;
}
/** Hold back the start of a round while it may still turn out to be such a line. */
export function mayBeSkillRequest(text: string): boolean {
  const t = text.trimStart().replace(/^`+/, "");
  return PREFIXES.some((p) => (t.length < p.length ? p.startsWith(t) : t.startsWith(p)));
}

export interface SkillSource {
  dir: string;
  kind: SkillInfo["source"];
  /** how deep to look for SKILL.md (Claude's synced skills sit one level further down) */
  depth: number;
}

interface Loaded extends SkillInfo {
  dir: string;
  body: string;
}

const TEXT_RESOURCE = /\.(md|txt|markdown|json|ya?ml|csv|tsv|py|js|ts|sh|html|xml|toml|ini|sql|r|rb|go|java)$/i;
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** A project's own skills (`projects/<id>/skills/`); they apply to that project's chats. */
export type ProjectSkillsDir = (projectId: string) => string;

/** Claude Code's skills folder (import source; used directly only when config skills.claude is on). */
export const CLAUDE_SKILLS_DIR = join(homedir(), ".claude", "skills");

export class Skills {
  private cache: Loaded[] | null = null;
  private projectCache = new Map<string, Loaded[]>();
  private watchers: FSWatcher[] = [];

  constructor(
    private readonly sources: () => SkillSource[],
    private readonly disabled: () => string[],
    private readonly projectDir?: ProjectSkillsDir,
    private readonly onChange?: () => void,
    /** a project's own switches (project.yaml `skills: {off, on}`, M32): over the global ones, for its chats */
    private readonly projectSwitches?: (projectId: string) => { off: string[]; on: string[] } | null,
  ) {}

  static defaultSources(opts: { claude: "top" | "all" | "off" }): SkillSource[] {
    const out: SkillSource[] = [{ dir: join(HOME, "skills"), kind: "myllama", depth: 1 }];
    if (opts.claude !== "off") out.push({ dir: CLAUDE_SKILLS_DIR, kind: "claude", depth: opts.claude === "all" ? 3 : 1 });
    return out;
  }

  /** The skills for a chat: the project's own first, then myllama's, then Claude's (a name is used once); the project's switches apply. */
  private load(projectId?: string | null): Loaded[] {
    const all = this.loadAll(projectId);
    const sw = projectId ? this.projectSwitches?.(projectId) : null;
    if (!sw || (!sw.off.length && !sw.on.length)) return all;
    const off = new Set(sw.off);
    const on = new Set(sw.on);
    return all.map((s) =>
      on.has(s.name) ? { ...s, enabled: true, projectSwitch: "on" as const } : off.has(s.name) ? { ...s, enabled: false, projectSwitch: "off" as const } : s,
    );
  }

  private loadAll(projectId?: string | null): Loaded[] {
    this.cache ??= this.scan(this.sources());
    if (!projectId || !this.projectDir) return this.cache;
    let own = this.projectCache.get(projectId);
    if (!own) {
      own = this.scan([{ dir: this.projectDir(projectId), kind: "project", depth: 1 }]);
      this.projectCache.set(projectId, own);
    }
    if (!own.length) return this.cache;
    const names = new Set(own.map((s) => s.name));
    return [...own, ...this.cache.filter((s) => !names.has(s.name))].sort((a, b) => a.name.localeCompare(b.name));
  }

  private scan(sources: SkillSource[]): Loaded[] {
    const out: Loaded[] = [];
    const seen = new Set<string>();
    const disabled = new Set(this.disabled());
    for (const src of sources) {
      if (!existsSync(src.dir)) continue;
      const found: string[] = [];
      this.find(src.dir, src.depth, found);
      for (const dir of found) {
        const raw = readFileSync(join(dir, "SKILL.md"), "utf8");
        const fm = splitFrontmatter(raw);
        const name = typeof fm.data.name === "string" && fm.data.name.trim() ? fm.data.name.trim() : dir.split(sep).pop()!;
        // the first source wins (myllama's own skills over Claude's of the same name)
        if (seen.has(name)) continue;
        seen.add(name);
        const description = typeof fm.data.description === "string" ? fm.data.description.replace(/\s+/g, " ").trim() : "";
        const synced = src.kind === "claude" && relative(src.dir, dir).split(sep).length > 1;
        out.push({
          name,
          description,
          source: synced ? "claude-synced" : src.kind,
          path: dir,
          enabled: !disabled.has(name),
          tokens: estimateTokens(fm.body),
          resources: listResources(dir),
          editable: src.kind !== "claude",
          dir,
          body: fm.body.trim(),
        });
      }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  private find(dir: string, depth: number, out: string[]): void {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith(".")) continue;
      const p = join(dir, e.name);
      if (existsSync(join(p, "SKILL.md"))) out.push(p);
      else if (depth > 1) this.find(p, depth - 1, out);
    }
  }

  list(projectId?: string | null): SkillInfo[] {
    return this.load(projectId).map(({ body: _b, dir: _d, ...s }) => s);
  }

  enabled(projectId?: string | null): SkillInfo[] {
    return this.list(projectId).filter((s) => s.enabled);
  }

  get(name: string, projectId?: string | null): Loaded | undefined {
    const all = this.load(projectId);
    return all.find((s) => s.name === name) ?? all.find((x) => x.name.toLowerCase() === name.trim().toLowerCase());
  }

  /** The index for the context: one line per enabled skill. */
  indexBlock(byTool: boolean, projectId?: string | null): string | null {
    const list = this.enabled(projectId);
    if (!list.length) return null;
    const how = byTool
      ? "When a request matches a skill's description, call load_skill with its name before doing the work, and follow the instructions it returns. Use read_skill_file for files the skill refers to."
      : "When a request matches a skill's description, reply with exactly one line `LOAD_SKILL: <name>` and nothing else; you'll then get the skill's instructions and continue.";
    return `# Skills\nSkills are instructions for specific kinds of tasks. ${how}\n\n${list.map((s) => `- ${s.name}: ${s.description || "(no description)"}`).join("\n")}`;
  }

  /** What load_skill returns: the instructions and the files the skill has. */
  /** `scripts`: the chat can run skill scripts (agent mode, M32) */
  loadText(name: string, projectId?: string | null, byTool = true, scripts = false): { ok: true; text: string; skill: Loaded } | { ok: false; text: string } {
    const s = this.get(name, projectId);
    if (!s)
      return {
        ok: false,
        text: `There is no skill named "${name}". Skills: ${
          this.enabled(projectId)
            .map((x) => x.name)
            .join(", ") || "none"
        }.`,
      };
    if (!s.enabled) return { ok: false, text: `The skill "${s.name}" is turned off.` };
    const files = s.resources.length
      ? `\n\n---\nFiles in this skill (${
          byTool
            ? "read them with read_skill_file when the instructions refer to them"
            : `when the instructions need one, reply with exactly one line \`READ_SKILL_FILE: ${s.name} <path>\` and nothing else, and you'll get its text`
        }):\n${s.resources.map((r) => `- ${r}`).join("\n")}`
      : "";
    const hasScripts = s.resources.some((r) => /\.(py|sh|bash|js|mjs|ts|rb)$/.test(r));
    const note = !hasScripts
      ? ""
      : scripts
        ? "\n\nScripts can be run with run_skill_script (in a sandbox: no network, writes only in the working folder; the user approves each run)."
        : "\n\nNote: scripts can be run only in agent mode (a working folder). Read them for what they do, and do the steps yourself where you can, or tell the user what to run.";
    return { ok: true, text: `# Skill: ${s.name}\n\n${s.body}${files}${note}`, skill: s };
  }

  /** A text file inside a skill folder (no paths outside it). */
  readFile(name: string, path: string, projectId?: string | null): { ok: boolean; text: string } {
    const f = this.fileIn(name, path, projectId);
    if (!f.ok) return f;
    if (!TEXT_RESOURCE.test(f.path)) return { ok: false, text: `${path} isn't a text file.` };
    const text = readFileSync(f.path, "utf8");
    return { ok: true, text: text.length > 60_000 ? `${text.slice(0, 60_000)}\n[truncated]` : text };
  }

  /** A script inside a skill folder, to run in the sandbox (M32). */
  scriptPath(name: string, path: string, projectId?: string | null): { ok: true; path: string; dir: string } | { ok: false; text: string } {
    return this.fileIn(name, path, projectId);
  }

  /** A file of an enabled skill, by its path in the skill (realpath inside the folder). */
  private fileIn(name: string, path: string, projectId?: string | null): { ok: true; path: string; dir: string } | { ok: false; text: string } {
    const s = this.get(name, projectId);
    if (!s) return { ok: false, text: `There is no skill named "${name}".` };
    if (!s.enabled) return { ok: false, text: `The skill "${s.name}" is turned off.` };
    // skills often name their files by full path (~/.claude/skills/<name>/x.md): accept that too
    const expanded = path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
    let abs = isAbsolute(expanded) ? expanded : resolve(s.dir, expanded);
    // a path into another copy of this skill (e.g. the Claude Code folder it was imported from) means
    // the same file in this one
    const folder = `${sep}${s.dir.split(sep).pop()}${sep}`;
    if (isAbsolute(expanded) && !abs.startsWith(s.dir + sep) && abs.includes(folder)) abs = join(s.dir, abs.slice(abs.lastIndexOf(folder) + folder.length));
    let real: string;
    try {
      real = realpathSync(abs);
    } catch {
      return { ok: false, text: `${path} isn't in the skill. Files: ${s.resources.join(", ") || "none"}.` };
    }
    if (!real.startsWith(realpathSync(s.dir) + sep)) return { ok: false, text: "Only files inside the skill folder can be used." };
    if (!statSync(real).isFile()) return { ok: false, text: `${path} is a folder. Files: ${s.resources.filter((r) => r.startsWith(path)).join(", ")}` };
    return { ok: true, path: real, dir: realpathSync(s.dir) };
  }

  invalidate(): void {
    this.cache = null;
    this.projectCache.clear();
    this.onChange?.();
  }

  watch(): void {
    for (const w of this.watchers) w.close();
    this.watchers = [];
    let t: NodeJS.Timeout | null = null;
    const dirs = this.sources().map((s) => s.dir);
    const projectsRoot = this.projectDir ? resolve(this.projectDir("x"), "..", "..") : null;
    if (projectsRoot) dirs.push(projectsRoot);
    for (const dir of dirs) {
      if (!existsSync(dir)) continue;
      try {
        this.watchers.push(
          watch(dir, { recursive: true, persistent: false }, (_e, file) => {
            if (dir === projectsRoot && !String(file ?? "").includes("skills")) return; // only project skills
            if (t) clearTimeout(t);
            t = setTimeout(() => this.invalidate(), 300);
          }),
        );
      } catch {
        /* the Skills page reloads on demand */
      }
    }
  }

  static validName(name: string): boolean {
    return NAME.test(name);
  }
}

/** Claude Code's skills (its own and, one level down, the synced ones), for importing. */
export function claudeSkills(dir = CLAUDE_SKILLS_DIR): SkillInfo[] {
  // its own skills first, then the synced ones
  return new Skills(
    () => [{ dir, kind: "claude", depth: 3 }],
    () => [],
  )
    .list()
    .sort((a, b) => Number(a.source === "claude-synced") - Number(b.source === "claude-synced") || a.name.localeCompare(b.name));
}

/**
 * Copy a skill folder from `sourceRoot` into `targetRoot/<name>`: SKILL.md and its files, without dot
 * files, caches or symlinks. The copy is the importer's own from then on.
 */
export function importSkill(srcDir: string, sourceRoot: string, targetRoot: string, name: string): string {
  const src = realpathSync(srcDir);
  if (!src.startsWith(realpathSync(sourceRoot) + sep)) throw new Error("that folder isn't a Claude Code skill");
  if (!existsSync(join(src, "SKILL.md"))) throw new Error("that folder has no SKILL.md");
  const clean = name
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  if (!Skills.validName(clean)) throw new Error(`"${name}" can't be used as a folder name`);
  const dst = join(targetRoot, clean);
  if (existsSync(dst)) throw new Error(`a myllama skill named ${clean} exists already`);
  cpSync(src, dst, {
    recursive: true,
    filter: (p) => {
      const b = basename(p);
      if (p !== src && (b.startsWith(".") || b === "__pycache__" || b === "node_modules")) return false;
      return !lstatSync(p).isSymbolicLink();
    },
  });
  return dst;
}

function listResources(dir: string, base = dir, out: string[] = [], depth = 0): string[] {
  if (depth > 4 || out.length > 200) return out;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith(".") || e.name === "__pycache__" || e.name === "node_modules") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) listResources(p, base, out, depth + 1);
    else if (e.isFile() && !(dir === base && e.name === "SKILL.md")) out.push(relative(base, p).split(sep).join("/"));
  }
  return out.sort();
}

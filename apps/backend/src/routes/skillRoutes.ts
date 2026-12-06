// Skills page API (DESIGN.md §3.4): list, turn on/off, read, create.
import { existsSync, mkdirSync } from "node:fs";
import { CLAUDE_SKILLS_DIR, claudeSkills, importSkill } from "../skills.ts";
import { join, relative } from "node:path";
import type { Hono } from "hono";
import type { SkillDetail, SkillInfo } from "@myllama/core";
import { HOME } from "../config.ts";
import type { Store } from "@myllama/store/db";
import { PROJECTS_DIR, writeAtomic } from "../projects.ts";
import type { Skills } from "../skills.ts";
import { z } from "zod";
import { parse } from "@myllama/extension-api/http";

interface SettingsLike {
  config: { skills: { disabled: string[] } };
  apply(file: "config", ops: Array<{ path: string[]; value: unknown }>): void;
}

export function mountSkillRoutes(
  app: Hono,
  deps: {
    skills: Skills;
    store: Store;
    settings: SettingsLike;
    projectExists: (id: string) => boolean;
    /** a project's own switch for a skill: on, off, or null for the global one (M32) */
    setProjectSkill?: (projectId: string, name: string, on: boolean | null) => void;
  },
) {
  const { skills, store, settings } = deps;
  const withUsage = (list: SkillInfo[]): SkillInfo[] => {
    const usage = store.skillUsage();
    return list.map((s) => ({ ...s, uses: usage.get(s.name)?.uses ?? 0, lastUsed: usage.get(s.name)?.lastUsed }));
  };
  const project = (q: string | undefined) => (q && deps.projectExists(q) ? q : null);

  app.get("/api/skills", (c) => c.json(withUsage(skills.list(project(c.req.query("projectId"))))));

  /** Claude Code's skills, to import into myllama (whether or not they're used directly). */
  app.get("/api/skills/claude", (c) => {
    const mine = join(HOME, "skills");
    return c.json(claudeSkills().map((s) => ({ ...s, imported: existsSync(join(mine, s.name)) })));
  });

  app.get("/api/skills/:name", (c) => {
    const s = skills.get(c.req.param("name"), project(c.req.query("projectId")));
    if (!s) return c.json({ error: "no such skill" }, 404);
    const [info] = withUsage([skills.list(project(c.req.query("projectId"))).find((x) => x.name === s.name)!]);
    // editable skills open in the file editor by their path under ~/.myllama
    const rel = s.editable ? relative(HOME, join(s.dir, "SKILL.md")).split("\\").join("/") : null;
    const detail: SkillDetail = { ...info!, body: s.body, file: rel && !rel.startsWith("..") ? rel : null };
    return c.json(detail);
  });

  app.put("/api/skills/:name/enabled", async (c) => {
    const body = await parse(
      c,
      z
        .object({ enabled: z.boolean().optional(), projectId: z.string().optional(), reset: z.boolean().optional() })
        .refine((b) => typeof b.enabled === "boolean" || b.reset),
      "enabled must be true or false",
    );
    const name = c.req.param("name");
    // in a project (M32): the project's own switch; `reset` goes back to the global one
    if (body.projectId) {
      const pid = project(body.projectId);
      if (!pid || !deps.setProjectSkill) return c.json({ error: "project not found" }, 404);
      deps.setProjectSkill(pid, name, body.reset ? null : body.enabled!);
      skills.invalidate();
      return c.json(withUsage(skills.list(pid)));
    }
    const off = new Set(settings.config.skills.disabled);
    if (body.enabled) off.delete(name);
    else off.add(name);
    settings.apply("config", [{ path: ["skills", "disabled"], value: [...off].sort() }]);
    skills.invalidate();
    return c.json(withUsage(skills.list(project(c.req.query("projectId")))));
  });

  app.post("/api/skills", async (c) => {
    const body = await parse(
      c,
      z.object({ name: z.string().max(200), description: z.string().max(2000).optional(), projectId: z.string().nullable().optional() }),
      "a name is lowercase letters, digits and dashes (up to 64)",
    );
    const name = body.name.trim();
    if (!SkillsName.test(name)) return c.json({ error: "a name is lowercase letters, digits and dashes (up to 64)" }, 400);
    const pid = body.projectId ? project(body.projectId) : null;
    if (body.projectId && !pid) return c.json({ error: "project not found" }, 404);
    const dir = pid ? join(PROJECTS_DIR, pid, "skills", name) : join(HOME, "skills", name);
    if (existsSync(dir) || skills.get(name, pid)?.name === name) return c.json({ error: `a skill named ${name} already exists` }, 409);
    mkdirSync(dir, { recursive: true });
    const description = (body.description ?? "").replace(/\s+/g, " ").trim() || `What ${name} does, and when to use it.`;
    writeAtomic(
      join(dir, "SKILL.md"),
      `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n# ${name}\n\nInstructions the model follows when this skill is loaded.\n`,
    );
    skills.invalidate();
    skills.watch(); // the folder may be new
    return c.json({ name, file: relative(HOME, join(dir, "SKILL.md")).split("\\").join("/") }, 201);
  });

  /** Copy a Claude Code skill into ~/.myllama/skills: it becomes a myllama skill you can edit. */
  app.post("/api/skills/import", async (c) => {
    const body = await parse(c, z.object({ name: z.string() }), "name is needed");
    const s = claudeSkills().find((x) => x.name === body.name);
    if (!s) return c.json({ error: "no Claude Code skill by that name" }, 404);
    try {
      mkdirSync(join(HOME, "skills"), { recursive: true });
      importSkill(s.path, CLAUDE_SKILLS_DIR, join(HOME, "skills"), s.name);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 409);
    }
    skills.invalidate();
    skills.watch(); // the folder may be new
    return c.json(withUsage(skills.list()), 201);
  });

  app.post("/api/skills/reload", (c) => {
    skills.invalidate();
    return c.json(withUsage(skills.list(project(c.req.query("projectId")))));
  });
}

const SkillsName = /^[a-z0-9][a-z0-9-]{0,63}$/;

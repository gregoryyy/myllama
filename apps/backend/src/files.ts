// Editable prompt files for the in-app editor (DESIGN.md §12.1, §11 /api/files/raw):
//   GET  /api/files/raw?path=                 read (path relative to ~/.myllama)
//   PUT  /api/files/raw?path=  {text, baseHash}  atomic write; 409 with the current file if it changed meanwhile
//   GET  /api/files/versions?path=            saved versions (last 50)
//   GET  /api/files/versions/:id?path=        one version's text
// Only markdown prompt files are reachable: AGENTS.md, projects/<id>/AGENTS.md, projects/<id>/prompts/*.md,
// projects/<id>/docs/*.md|txt, skills/<name>/SKILL.md. A watcher reports external edits as file_changed events.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync, watch, type FSWatcher } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import type { Context, Hono } from "hono";
import { z } from "zod";
import type { RawFile } from "@myllama/core";
import { HOME } from "./config.ts";
import type { Store } from "@myllama/store/db";
import { broadcast } from "@myllama/kernel/events";
import { writeAtomic } from "./projects.ts";
import { yamlProblems } from "./yamlCheck.ts";
import { MCP_FILE_SCHEMA } from "./mcp.ts";
import { RULES_FILE_SCHEMA } from "@myllama/agents/rules";

/** A YAML file's problems (syntax, and its schema when myllama knows it), M33. */
export function fileProblems(rel: string, text: string): string[] | undefined {
  if (!/\.ya?ml$/i.test(rel)) return undefined;
  const schema = rel === "mcp.yaml" ? MCP_FILE_SCHEMA : rel.endsWith("rules.yaml") ? RULES_FILE_SCHEMA : undefined;
  return yamlProblems(text, schema);
}

const ALLOWED = [
  /^AGENTS\.md$/,
  /^memory\.md$/,
  /^projects\/[a-z0-9][a-z0-9-]{0,63}\/memory\.md$/,
  /^mcp\.yaml$/,
  /^pseudonyms\.yaml$/,
  /^rules\.yaml$/,
  /^apis\.yaml$/,
  /^projects\/[a-z0-9][a-z0-9-]{0,63}\/rules\.yaml$/,
  /^skills\/[\w][\w.-]{0,63}\/rules\.yaml$/,
  /^projects\/[a-z0-9][a-z0-9-]{0,63}\/AGENTS\.md$/,
  /^projects\/[a-z0-9][a-z0-9-]{0,63}\/prompts\/[\w][\w .-]{0,120}\.md$/,
  /^skills\/[\w][\w.-]{0,63}\/SKILL\.md$/,
  /^projects\/[a-z0-9][a-z0-9-]{0,63}\/skills\/[\w][\w.-]{0,63}\/SKILL\.md$/,
  /^projects\/[a-z0-9][a-z0-9-]{0,63}\/docs\/[\w][\w .()-]{0,150}\.(md|txt)$/,
];

export function hashText(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Resolve an editable path, or null when it's outside what the editor may touch. */
export function resolveEditable(rel: string, home = HOME): string | null {
  const clean = rel.replace(/\\/g, "/").replace(/^\/+/, "");
  if (clean.split("/").some((p) => p === ".." || p === "." || p === "")) return null;
  if (!ALLOWED.some((re) => re.test(clean))) return null;
  const abs = resolve(home, clean);
  if (!abs.startsWith(resolve(home) + sep)) return null;
  // no symlinks out of the home folder (the file itself or a parent)
  try {
    const realHome = realpathSync(home);
    let dir = dirname(abs);
    while (!existsSync(dir)) dir = dirname(dir);
    if (!realpathSync(dir).startsWith(realHome)) return null;
    if (existsSync(abs) && (lstatSync(abs).isSymbolicLink() || !statSync(abs).isFile())) return null;
  } catch {
    return null;
  }
  return abs;
}

function readRaw(rel: string, abs: string): RawFile {
  if (!existsSync(abs)) return { path: rel, text: "", hash: hashText(""), exists: false };
  const text = readFileSync(abs, "utf8");
  return { path: rel, text, hash: hashText(text), exists: true, mtime: statSync(abs).mtime.toISOString() };
}

const PutBody = z.object({ text: z.string().max(2_000_000), baseHash: z.string().optional() });

export function mountFileRoutes(app: Hono, store: Store): void {
  const target = (c: Context): { rel: string; abs: string } | Response => {
    const rel = (c.req.query("path") ?? "").replace(/^\/+/, "");
    const abs = resolveEditable(rel);
    return abs ? { rel, abs } : c.json({ error: "this file can't be edited here" }, 400);
  };

  app.get("/api/files/raw", (c) => {
    const t = target(c);
    if (t instanceof Response) return t;
    return c.json(readRaw(t.rel, t.abs));
  });

  app.put("/api/files/raw", async (c) => {
    const t = target(c);
    if (t instanceof Response) return t;
    const parsed = PutBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "invalid body" }, 400);
    const cur = readRaw(t.rel, t.abs);
    if (parsed.data.baseHash && parsed.data.baseHash !== cur.hash) return c.json({ error: "changed elsewhere", current: cur }, 409);
    // remember what was there before the first in-app edit, so it can be restored
    if (cur.exists) store.addFileVersion(t.rel, cur.hash, cur.text);
    mkdirSync(dirname(t.abs), { recursive: true });
    writeAtomic(t.abs, parsed.data.text);
    const saved = readRaw(t.rel, t.abs);
    store.addFileVersion(t.rel, saved.hash, saved.text);
    selfWrites.set(t.rel, saved.hash);
    broadcast({ type: "file_changed", path: t.rel, hash: saved.hash });
    return c.json({ ...saved, problems: fileProblems(t.rel, saved.text) });
  });

  app.get("/api/files/versions", (c) => {
    const t = target(c);
    if (t instanceof Response) return t;
    return c.json(store.fileVersions(t.rel));
  });

  app.get("/api/files/versions/:id", (c) => {
    const t = target(c);
    if (t instanceof Response) return t;
    const text = store.fileVersion(t.rel, Number(c.req.param("id")));
    return text === undefined ? c.json({ error: "version not found" }, 404) : c.json({ text, hash: hashText(text) });
  });
}

/** files this server just wrote (rel → hash), so the watcher doesn't report them twice */
const selfWrites = new Map<string, string>();

/** Report external edits of editable files (and project folders appearing/disappearing). */
export function watchHome(home = HOME): FSWatcher | null {
  const timers = new Map<string, NodeJS.Timeout>();
  try {
    return watch(home, { recursive: true, persistent: false }, (_ev, filename) => {
      if (!filename) return;
      const rel = filename.split(sep).join("/");
      if (rel.startsWith("data/") || rel.includes("/.trash/") || rel.startsWith(".trash/") || rel.includes(".tmp-")) return;
      if (rel.startsWith("projects/")) {
        const key = "projects";
        clearTimeout(timers.get(key));
        timers.set(
          key,
          setTimeout(() => broadcast({ type: "projects_changed" }), 200),
        );
      }
      if (!resolveEditable(rel, home)) return;
      clearTimeout(timers.get(rel));
      timers.set(
        rel,
        setTimeout(() => {
          const abs = join(home, rel);
          const hash = existsSync(abs) ? hashText(readFileSync(abs, "utf8")) : null;
          if (hash && selfWrites.get(rel) === hash) return;
          selfWrites.delete(rel);
          broadcast({ type: "file_changed", path: rel, hash });
        }, 150),
      );
    });
  } catch {
    return null; // live reload is a convenience
  }
}

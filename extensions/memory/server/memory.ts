// Memory (DESIGN.md §3.7): what chats are told about you, in plain Markdown files you can edit.
// ~/.myllama/memory.md goes into every chat; a project's memory.md into that project's chats. Each
// memory is a bullet line. You add to them by hand (Settings → Memory, the project's settings, or
// `/remember` in the composer), and models that call tools add with `remember`.
//   GET  /api/ext/memory?projectId=   what is remembered, for all chats and for that project
//   POST /api/ext/memory              { text, projectId? } remember one thing
import { estimateTokens, type MemoryView } from "@myllama/core";
import type { Hono } from "hono";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { HttpError, parse, withErrors } from "@myllama/extension-api/http";

const stripComments = (text: string) => text.replace(/<!--[\s\S]*?-->/g, "");

const HEADER = "<!-- Memory: one thing per line. Sent with every chat; edit or delete lines as you like. -->\n\n";
const PROJECT_HEADER = "<!-- Project memory: one thing per line. Sent with this project's chats. -->\n\n";

export class Memory {
  constructor(
    private readonly home: string,
    private readonly onChange?: () => void,
  ) {}

  /** The file, relative to the myllama home (for the editor) and absolute. */
  file(projectId: string | null): { rel: string; abs: string } {
    const rel = projectId ? `projects/${projectId}/memory.md` : "memory.md";
    return { rel, abs: join(this.home, rel) };
  }

  /** The remembered lines (bullets and plain lines alike), comments left out. */
  items(projectId: string | null): string[] {
    const { abs } = this.file(projectId);
    if (!existsSync(abs)) return [];
    return stripComments(readFileSync(abs, "utf8"))
      .split("\n")
      .map((l) => l.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").trim())
      .filter((l) => l && !l.startsWith("#"));
  }

  /** Add one thing (one line; repeated lines aren't added twice). Returns false when it was already there. */
  add(text: string, projectId: string | null): boolean {
    const line = text.replace(/\s+/g, " ").trim();
    if (!line) throw new HttpError(400, "nothing to remember");
    if (this.items(projectId).some((i) => i.toLowerCase() === line.toLowerCase())) return false;
    const { abs } = this.file(projectId);
    if (projectId && !existsSync(dirname(abs))) throw new HttpError(404, "project not found");
    mkdirSync(dirname(abs), { recursive: true });
    const before = existsSync(abs) ? readFileSync(abs, "utf8") : projectId ? PROJECT_HEADER : HEADER;
    writeFileSync(abs, `${before}${before.endsWith("\n") || !before ? "" : "\n"}- ${line}\n`);
    this.onChange?.();
    return true;
  }

  /** Put `text` in place of the line that reads `line` (case aside), keeping its bullet. False when it is gone. */
  replace(projectId: string | null, line: string, text: string): boolean {
    return this.rewrite(projectId, line, text.replace(/\s+/g, " ").trim() || null);
  }

  /** Take out the line that reads `line` (case aside). False when it is gone. */
  remove(projectId: string | null, line: string): boolean {
    return this.rewrite(projectId, line, null);
  }

  private rewrite(projectId: string | null, line: string, next: string | null): boolean {
    const { abs } = this.file(projectId);
    if (!existsSync(abs)) return false;
    const want = line.replace(/\s+/g, " ").trim().toLowerCase();
    const lines = readFileSync(abs, "utf8").split("\n");
    const at = lines.findIndex((l) => {
      const m = /^(\s*(?:[-*+]|\d+[.)])\s+)?(.*)$/.exec(l)!;
      return m[2]!.replace(/\s+/g, " ").trim().toLowerCase() === want;
    });
    if (at < 0) return false;
    const bullet = /^\s*(?:[-*+]|\d+[.)])\s+/.exec(lines[at]!)?.[0] ?? "- ";
    if (next) lines[at] = `${bullet}${next}`;
    else lines.splice(at, 1);
    writeFileSync(abs, lines.join("\n"));
    this.onChange?.();
    return true;
  }

  /** The memory block for a chat (null when there's nothing to tell); `reads`: other projects whose memory it sees (M45), by id and name. */
  block(
    projectId: string | null,
    reads: Array<{ id: string; name: string }> = [],
  ): { text: string; items: Array<{ label: string; tokens: number; file: string }> } | null {
    const all = this.items(null);
    const proj = projectId ? this.items(projectId) : [];
    const read = projectId ? reads.map((r) => ({ ...r, lines: this.items(r.id) })).filter((r) => r.lines.length) : [];
    if (!all.length && !proj.length && !read.length) return null;
    const parts = ["# Memory", "What the user asked you to remember (or you saved with the remember tool). Use it where it helps; don't recite it."];
    if (all.length) parts.push(`## About the user\n${all.map((i) => `- ${i}`).join("\n")}`);
    if (proj.length) parts.push(`## This project\n${proj.map((i) => `- ${i}`).join("\n")}`);
    for (const r of read) parts.push(`## From the project "${r.name}"\n${r.lines.map((i) => `- ${i}`).join("\n")}`);
    const items = [
      ...(all.length ? [{ label: `memory.md (${all.length})`, tokens: estimateTokens(all.join("\n")), file: this.file(null).rel }] : []),
      ...(proj.length ? [{ label: `Project memory (${proj.length})`, tokens: estimateTokens(proj.join("\n")), file: this.file(projectId).rel }] : []),
      ...read.map((r) => ({ label: `${r.name} memory (${r.lines.length})`, tokens: estimateTokens(r.lines.join("\n")), file: this.file(r.id).rel })),
    ];
    return { text: parts.join("\n\n"), items };
  }

  view(projectId: string | null, enabled: boolean): MemoryView {
    return {
      enabled,
      global: { file: this.file(null).rel, items: this.items(null) },
      project: projectId ? { file: this.file(projectId).rel, items: this.items(projectId) } : null,
    };
  }
}

const RememberBody = z.object({ text: z.string().trim().min(1).max(2000), projectId: z.string().nullable().optional() });

export function mountMemoryRoutes(app: Hono, ctx: { memory: Memory; enabled: () => boolean; projectExists: (id: string) => boolean }): void {
  const projectOf = (id: string | null | undefined) => {
    if (!id) return null;
    if (!ctx.projectExists(id)) throw new HttpError(404, "project not found");
    return id;
  };
  const get = withErrors<null>(async (c) => c.json(ctx.memory.view(projectOf(c.req.query("projectId")), ctx.enabled())));
  const post = withErrors<null>(async (c) => {
    const b = await parse(c, RememberBody);
    const pid = projectOf(b.projectId);
    const added = ctx.memory.add(b.text, pid);
    return c.json({ added, ...ctx.memory.view(pid, ctx.enabled()) });
  });
  app.get("/", (c) => get(c, null));
  app.post("/", (c) => post(c, null));
}

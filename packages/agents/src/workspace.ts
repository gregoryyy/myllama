// Workspace tools (ROAD.md §3 M22): agent mode for any model that calls tools. The chat's folder
// is the workspace: list_files, read_file, search_files, write_file, edit_file, run_command. Reads run
// by themselves; writes and commands ask first (config.yaml `tools:` can change that). Guardrails
// (guardrails.ts) check every call against the folder, the command rules and the hosts.
import { spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { BuiltIn, ToolContext, ToolResult } from "@myllama/tools/tools";
import { killGroup, OWN_GROUP } from "@myllama/common/processGroup";

export const WORKSPACE_TOOLS = ["list_files", "read_file", "search_files", "write_file", "edit_file", "run_command"];
const SKIP = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", ".next", ".cache", ".DS_Store"]);
const MAX_READ = 60_000;
const MAX_OUT = 30_000;

const there = (p: string) => {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
};

/** A path inside the workspace (relative to it, or absolute inside it), or an error saying why not. */
export function inside(cwd: string, p: string): { abs: string; rel: string } | { error: string } {
  const raw = (p ?? "").trim() || ".";
  if (raw.startsWith("~")) return { error: `${raw} is outside the working folder` };
  const abs = resolve(cwd, raw);
  // follow symlinks for what exists, so a link can't lead outside
  // the nearest part that exists, with its links resolved, plus the rest (a new file in a new folder)
  let base = abs;
  let rest = "";
  // lstat, not exists: a link to a place that doesn't exist yet is there, and must not be written through (M28)
  while (!there(base) && dirname(base) !== base) {
    rest = rest ? join(base.slice(dirname(base).length + 1), rest) : base.slice(dirname(base).length + 1);
    base = dirname(base);
  }
  let real: string;
  try {
    real = rest ? join(realpathSync(base), rest) : realpathSync(base);
  } catch {
    return { error: `${raw} is a link to a place that doesn't exist` };
  }
  const root = realpathSync(cwd);
  if (real !== root && !real.startsWith(root + sep)) return { error: `${raw} is outside the working folder` };
  return { abs: real, rel: relative(root, real) || "." };
}

function isText(buf: Buffer): boolean {
  const n = Math.min(buf.length, 4096);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return false;
  return true;
}

/** Files under a folder (skipping .git, node_modules…), up to `limit`. */
export function walk(root: string, start: string, limit = 2000): string[] {
  const out: string[] = [];
  const stack = [start];
  while (stack.length && out.length < limit) {
    const dir = stack.pop()!;
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (SKIP.has(e.name)) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) out.push(relative(root, p));
      if (out.length >= limit) break;
    }
  }
  return out.sort();
}

/** A unified diff of two texts (whole-file hunks; enough to see what an edit changes). */
export function simpleDiff(before: string, after: string, path: string): string {
  const a = before.split("\n");
  const b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }
  const ctx = 2;
  const from = Math.max(0, start - ctx);
  const lines = [`--- ${path}`, `+++ ${path}`, `@@ -${from + 1} +${from + 1} @@`];
  for (let i = from; i < start; i++) lines.push(` ${a[i]}`);
  for (let i = start; i <= endA; i++) lines.push(`-${a[i]}`);
  for (let i = start; i <= endB; i++) lines.push(`+${b[i]}`);
  for (let i = endA + 1; i <= Math.min(a.length - 1, endA + ctx); i++) lines.push(` ${a[i]}`);
  return lines.join("\n");
}

/** Run a command in the folder with sh; output (stdout and stderr together) and the exit code. */
export function runShell(
  command: string,
  cwd: string,
  timeoutSec: number,
  signal?: AbortSignal,
): Promise<{ out: string; code: number | null; timedOut: boolean }> {
  return new Promise((done) => {
    const child = spawn("/bin/sh", ["-c", command], { ...OWN_GROUP, cwd, env: { ...process.env, MYLLAMA_AGENT: "1" } });
    let out = "";
    let timedOut = false;
    const add = (c: Buffer) => {
      out += c.toString();
      if (out.length > MAX_OUT * 2) out = out.slice(-MAX_OUT * 2);
    };
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child);
    }, timeoutSec * 1000);
    const onAbort = () => killGroup(child);
    signal?.addEventListener("abort", onAbort);
    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      done({ out, code, timedOut });
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      done({ out: e.message, code: null, timedOut: false });
    });
  });
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const noFolder = (): ToolResult => ({ content: "There is no working folder in this chat (agent mode is off).", summary: "No working folder", isError: true });
const where = (ctx: ToolContext) => ctx.workspace?.cwd ?? null;

export function workspaceTools(): BuiltIn[] {
  return [
    {
      local: true,
      info: { name: "list_files", title: "List files", description: "The agent lists files in the chat's working folder." },
      def: {
        name: "list_files",
        description: "List the files in the working folder (or a subfolder), skipping .git, node_modules and build folders.",
        parameters: { type: "object", properties: { path: { type: "string", description: "a subfolder, relative to the working folder" } } },
      },
      async run(args, ctx) {
        const cwd = where(ctx);
        if (!cwd) return noFolder();
        const p = inside(cwd, str(args.path));
        if ("error" in p) return { content: p.error, summary: p.error, isError: true };
        const files = walk(realpathSync(cwd), p.abs, 1000);
        return {
          content: files.length ? `${files.length}${files.length >= 1000 ? "+" : ""} files:\n${files.join("\n")}` : "No files.",
          summary: `Listed ${files.length} file${files.length === 1 ? "" : "s"} in ${p.rel}`,
        };
      },
    },
    {
      local: true,
      info: { name: "read_file", title: "Read files", description: "The agent reads a file in the working folder." },
      def: {
        name: "read_file",
        description: "Read a text file in the working folder, whole or lines from–to (1-based).",
        parameters: { type: "object", properties: { path: { type: "string" }, from: { type: "number" }, to: { type: "number" } }, required: ["path"] },
      },
      async run(args, ctx) {
        const cwd = where(ctx);
        if (!cwd) return noFolder();
        const p = inside(cwd, str(args.path));
        if ("error" in p) return { content: p.error, summary: p.error, isError: true };
        if (!existsSync(p.abs) || !statSync(p.abs).isFile()) return { content: `No file ${p.rel}.`, summary: `No file ${p.rel}`, isError: true };
        const buf = readFileSync(p.abs);
        if (!isText(buf)) return { content: `${p.rel} isn't a text file.`, summary: `${p.rel} isn't text`, isError: true };
        let lines = buf.toString("utf8").split("\n");
        const from = Math.max(1, Math.floor(Number(args.from) || 1));
        const to = Math.min(lines.length, Math.floor(Number(args.to) || lines.length));
        lines = lines.slice(from - 1, to);
        let text = lines.map((l, i) => `${String(from + i).padStart(5)}  ${l}`).join("\n");
        if (text.length > MAX_READ) text = `${text.slice(0, MAX_READ)}\n… (cut; read a line range)`;
        return {
          content: `${p.rel}, lines ${from}–${to}:\n${text}`,
          summary: `Read ${p.rel}${from > 1 || to < lines.length + from - 1 ? ` (lines ${from}–${to})` : ""}`,
        };
      },
    },
    {
      local: true,
      info: { name: "search_files", title: "Search files", description: "The agent searches the text of files in the working folder." },
      def: {
        name: "search_files",
        description: "Search the working folder's text files for a regular expression (case-insensitive). Returns path:line: text, at most 200 matches.",
        parameters: {
          type: "object",
          properties: { pattern: { type: "string" }, path: { type: "string", description: "a subfolder to search in" } },
          required: ["pattern"],
        },
      },
      async run(args, ctx) {
        const cwd = where(ctx);
        if (!cwd) return noFolder();
        const p = inside(cwd, str(args.path));
        if ("error" in p) return { content: p.error, summary: p.error, isError: true };
        let re: RegExp;
        try {
          re = new RegExp(str(args.pattern), "i");
        } catch (err) {
          return { content: `Not a valid pattern: ${(err as Error).message}`, summary: "Invalid pattern", isError: true };
        }
        const root = realpathSync(cwd);
        const hits: string[] = [];
        for (const rel of walk(root, p.abs, 5000)) {
          const abs = join(root, rel);
          let buf: Buffer;
          try {
            if (statSync(abs).size > 2_000_000) continue;
            buf = readFileSync(abs);
          } catch {
            continue;
          }
          if (!isText(buf)) continue;
          const lines = buf.toString("utf8").split("\n");
          for (let i = 0; i < lines.length && hits.length < 200; i++) if (re.test(lines[i]!)) hits.push(`${rel}:${i + 1}: ${lines[i]!.trim().slice(0, 200)}`);
          if (hits.length >= 200) break;
        }
        return {
          content: hits.length ? hits.join("\n") : "No matches.",
          summary: `Searched for /${str(args.pattern)}/ · ${hits.length} match${hits.length === 1 ? "" : "es"}`,
        };
      },
    },
    {
      local: true,
      defaultPolicy: "ask",
      info: { name: "write_file", title: "Write files", description: "The agent creates or replaces a file in the working folder (asks first)." },
      def: {
        name: "write_file",
        description: "Create a file in the working folder, or replace it whole. For changes to an existing file use edit_file.",
        parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] },
      },
      async run(args, ctx) {
        const cwd = where(ctx);
        if (!cwd) return noFolder();
        const p = inside(cwd, str(args.path));
        if ("error" in p) return { content: p.error, summary: p.error, isError: true };
        const before = existsSync(p.abs) ? readFileSync(p.abs, "utf8") : "";
        mkdirSync(dirname(p.abs), { recursive: true });
        writeFileSync(p.abs, str(args.content));
        return {
          content: `Wrote ${p.rel} (${str(args.content).length} characters).\n${simpleDiff(before, str(args.content), p.rel).slice(0, 4000)}`,
          summary: `${before ? "Replaced" : "Created"} ${p.rel}`,
        };
      },
    },
    {
      local: true,
      defaultPolicy: "ask",
      info: { name: "edit_file", title: "Edit files", description: "The agent changes part of a file in the working folder (asks first)." },
      def: {
        name: "edit_file",
        description: "Replace one exact piece of text in a file with another. `old` must occur exactly once (add surrounding lines to make it unique).",
        parameters: {
          type: "object",
          properties: { path: { type: "string" }, old: { type: "string" }, new: { type: "string" } },
          required: ["path", "old", "new"],
        },
      },
      async run(args, ctx) {
        const cwd = where(ctx);
        if (!cwd) return noFolder();
        const p = inside(cwd, str(args.path));
        if ("error" in p) return { content: p.error, summary: p.error, isError: true };
        if (!existsSync(p.abs)) return { content: `No file ${p.rel}.`, summary: `No file ${p.rel}`, isError: true };
        const before = readFileSync(p.abs, "utf8");
        const old = str(args.old);
        const count = old ? before.split(old).length - 1 : 0;
        if (count !== 1)
          return {
            content: count ? `The text occurs ${count} times in ${p.rel}; include more context so it's unique.` : `The text isn't in ${p.rel}.`,
            summary: `Couldn't edit ${p.rel}`,
            isError: true,
          };
        const after = before.replace(old, str(args.new));
        writeFileSync(p.abs, after);
        return { content: `Edited ${p.rel}.\n${simpleDiff(before, after, p.rel).slice(0, 4000)}`, summary: `Edited ${p.rel}` };
      },
    },
    {
      local: true,
      defaultPolicy: "ask",
      info: { name: "run_command", title: "Run commands", description: "The agent runs a shell command in the working folder (asks first)." },
      def: {
        name: "run_command",
        description:
          "Run a shell command in the working folder (sh -c), e.g. tests or a build. Output and exit code come back. At most 120 seconds by default.",
        parameters: {
          type: "object",
          properties: { command: { type: "string" }, timeout: { type: "number", description: "seconds, at most 600" } },
          required: ["command"],
        },
      },
      async run(args, ctx) {
        const cwd = where(ctx);
        if (!cwd) return noFolder();
        const cmd = str(args.command).trim();
        if (!cmd) return { content: "No command.", summary: "No command", isError: true };
        const t = Math.min(600, Math.max(1, Number(args.timeout) || 120));
        const r = await runShell(cmd, realpathSync(cwd), t, ctx.signal);
        let out = r.out;
        if (out.length > MAX_OUT) out = `… (${out.length - MAX_OUT} characters cut)\n${out.slice(-MAX_OUT)}`;
        const code = r.timedOut ? `stopped after ${t} s` : `exit ${r.code}`;
        return {
          content: `$ ${cmd}\n${out}\n(${code})`,
          summary: `Ran \`${cmd.length > 60 ? `${cmd.slice(0, 57)}…` : cmd}\` · ${code}`,
          isError: r.timedOut || (r.code !== 0 && r.code !== null),
        };
      },
    },
  ];
}

/** Is this an absolute path or ~ (for command checks)? */
export const looksAbsolute = (s: string) => isAbsolute(s) || s.startsWith("~");

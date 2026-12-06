// Skill scripts in a sandbox (ROAD.md M32, GAPS.md G13): a skill's script runs only in agent mode,
// in the chat's folder, after you allow it, under macOS's sandbox-exec with a profile that denies the
// network and allows writing only in that folder and the temporary folders. Reading is allowed (the
// interpreters need their own files), except the places secrets live (M28); what a script prints
// goes back to the model. The same profile can wrap rule commands and MCP servers (M28): `sandbox: true`
// in rules.yaml or mcp.yaml (off by default), and always for the commands that come with a skill.
import { spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { extname, join } from "node:path";
import { DATA_DIR } from "@myllama/common/paths";
import type { BuiltIn, ToolContext } from "@myllama/tools/tools";
import { killGroup, OWN_GROUP } from "@myllama/common/processGroup";

export const SANDBOX = "/usr/bin/sandbox-exec";
const MAX_OUT = 20_000;

/** How each kind of script is run. */
const INTERPRETER: Record<string, string[]> = {
  ".py": ["python3"],
  ".sh": ["/bin/sh"],
  ".bash": ["/bin/bash"],
  ".js": ["node"],
  ".mjs": ["node"],
  ".ts": ["node"],
  ".rb": ["ruby"],
};

export const sandboxAvailable = () => process.platform === "darwin" && existsSync(SANDBOX);

const quote = (p: string) => `"${p.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
const both = (dirs: string[]) => [...new Set(dirs.flatMap((d) => [d, existsSync(d) ? realpathSync(d) : d]))];

/** Where secrets live: a sandboxed process may not read them (keys, sign-ins, myllama's own data). */
export function secretPlaces(home = homedir()): string[] {
  return [
    ...[".ssh", ".aws", ".gnupg", ".config/gh", ".config/gcloud", ".azure", ".kube", ".docker", ".netrc", ".npmrc", ".pypirc", ".git-credentials"].map((p) =>
      join(home, p),
    ),
    ...[
      "Library/Keychains",
      "Library/Cookies",
      "Library/Messages",
      "Library/Mail",
      "Library/Safari",
      "Library/Application Support/Google/Chrome",
      "Library/Application Support/Firefox",
    ].map((p) => join(home, p)),
    // myllama's database, the launch token, keys kept in a file (MYLLAMA_SECRETS=file)
    DATA_DIR,
  ];
}

/** Programs that ask macOS's services to run things outside the sandbox. */
const OUTSIDE = ["/usr/bin/open", "/usr/bin/osascript", "/usr/bin/osacompile", "/bin/launchctl", "/usr/bin/automator", "/usr/bin/shortcuts"];

export interface SandboxOptions {
  /** where it may write (its folder, temporary folders) */
  writable: string[];
  /** network allowed (default: none) */
  network?: boolean;
  /** what it may not read (default: secretPlaces()) */
  hidden?: string[];
}

/** The sandbox profile: everything a process may do, except the network (unless allowed), writing outside its folders, reading secrets, and starting programs outside the sandbox. */
export function sandboxProfile(o: SandboxOptions | string[]): string {
  const opt: SandboxOptions = Array.isArray(o) ? { writable: o } : o;
  const hidden = both(opt.hidden ?? secretPlaces());
  return [
    "(version 1)",
    "(allow default)",
    ...(opt.network ? [] : ["(deny network*)"]),
    "(deny file-write*)",
    `(allow file-write* ${both(opt.writable)
      .map((d) => `(subpath ${quote(d)})`)
      .join(" ")} (literal "/dev/null") (literal "/dev/zero") (literal "/dev/dtracehelper") (subpath "/dev/fd") (literal "/dev/tty"))`,
    ...(hidden.length ? [`(deny file-read* file-write* ${hidden.map((d) => `(subpath ${quote(d)})`).join(" ")})`] : []),
    `(deny process-exec ${OUTSIDE.map((p) => `(literal ${quote(p)})`).join(" ")})`,
  ].join("\n");
}

/** argv run inside the sandbox. */
export function sandboxArgv(argv: string[], o: SandboxOptions): string[] {
  return [SANDBOX, "-p", sandboxProfile(o), ...argv];
}

/** The environment a sandboxed process gets: what programs need to run, none of the server's keys. */
export function sandboxEnv(extra: Record<string, string> = {}): Record<string, string> {
  const keep = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TMPDIR"];
  const env: Record<string, string> = {};
  for (const k of keep) if (process.env[k]) env[k] = process.env[k]!;
  return { ...env, MYLLAMA_SANDBOX: "1", ...extra };
}

/** The temporary folders a sandboxed process may write in. */
export const TEMP_DIRS = [tmpdir(), "/private/tmp", "/private/var/folders"];

/** Run argv inside the sandbox in `cwd`; output (stdout and stderr), the exit code. */
export function runSandboxed(
  argv: string[],
  cwd: string,
  o: { timeoutSec: number; signal?: AbortSignal; env?: Record<string, string> },
): Promise<{ out: string; code: number | null; timedOut: boolean }> {
  const [cmd, ...args] = sandboxArgv(argv, { writable: [cwd, ...TEMP_DIRS] });
  return new Promise((done) => {
    const child = spawn(cmd!, args, { ...OWN_GROUP, cwd, env: sandboxEnv(o.env) });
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
    }, o.timeoutSec * 1000);
    const onAbort = () => killGroup(child);
    o.signal?.addEventListener("abort", onAbort);
    child.on("close", (code) => {
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", onAbort);
      done({ out, code, timedOut });
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      done({ out: e.message, code: null, timedOut: false });
    });
  });
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** The tool: a skill's script, run in the chat's folder inside the sandbox (asks first). */
export function skillScriptTool(): BuiltIn {
  return {
    local: true,
    defaultPolicy: "ask",
    info: {
      name: "run_skill_script",
      title: "Run skill scripts",
      description: "In agent mode, the model runs a script that comes with a skill, in the chat's folder, in a sandbox without network (asks first).",
    },
    def: {
      name: "run_skill_script",
      description:
        "Run a script that comes with a skill (a file listed by load_skill, e.g. scripts/fill.py) in the working folder. It runs in a sandbox: no network, and it can only write in the working folder. Output and exit code come back.",
      parameters: {
        type: "object",
        properties: {
          skill: { type: "string" },
          script: { type: "string", description: "the script's path inside the skill" },
          args: { type: "array", items: { type: "string" }, description: "arguments for the script" },
          timeout: { type: "number", description: "seconds, at most 600 (default 120)" },
        },
        required: ["skill", "script"],
      },
    },
    async run(args, ctx: ToolContext) {
      const cwd = ctx.workspace?.cwd;
      if (!cwd) return { content: "Skill scripts run only in agent mode, in the chat's folder.", summary: "No working folder", isError: true };
      if (!sandboxAvailable()) return { content: "Skill scripts need macOS's sandbox (sandbox-exec), which isn't here.", summary: "No sandbox", isError: true };
      const at = ctx.skills?.scriptPath?.(str(args.skill), str(args.script), ctx.projectId);
      if (!at?.ok) return { content: at?.text ?? "Skills aren't available.", summary: "Script not found", isError: true };
      const interp = INTERPRETER[extname(at.path).toLowerCase()];
      if (!interp)
        return {
          content: `${str(args.script)} isn't a script myllama can run (${Object.keys(INTERPRETER).join(", ")}).`,
          summary: "Not a script",
          isError: true,
        };
      const extra = Array.isArray(args.args) ? args.args.map(String) : [];
      const t = Math.min(600, Math.max(1, Number(args.timeout) || 120));
      const r = await runSandboxed([...interp, at.path, ...extra], realpathSync(cwd), {
        timeoutSec: t,
        signal: ctx.signal,
        env: { MYLLAMA_SKILL: str(args.skill), SKILL_DIR: at.dir },
      });
      let out = r.out;
      if (out.length > MAX_OUT) out = `… (${out.length - MAX_OUT} characters cut)\n${out.slice(-MAX_OUT)}`;
      const code = r.timedOut ? `stopped after ${t} s` : `exit ${r.code}`;
      const label = `${str(args.skill)}/${str(args.script)}`;
      return {
        content: `$ ${label} ${extra.join(" ")}\n${out}\n(${code}, sandboxed: no network, writes only in the working folder, no access to keys)`,
        summary: `Ran ${label} in the sandbox · ${code}`,
        isError: r.timedOut || (r.code !== 0 && r.code !== null),
      };
    },
  };
}

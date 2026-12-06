// Guardrails (ROAD.md §3 M22): limits myllama enforces on agents, workflows and chats alike,
// whatever the model says: the working folder (and folders you add), commands (deny and allow lists),
// hosts (for fetching and APIs) and a budget per answer (tokens, minutes, dollars). They run on the
// hook bus for myllama's tools, and through Claude Code's PreToolUse hook for its own tools.
import { homedir } from "node:os";
import { isAbsolute, normalize, resolve, sep } from "node:path";
import { globMatch } from "@myllama/common/glob";

export interface Guardrails {
  /** folders besides a chat's working folder that agents may use */
  folders: string[];
  commands: { allow: string[]; deny: string[] };
  hosts: { allow: string[]; deny: string[] };
  /** per answer; 0: no limit */
  budget: { tokens: number; minutes: number; usd: number };
}

export const DEFAULT_DENY = ["sudo *", "rm -rf /", "rm -rf /*", "rm -rf ~*", "*mkfs*", "* | sh", "* | bash", "*|sh", "*|bash", "chmod -R 777 /*"];

/** Where programs live: an absolute path there is a program or a system file, not "outside the folder". */
const SYSTEM = [
  "/bin/",
  "/usr/",
  "/opt/homebrew/",
  "/sbin/",
  "/dev/null",
  "/dev/stdin",
  "/dev/stdout",
  "/dev/stderr",
  "/tmp/",
  "/private/tmp/",
  "/var/folders/",
];

/** Tool arguments that name a file or folder, by tool. */
const PATH_ARGS: Record<string, string[]> = {
  list_files: ["path"],
  read_file: ["path"],
  search_files: ["path"],
  write_file: ["path"],
  edit_file: ["path"],
  // Claude Code's own tools
  Read: ["file_path"],
  Write: ["file_path"],
  Edit: ["file_path"],
  MultiEdit: ["file_path"],
  NotebookEdit: ["notebook_path"],
  Glob: ["path"],
  Grep: ["path"],
  LS: ["path"],
};
const COMMAND_ARGS: Record<string, string> = { run_command: "command", Bash: "command" };
const URL_ARGS: Record<string, string> = { web_fetch: "url", WebFetch: "url" };

function within(path: string, roots: string[]): boolean {
  const p = normalize(path);
  return roots.some((r) => p === r || p.startsWith(r.endsWith(sep) ? r : r + sep));
}

/**
 * The words of a command that look like paths: absolute, ~ and $HOME, or climbing out with .. anywhere
 * in them (`a/../../x`), also after an option's = (`--out=/etc/x`).
 */
export function commandPaths(cmd: string): string[] {
  const out: string[] = [];
  for (let w of cmd.replace(/\$\{?HOME\}?(?=\/|\b)/g, "~").split(/[\s;|&()<>`'"{}]+/)) {
    w = w.replace(/^(?:-{1,2}[\w-]+|[A-Za-z_]\w*)=(?=[~/.])/, "");
    if (/^(?:~|\/(?!\/))/.test(w) || /(?:^|\/)\.\.(?:\/|$)/.test(w)) out.push(w);
  }
  return out;
}

/** Words that run what follows them: `env X=1 sudo …` is still sudo. */
const PREFIX = /^(?:(?:[A-Za-z_]\w*=\S*|env|exec|command|nohup|time|nice|builtin|\S*\/env)\s+)+/;

/**
 * The simple commands in a command line (M28): split at ; && || | & and line breaks, and inside $( ),
 * backticks and `sh -c '…'`, each without the words that only run it (env, exec, VAR=…). A deny
 * rule matches if it matches the whole line or any of these. A guardrail is a second line of defence:
 * the shell can always say a thing in a way no pattern foresees; asking before a command is the first.
 */
export function commandParts(cmd: string): string[] {
  const parts: string[] = [];
  const add = (s: string) => {
    for (const raw of s.split(/\n|;|&&|\|\||\||&|\$\(|`|\)/)) {
      const p = raw.trim().replace(PREFIX, "").trim();
      if (!p) continue;
      parts.push(p);
      const inner = /^(?:\S*\/)?(?:ba|z|da|k)?sh\s+(?:-\w+\s+)*-c\s+(['"])([\s\S]*)\1\s*$/.exec(p);
      if (inner) add(inner[2]!);
    }
  };
  add(cmd);
  return parts;
}

/** Whether a command line pipes something into a shell (`curl … | sh`), however it's spaced. */
const PIPE_TO_SHELL = /\|\s*(?:\S*\/)?(?:sudo\s+)?(?:env\s+)?(?:ba|z|da|k)?sh\b(?!\S)/;

/** Why this call is outside the guardrails, or null when it's fine. `cwd`: the chat's working folder. */
export function checkCall(g: Guardrails, cwd: string | null, call: { name: string; arguments: Record<string, unknown> }): string | null {
  const roots = [cwd, ...g.folders].filter((x): x is string => !!x).map((r) => resolve(r.replace(/^~(?=\/|$)/, homedir())));
  // files and folders
  for (const key of PATH_ARGS[call.name] ?? []) {
    const v = call.arguments[key];
    if (typeof v !== "string" || !v.trim() || !cwd) continue;
    const abs = resolve(cwd, v.replace(/^~(?=\/|$)/, homedir()));
    if (!within(abs, roots)) return `${v} is outside the working folder`;
  }
  // commands
  const ck = COMMAND_ARGS[call.name];
  const cmd = ck ? call.arguments[ck] : undefined;
  if (typeof cmd === "string" && cmd.trim()) {
    const c = cmd.trim();
    const deny = [...DEFAULT_DENY, ...g.commands.deny];
    const parts = commandParts(c);
    const hit = deny.find((d) => globMatch(d, c) || parts.some((p) => globMatch(d, p)));
    if (hit) return `the command matches “${hit}”, which isn't allowed`;
    if (PIPE_TO_SHELL.test(c)) return "the command pipes into a shell, which isn't allowed";
    // with an allow list, every command in the line must be on it
    if (g.commands.allow.length && !parts.every((p) => g.commands.allow.some((a) => globMatch(a, p))))
      return "the command isn't on the list of allowed commands";
    if (cwd) {
      // a command may not reach outside the folder (absolute paths, ~, cd ..)
      if (/(^|[;&|]\s*)cd\s+(\.\.|\/|~)/.test(c) && !roots.some((r) => c.includes(r))) return "the command leaves the working folder (cd)";
      for (const p of commandPaths(c)) {
        const abs = resolve(cwd, p.replace(/^~(?=\/|$)/, homedir()));
        if (within(abs, roots)) continue;
        if (isAbsolute(p) && SYSTEM.some((s) => (abs + (abs.endsWith("/") ? "" : "/")).startsWith(s) || abs === s.replace(/\/$/, ""))) continue;
        return `the command uses ${p}, which is outside the working folder`;
      }
    }
  }
  // hosts
  const uk = URL_ARGS[call.name];
  const url = uk ? call.arguments[uk] : undefined;
  if (typeof url === "string" && url && (g.hosts.allow.length || g.hosts.deny.length)) {
    let host = "";
    try {
      host = new URL(url).hostname;
    } catch {
      return "not a valid URL";
    }
    const deny = g.hosts.deny.find((h) => globMatch(h, host));
    if (deny) return `${host} is a host agents may not use`;
    if (g.hosts.allow.length && !g.hosts.allow.some((h) => globMatch(h, host))) return `${host} isn't on the list of allowed hosts`;
  }
  return null;
}

/** `/goal [--tokens N] [--minutes M] [--usd D] text`: the goal and its own budget (M22). */
export function parseGoal(text: string): { goal: string; budget: Partial<Guardrails["budget"]> } | null {
  const m = /^\/goal\s+([\s\S]+)$/i.exec(text.trim());
  if (!m) return null;
  let rest = m[1]!;
  const budget: Partial<Guardrails["budget"]> = {};
  for (;;) {
    const f = /^--(tokens|minutes|usd)\s+(\d+(?:\.\d+)?)(?:\s+|$)/.exec(rest);
    if (!f) break;
    budget[f[1] as "tokens" | "minutes" | "usd"] = Number(f[2]);
    rest = rest.slice(f[0].length);
  }
  return rest.trim() ? { goal: rest.trim(), budget } : null;
}

/** The note that turns a message into a goal: keep working with the tools until it's reached. */
export function goalNote(goal: string, budget: Partial<Guardrails["budget"]>): string {
  const limits = [
    budget.tokens && `${budget.tokens.toLocaleString("en-US")} tokens`,
    budget.minutes && `${budget.minutes} minutes`,
    budget.usd && `$${budget.usd}`,
  ].filter(Boolean);
  return (
    `This is a goal to work towards, not a single question: ${goal}\n` +
    "Plan the steps, then use the tools step by step until the goal is reached or you're stuck; don't stop to ask unless you must. " +
    `${limits.length ? `The budget is ${limits.join(", ")}. ` : ""}When you finish, start your answer with "Goal reached." or "Goal not reached." and say what you did and what's left.`
  );
}

/** Why an answer has to stop (its budget is used up), or null. */
export function overBudget(g: Guardrails, used: { tokens: number; ms: number; usd: number }): string | null {
  const b = g.budget;
  if (b.tokens && used.tokens >= b.tokens) return `it used ${used.tokens.toLocaleString("en-US")} tokens (the limit is ${b.tokens.toLocaleString("en-US")})`;
  if (b.minutes && used.ms >= b.minutes * 60_000) return `it ran for ${Math.round(used.ms / 60_000)} minutes (the limit is ${b.minutes})`;
  if (b.usd && used.usd >= b.usd) return `it cost $${used.usd.toFixed(2)} (the limit is $${b.usd})`;
  return null;
}

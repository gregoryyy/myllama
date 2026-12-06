// Rules (ROAD.md §2 M18): fixed rules that myllama enforces around a chat turn, whatever the
// model says. They live in ~/.myllama/rules.yaml, a project's rules.yaml (its chats only) and a skill's
// rules.yaml (while that skill is loaded in the chat). Each rule fires on one event:
//   before_send   the request about to go to the model   block · rewrite · note · command
//   before_tool   a tool call the model made              block · ask · rewrite · command
//   after_tool    what the tool returned                   block · rewrite · command
//   after_answer  the finished answer                      note · command
// and may be limited to a tool (glob), a project, a skill, or text matching a regex. Every firing
// shows in the answer.
import { spawn } from "node:child_process";
import { existsSync, readdirSync, type FSWatcher } from "node:fs";
import { dirname, join } from "node:path";
import type { RuleFiring, RuleInfo } from "@myllama/core";
import { z } from "zod";
import { HOME } from "@myllama/common/paths";
import { readYaml, watchFile } from "@myllama/common/yamlFile";
import { globMatch } from "@myllama/common/glob";
import { sandboxArgv, sandboxAvailable, sandboxEnv, TEMP_DIRS } from "./sandbox.ts";
import { killGroup, OWN_GROUP } from "@myllama/common/processGroup";

export const RULES_FILE = join(HOME, "rules.yaml");

const EVENTS = ["before_send", "before_tool", "after_tool", "after_answer"] as const;
export type RuleEvent = (typeof EVENTS)[number];
const ACTIONS: Record<RuleEvent, string[]> = {
  before_send: ["block", "rewrite", "note", "command"],
  before_tool: ["block", "ask", "rewrite", "command"],
  after_tool: ["block", "rewrite", "command"],
  after_answer: ["note", "command"],
};

const RuleSchema = z.object({
  name: z.string().min(1),
  on: z.enum(EVENTS),
  action: z.enum(["block", "ask", "rewrite", "note", "command"]),
  /** tool name, * as wildcard (mcp__github__*, api__*) */
  tool: z.string().optional(),
  /** a regular expression (case-insensitive) the text must contain */
  match: z.string().optional(),
  /** only in this project's chats */
  project: z.string().optional(),
  /** only while this skill is loaded in the chat */
  skill: z.string().optional(),
  /** what the model (block, note) or you (ask) are told */
  message: z.string().optional(),
  /** rewrite: what `match` is replaced with ($1… for groups) */
  replace: z.string().optional(),
  /** command: run with sh in ~/.myllama; the event as JSON on stdin */
  command: z.string().optional(),
  /** command: seconds before it's stopped (default 10) */
  timeout: z.number().positive().max(120).optional(),
  /**
   * command: run it in macOS's sandbox (M28): no writes outside the temporary folders, no access to
   * keys, no network unless `{ network: true }`. A skill's commands always run so.
   */
  sandbox: z.union([z.boolean(), z.object({ network: z.boolean().default(false) })]).optional(),
  enabled: z.boolean().default(true),
});
type RawRule = z.infer<typeof RuleSchema>;
export type Rule = RawRule & { source: string /** a skill's folder, for its rules */; skillDir?: string };

const FileSchema = z.object({ rules: z.array(z.unknown()).default([]) }).nullable();
/** rules.yaml's shape, for the editor's problems (M33) */
export const RULES_FILE_SCHEMA = FileSchema;

/** One file's rules, with a message per rule that couldn't be read. */
export function parseRules(data: unknown, source: string): { rules: Rule[]; errors: string[] } {
  const errors: string[] = [];
  const rules: Rule[] = [];
  const file = FileSchema.safeParse(data ?? { rules: [] });
  if (!file.success) return { rules, errors: [`${source}: expected "rules:" with a list`] };
  (file.data?.rules ?? []).forEach((raw, i) => {
    const r = RuleSchema.safeParse(raw);
    const label = `${source}, rule ${(raw as { name?: string } | null)?.name ?? i + 1}`;
    if (!r.success) return void errors.push(`${label}: ${r.error.issues.map((x) => `${x.path.join(".") || "rule"}: ${x.message}`).join("; ")}`);
    const rule = r.data;
    if (!ACTIONS[rule.on].includes(rule.action))
      return void errors.push(`${label}: "${rule.action}" doesn't work on ${rule.on} (use ${ACTIONS[rule.on].join(", ")})`);
    if (rule.action === "rewrite" && (!rule.match || rule.replace === undefined)) return void errors.push(`${label}: rewrite needs match and replace`);
    if (rule.action === "command" && !rule.command) return void errors.push(`${label}: command needs a command`);
    if (rule.match) {
      try {
        new RegExp(rule.match, "iu");
      } catch (err) {
        return void errors.push(`${label}: match: ${(err as Error).message}`);
      }
    }
    rules.push({ ...rule, source });
  });
  return { rules, errors };
}

/** `mcp__github__*` → a regex; no wildcard: the exact name. */
export { globMatch };

export interface RuleScope {
  event: RuleEvent;
  projectId: string | null;
  /** skills loaded in this chat */
  skills: string[];
  tool?: string;
}

/** What a command answered. */
interface CommandReply {
  decision?: "allow" | "deny" | "ask";
  message?: string;
  /** before_tool: the arguments to use instead */
  arguments?: Record<string, unknown>;
  /** before_send / after_tool / after_answer: the text to use instead */
  text?: string;
}

/** How a rule's command runs in the sandbox, or null when it runs as you (M28). */
export function ruleSandbox(r: Pick<Rule, "sandbox" | "skillDir">): { network: boolean; writable: string[] } | null {
  if (!r.sandbox) return null;
  return { network: typeof r.sandbox === "object" && r.sandbox.network, writable: [...TEMP_DIRS, ...(r.skillDir ? [r.skillDir] : [])] };
}

/** Run a rule's command: the event as JSON on stdin; exit 2 denies (stderr is the reason); stdout may be a JSON reply. */
export function runCommand(
  command: string,
  input: unknown,
  timeoutSec = 10,
  cwd = HOME,
  sandbox: { network: boolean; writable: string[] } | null = null,
): Promise<CommandReply & { error?: string }> {
  return new Promise((resolve) => {
    if (sandbox && !sandboxAvailable()) return resolve({ error: "the rule runs in macOS's sandbox (sandbox-exec), which isn't here" });
    const argv = sandbox ? sandboxArgv(["/bin/sh", "-c", command], sandbox) : ["/bin/sh", "-c", command];
    const env = sandbox ? sandboxEnv({ MYLLAMA_RULE: "1" }) : { ...process.env, MYLLAMA_RULE: "1" };
    const child = spawn(argv[0]!, argv.slice(1), { ...OWN_GROUP, cwd: existsSync(cwd) ? cwd : undefined, stdio: ["pipe", "pipe", "pipe"], env });
    let out = "";
    let err = "";
    const timer = setTimeout(() => killGroup(child), timeoutSec * 1000);
    child.stdout.on("data", (c: Buffer) => (out = (out + c.toString()).slice(-200_000)));
    child.stderr.on("data", (c: Buffer) => (err = (err + c.toString()).slice(-4000)));
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ error: e.message });
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (signal) return resolve({ error: `stopped after ${timeoutSec} s` });
      if (code === 2) return resolve({ decision: "deny", message: err.trim() || "denied by the rule's command" });
      if (code !== 0) return resolve({ error: `exit ${code}${err.trim() ? `: ${err.trim().split("\n").pop()}` : ""}` });
      const t = out.trim();
      if (!t) return resolve({ decision: "allow" });
      try {
        const j = JSON.parse(t) as CommandReply;
        resolve(typeof j === "object" && j ? j : { decision: "allow" });
      } catch {
        resolve({ decision: "allow", message: t.slice(0, 500) });
      }
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(JSON.stringify(input));
  });
}

export class Rules {
  private cache = new Map<string, { rules: Rule[]; errors: string[] }>();
  private watchers: FSWatcher[] = [];
  /** the last firings, newest first (Settings → Rules) */
  readonly log: RuleFiring[] = [];

  constructor(
    private readonly opts: {
      file?: string;
      /** a project's rules.yaml */
      projectFile: (projectId: string) => string;
      /** a skill's rules.yaml (null: no such skill) */
      skillFile: (skill: string, projectId: string | null) => string | null;
      onChange?: () => void;
    },
  ) {}

  get file(): string {
    return this.opts.file ?? RULES_FILE;
  }

  private load(file: string, source: string, cache = true): { rules: Rule[]; errors: string[] } {
    const hit = cache ? this.cache.get(file) : undefined;
    if (hit) return hit;
    let r: { rules: Rule[]; errors: string[] };
    if (!existsSync(file)) r = { rules: [], errors: [] };
    else {
      try {
        r = parseRules(readYaml(file), source);
      } catch (err) {
        r = { rules: [], errors: [`${source}: ${(err as Error).message}`] };
      }
    }
    if (cache) this.cache.set(file, r);
    return r;
  }

  /** The rules that can apply in a chat: global, its project's, its loaded skills'. */
  forChat(projectId: string | null, skills: string[]): Rule[] {
    const out = [...this.load(this.file, "rules.yaml").rules];
    if (projectId)
      out.push(
        ...this.load(this.opts.projectFile(projectId), `projects/${projectId}/rules.yaml`).rules.map((r) => ({ ...r, project: r.project ?? projectId })),
      );
    for (const s of skills) {
      const f = this.opts.skillFile(s, projectId);
      // skill files aren't watched: read them each time (they're small)
      // a skill's commands come from whoever wrote the skill: always in the sandbox, without network (M28)
      if (f)
        out.push(...this.load(f, `skill ${s}`, false).rules.map((r) => ({ ...r, skill: r.skill ?? s, sandbox: { network: false }, skillDir: dirname(f) })));
    }
    return out.filter((r) => r.enabled);
  }

  /** Rules for an event in a scope, before looking at the text. */
  matching(scope: RuleScope): Rule[] {
    return this.forChat(scope.projectId, scope.skills).filter(
      (r) =>
        r.on === scope.event &&
        (!r.project || r.project === scope.projectId) &&
        (!r.skill || scope.skills.includes(r.skill)) &&
        (!r.tool || (scope.tool !== undefined && globMatch(r.tool, scope.tool))),
    );
  }

  /** Every rule file's rules and problems (Settings → Rules). */
  view(projectIds: string[]): RuleInfo {
    const files = [{ file: "rules.yaml", ...this.load(this.file, "rules.yaml") }];
    for (const id of projectIds) {
      const f = this.opts.projectFile(id);
      if (existsSync(f)) files.push({ file: `projects/${id}/rules.yaml`, ...this.load(f, `projects/${id}/rules.yaml`) });
    }
    return {
      rules: files.flatMap((f) =>
        f.rules.map((r) => ({
          name: r.name,
          on: r.on,
          action: r.action,
          tool: r.tool,
          match: r.match,
          project: r.project,
          skill: r.skill,
          message: r.message,
          enabled: r.enabled,
          source: r.source,
        })),
      ),
      errors: files.flatMap((f) => f.errors),
      log: this.log.slice(0, 50),
    };
  }

  record(f: RuleFiring): void {
    this.log.unshift(f);
    if (this.log.length > 200) this.log.length = 200;
  }

  invalidate(): void {
    this.cache.clear();
    this.opts.onChange?.();
  }

  /** Watch rules.yaml and the projects folder (project and skill files are re-read when they change). */
  watch(projectsDir: string): void {
    for (const w of this.watchers) w.close();
    this.watchers = [];
    const w = watchFile(this.file, () => this.invalidate(), 200);
    if (w) this.watchers.push(w);
    if (existsSync(projectsDir))
      for (const id of readdirSync(projectsDir)) {
        const pw = watchFile(join(projectsDir, id, "rules.yaml"), () => this.invalidate(), 200);
        if (pw) this.watchers.push(pw);
      }
  }
}

/** Does the rule's regex match this text (no regex: always). */
export function textMatches(rule: Rule, text: string): boolean {
  return !rule.match || new RegExp(rule.match, "iu").test(text);
}

/** Apply a rewrite rule to a string. */
export function rewrite(rule: Rule, text: string): string {
  return rule.match ? text.replace(new RegExp(rule.match, "giu"), rule.replace ?? "") : text;
}

/** Apply a rewrite rule to every string in a JSON value (tool arguments). */
export function rewriteDeep<T>(rule: Rule, value: T): T {
  if (typeof value === "string") return rewrite(rule, value) as T;
  if (Array.isArray(value)) return value.map((v) => rewriteDeep(rule, v)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rewriteDeep(rule, v)])) as T;
  return value;
}

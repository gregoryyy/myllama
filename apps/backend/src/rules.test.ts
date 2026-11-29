import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { globMatch, parseRules, rewrite, rewriteDeep, Rules, runCommand, textMatches } from "./rules.ts";

describe("rules", () => {
  it("reads rules and explains the ones it can't use", () => {
    const { rules, errors } = parseRules(
      {
        rules: [
          { name: "no intranet", on: "before_tool", tool: "web_fetch", match: "intranet\\.example", action: "block", message: "Internal hosts are off limits." },
          { name: "bad action", on: "after_answer", action: "block" },
          { name: "no replace", on: "after_tool", action: "rewrite", match: "x" },
          { name: "bad regex", on: "before_send", action: "block", match: "(" },
          { name: "off", on: "before_send", action: "note", message: "x", enabled: false },
        ],
      },
      "rules.yaml",
    );
    expect(rules.map((r) => r.name)).toEqual(["no intranet", "off"]);
    expect(errors).toHaveLength(3);
    expect(errors[0]).toMatch(/"block" doesn't work on after_answer/);
    expect(errors[1]).toMatch(/rewrite needs match and replace/);
    expect(errors[2]).toMatch(/match:/);
    expect(parseRules({ rules: "nope" }, "x.yaml").errors[0]).toMatch(/expected "rules:"/);
  });

  it("matches tools by glob, text by regex, and rewrites strings deep in arguments", () => {
    expect(globMatch("mcp__github__*", "mcp__github__create_issue")).toBe(true);
    expect(globMatch("web_fetch", "web_fetch_more")).toBe(false);
    const r = parseRules({ rules: [{ name: "iban", on: "after_tool", action: "rewrite", match: "DE\\d{20}", replace: "[IBAN]" }] }, "r").rules[0]!;
    expect(textMatches(r, "pay de89370400440532013000")).toBe(true);
    expect(rewrite(r, "DE89370400440532013000 and DE89370400440532013001")).toBe("[IBAN] and [IBAN]");
    expect(rewriteDeep(r, { a: ["DE89370400440532013000"], n: 3 })).toEqual({ a: ["[IBAN]"], n: 3 });
  });

  it("applies global rules everywhere, a project's in its chats, a skill's while it's loaded", () => {
    const dir = mkdtempSync(join(tmpdir(), "myllama-rules-"));
    writeFileSync(join(dir, "rules.yaml"), "rules:\n  - name: global\n    on: before_tool\n    action: ask\n");
    mkdirSync(join(dir, "projects", "deal"), { recursive: true });
    writeFileSync(join(dir, "projects", "deal", "rules.yaml"), "rules:\n  - name: deal only\n    on: before_tool\n    tool: web_*\n    action: block\n");
    mkdirSync(join(dir, "skill"), { recursive: true });
    writeFileSync(join(dir, "skill", "rules.yaml"), "rules:\n  - name: skill rule\n    on: after_answer\n    action: note\n    message: Check the numbers.\n");
    const rules = new Rules({ file: join(dir, "rules.yaml"), projectFile: (id) => join(dir, "projects", id, "rules.yaml"), skillFile: (s) => (s === "audit" ? join(dir, "skill", "rules.yaml") : null) });
    const names = (projectId: string | null, skills: string[], event: "before_tool" | "after_answer", tool?: string) => rules.matching({ event, projectId, skills, tool }).map((r) => r.name);
    expect(names(null, [], "before_tool", "web_fetch")).toEqual(["global"]);
    expect(names("deal", [], "before_tool", "web_fetch")).toEqual(["global", "deal only"]);
    expect(names("deal", [], "before_tool", "calculator")).toEqual(["global"]);
    expect(names(null, [], "after_answer")).toEqual([]);
    expect(names(null, ["audit"], "after_answer")).toEqual(["skill rule"]);
    expect(rules.view(["deal"]).rules.map((r) => r.source)).toEqual(["rules.yaml", "projects/deal/rules.yaml"]);
  });

  it("runs a rule's command: exit 2 denies, JSON on stdout answers, other failures are reported", async () => {
    expect(await runCommand("cat >/dev/null; echo 'not you' >&2; exit 2", {})).toEqual({ decision: "deny", message: "not you" });
    expect(await runCommand(`python3 -c 'import json,sys; e=json.load(sys.stdin); print(json.dumps({"decision":"ask","arguments":{"q":e["arguments"]["q"].upper()}}))'`, { arguments: { q: "hi" } })).toEqual({
      decision: "ask",
      arguments: { q: "HI" },
    });
    expect(await runCommand("cat >/dev/null", {})).toEqual({ decision: "allow" });
    expect((await runCommand("exit 3", {})).error).toMatch(/exit 3/);
    expect((await runCommand("sleep 5", {}, 0.2)).error).toMatch(/stopped/);
  });
});

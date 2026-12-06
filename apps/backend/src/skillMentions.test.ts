import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { skillMentions, userMessage } from "./context/attachments.ts";
import { projectSkillSwitch } from "./features/tools.ts";
import { resourceFileName } from "./routes/mcpRoutes.ts";
import { Skills } from "./skills.ts";

describe("@skill and project switches (M32)", () => {
  it("finds @names and puts the skills named in front of the message", () => {
    expect(skillMentions("Use @pdf-forms and (@notes) but not me@example.com")).toEqual(["pdf-forms", "notes"]);
    const skillText = (n: string) => (n === "pdf-forms" ? "# Skill: pdf-forms\nFill PDF forms." : null);
    const m = userMessage("Please @pdf-forms this, @nobody too", [], { skillText }).message.content;
    expect(m).toMatch(
      /^# Skill: pdf-forms\nFill PDF forms\.\n\n---\nThe user mentioned @pdf-forms: follow this skill \(above\) for this message:\n\nPlease @pdf-forms this, @nobody too$/,
    );
    expect(userMessage("No mention here", [], { skillText }).message.content).toBe("No mention here");
  });

  it("turn a skill on or off for one project, over the global switch", () => {
    const base = mkdtempSync(join(tmpdir(), "myllama-m32s-"));
    for (const n of ["notes", "pdf-forms"]) {
      mkdirSync(join(base, "skills", n), { recursive: true });
      writeFileSync(join(base, "skills", n, "SKILL.md"), `---\nname: ${n}\ndescription: ${n} skill\n---\nDo ${n}.`);
    }
    const switches: Record<string, { off: string[]; on: string[] }> = { a: { off: ["notes"], on: [] }, b: { off: [], on: ["pdf-forms"] } };
    const skills = new Skills(
      () => [{ dir: join(base, "skills"), kind: "myllama", depth: 1 }],
      () => ["pdf-forms"],
      undefined,
      undefined,
      (id) => switches[id] ?? null,
    );
    const on = (p?: string) => skills.enabled(p).map((s) => s.name);
    expect(on()).toEqual(["notes"]);
    expect(on("a")).toEqual([]);
    expect(on("b")).toEqual(["notes", "pdf-forms"]);
    expect(skills.list("b").find((s) => s.name === "pdf-forms")?.projectSwitch).toBe("on");
    expect(projectSkillSwitch({ off: ["notes"], on: [] }, "notes", true)).toEqual({ off: [], on: ["notes"] });
    expect(projectSkillSwitch({ off: ["notes"], on: [] }, "notes", null)).toEqual({ off: [], on: [] });
  });

  it("names an attached resource after it, with an extension its type implies", () => {
    expect(resourceFileName("Team readme", "text/markdown")).toBe("Team readme.md");
    expect(resourceFileName("report.pdf", "application/pdf")).toBe("report.pdf");
    expect(resourceFileName("../../etc", "text/plain")).toBe("etc.txt");
  });
});

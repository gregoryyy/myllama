import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ToolContext } from "@myllama/tools/tools";
import { sandboxAvailable, skillScriptTool } from "./sandbox.ts";

/** a skill folder with one script, and a chat folder to run it in */
function setup(script: string) {
  const base = mkdtempSync(join(tmpdir(), "myllama-sbx-"));
  const skill = join(base, "skill");
  const work = join(base, "work");
  mkdirSync(join(skill, "scripts"), { recursive: true });
  mkdirSync(work);
  writeFileSync(join(skill, "scripts", "run.mjs"), script);
  const ctx = {
    signal: new AbortController().signal,
    workspace: { cwd: work },
    skills: {
      loadText: () => ({ ok: false as const, text: "" }),
      readFile: () => ({ ok: false, text: "" }),
      scriptPath: (_n: string, p: string) => (p === "scripts/run.mjs" ? { ok: true as const, path: join(skill, p), dir: skill } : { ok: false as const, text: "no such file" }),
    },
  } as unknown as ToolContext;
  return { work, ctx };
}
const run = (ctx: ToolContext, args: string[] = []) => skillScriptTool().run({ skill: "demo", script: "scripts/run.mjs", args }, ctx);

describe.runIf(sandboxAvailable())("skill scripts in the sandbox (M32)", () => {
  it("run in the chat's folder and write there", async () => {
    const { work, ctx } = setup(`import { writeFileSync } from "node:fs"; writeFileSync("out.txt", "made " + process.argv[2]); console.log("wrote", process.env.SKILL_DIR ? "with SKILL_DIR" : "");`);
    const r = await run(ctx, ["it"]);
    expect(r).toMatchObject({ isError: false, summary: "Ran demo/scripts/run.mjs in the sandbox · exit 0" });
    expect(r.content).toContain("wrote with SKILL_DIR");
    expect(readFileSync(join(work, "out.txt"), "utf8")).toBe("made it");
  }, 30_000);

  it("can't write outside the chat's folder", async () => {
    const outside = join(homedir(), `.myllama-sandbox-test-${process.pid}`);
    const { ctx } = setup(`import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(outside)}, "x");`);
    try {
      const r = await run(ctx);
      expect(r.isError).toBe(true);
      expect(r.content).toMatch(/EPERM|operation not permitted/i);
      expect(existsSync(outside)).toBe(false);
    } finally {
      rmSync(outside, { force: true });
    }
  }, 30_000);

  it("has no network, not even to this machine", async () => {
    const srv = createServer((_q, res) => res.end("hello")).listen(0, "127.0.0.1");
    await new Promise((r) => srv.once("listening", r));
    const port = (srv.address() as { port: number }).port;
    const { ctx } = setup(`const r = await fetch("http://127.0.0.1:${port}/").then((x) => x.text(), (e) => "blocked: " + (e.cause?.code ?? e.message)); console.log(r);`);
    try {
      const r = await run(ctx);
      expect(r.content).toMatch(/blocked: (EPERM|ECONNREFUSED|EACCES)/);
      expect(r.content).not.toContain("hello");
    } finally {
      srv.close();
    }
  }, 30_000);

  it("needs agent mode and a script of the skill", async () => {
    const { ctx } = setup("console.log(1)");
    expect(await skillScriptTool().run({ skill: "demo", script: "scripts/run.mjs" }, { ...ctx, workspace: undefined })).toMatchObject({ isError: true, summary: "No working folder" });
    expect(await skillScriptTool().run({ skill: "demo", script: "../../etc/passwd" }, ctx)).toMatchObject({ isError: true, content: "no such file" });
  });
});

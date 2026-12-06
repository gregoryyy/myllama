import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ToolContext } from "@myllama/tools/tools";
import { spawn, spawnSync } from "node:child_process";
import { sandboxArgv, sandboxAvailable, sandboxEnv, secretPlaces, skillScriptTool } from "./sandbox.ts";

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
      scriptPath: (_n: string, p: string) =>
        p === "scripts/run.mjs" ? { ok: true as const, path: join(skill, p), dir: skill } : { ok: false as const, text: "no such file" },
    },
  } as unknown as ToolContext;
  return { work, ctx };
}
const run = (ctx: ToolContext, args: string[] = []) => skillScriptTool().run({ skill: "demo", script: "scripts/run.mjs", args }, ctx);

describe.runIf(sandboxAvailable())("skill scripts in the sandbox (M32)", () => {
  it("run in the chat's folder and write there", async () => {
    const { work, ctx } = setup(
      `import { writeFileSync } from "node:fs"; writeFileSync("out.txt", "made " + process.argv[2]); console.log("wrote", process.env.SKILL_DIR ? "with SKILL_DIR" : "");`,
    );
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
    const { ctx } = setup(
      `const r = await fetch("http://127.0.0.1:${port}/").then((x) => x.text(), (e) => "blocked: " + (e.cause?.code ?? e.message)); console.log(r);`,
    );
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
    expect(await skillScriptTool().run({ skill: "demo", script: "scripts/run.mjs" }, { ...ctx, workspace: undefined })).toMatchObject({
      isError: true,
      summary: "No working folder",
    });
    expect(await skillScriptTool().run({ skill: "demo", script: "../../etc/passwd" }, ctx)).toMatchObject({ isError: true, content: "no such file" });
  });
});

describe("the sandbox's profile (M28)", () => {
  it("hides where secrets live and passes none of the server's keys", () => {
    const places = secretPlaces("/Users/x");
    expect(places).toContain("/Users/x/.ssh");
    expect(places).toContain("/Users/x/Library/Keychains");
    expect(places.some((p) => p.endsWith("/data"))).toBe(true);
    process.env.MYLLAMA_TEST_KEY = "sk-test";
    try {
      expect(sandboxEnv({ A: "1" })).toMatchObject({ A: "1", MYLLAMA_SANDBOX: "1" });
      expect(sandboxEnv()).not.toHaveProperty("MYLLAMA_TEST_KEY");
    } finally {
      delete process.env.MYLLAMA_TEST_KEY;
    }
  });

  it.runIf(sandboxAvailable())(
    "can't read a hidden place or start programs outside it; network only when allowed",
    async () => {
      const base = mkdtempSync(join(tmpdir(), "myllama-sbx-"));
      const secret = join(base, "secret");
      mkdirSync(secret);
      writeFileSync(join(secret, "key"), "sk-hidden");
      const run = (argv: string[], network = false) => {
        const [cmd, ...args] = sandboxArgv(argv, { writable: [base], hidden: [secret], network });
        return spawnSync(cmd!, args, { encoding: "utf8", env: sandboxEnv() });
      };
      const read = run(["/bin/cat", join(secret, "key")]);
      expect(read.stdout).not.toContain("sk-hidden");
      expect(read.stderr).toMatch(/not permitted/i);
      expect(run(["/bin/cat", "/etc/hosts"]).status).toBe(0);
      const open = run(["/usr/bin/open", "-h"]);
      expect(open.status).not.toBe(0);
      const srv = createServer((_q, res) => res.end("hello")).listen(0, "127.0.0.1");
      await new Promise((r) => srv.once("listening", r));
      const port = (srv.address() as { port: number }).port;
      // asynchronously: the server answers from this process
      const curl = (network: boolean) =>
        new Promise<string>((done) => {
          const [cmd, ...args] = sandboxArgv(["/usr/bin/curl", "-s", "--max-time", "5", `http://127.0.0.1:${port}/`], { writable: [base], network });
          const p = spawn(cmd!, args, { env: sandboxEnv() });
          let out = "";
          p.stdout.on("data", (b: Buffer) => (out += b.toString()));
          p.on("close", () => done(out));
        });
      try {
        expect(await curl(false)).not.toContain("hello");
        expect(await curl(true)).toBe("hello");
      } finally {
        srv.close();
      }
    },
    30_000,
  );
});

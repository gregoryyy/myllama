import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { writeAtomic } from "./atomicWrite.ts";
import { expandHome } from "./paths.ts";

describe("writing files atomically", () => {
  it("leaves only the file, with the mode asked for", () => {
    const dir = mkdtempSync(join(tmpdir(), "myllama-atomic-"));
    const p = join(dir, "secrets.env");
    writeAtomic(p, "a=1\n", { mode: 0o600 });
    writeAtomic(p, "a=2\n", { mode: 0o600 });
    expect(readFileSync(p, "utf8")).toBe("a=2\n");
    expect(readdirSync(dir)).toEqual(["secrets.env"]);
    if (process.platform !== "win32") expect(statSync(p).mode & 0o777).toBe(0o600);
  });
});

describe("expandHome", () => {
  it("expands ~ and ~/ only", () => {
    expect(expandHome("~")).toBe(homedir());
    expect(expandHome("~/docs")).toBe(join(homedir(), "docs"));
    expect(expandHome("~other/docs")).toBe("~other/docs");
    expect(expandHome("rel/path")).toBe("rel/path");
  });
});

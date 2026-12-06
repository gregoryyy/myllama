import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { killGroup, OWN_GROUP } from "./processGroup.ts";

describe("process groups", () => {
  it.runIf(process.platform !== "win32")("stop a shell and the commands it started at once", async () => {
    const child = spawn("/bin/sh", ["-c", "sleep 30; echo late"], { ...OWN_GROUP, stdio: ["ignore", "pipe", "pipe"] });
    const t0 = Date.now();
    const closed = new Promise<NodeJS.Signals | null>((r) => child.on("close", (_code, signal) => r(signal)));
    setTimeout(() => killGroup(child), 100);
    expect(await closed).toBe("SIGKILL");
    expect(Date.now() - t0).toBeLessThan(5000);
  });
});

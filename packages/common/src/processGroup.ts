// Commands run with `sh -c` (rules, the agent's run_command, skill scripts) start their own
// processes. Stopping only the shell leaves those running and keeps its output pipes open, so a
// timeout or a stop wouldn't take effect until they finished. Each command gets its own process
// group, and stopping it kills the whole group.
import type { ChildProcess } from "node:child_process";

/** spawn() options that make the child the leader of its own process group (not on Windows). */
export const OWN_GROUP = { detached: process.platform !== "win32" } as const;

/** Kill a child started with OWN_GROUP and everything it started. */
export function killGroup(child: ChildProcess): void {
  if (OWN_GROUP.detached && child.pid) {
    try {
      process.kill(-child.pid, "SIGKILL");
      return;
    } catch {
      // the group is gone already: kill the child itself below
    }
  }
  child.kill("SIGKILL");
}

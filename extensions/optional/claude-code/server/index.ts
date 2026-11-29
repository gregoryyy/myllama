// Claude Code (Claude plan) as a provider extension (M35). At your own risk: see the manifest's `risk` and
// docs/research/open-source-licensing.md. Added with `just extension add claude-code`.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { defineExtension } from "@myllama/extension-api/server";
import { ClaudeCodeProvider } from "./claudeCode.ts";

const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

/** The user's own `claude` on the PATH, so the SDK runs it instead of the copy it bundles. */
function installedClaude(): string | undefined {
  try {
    return execFileSync("/usr/bin/which", ["claude"], { encoding: "utf8" }).trim() || undefined;
  } catch {
    return undefined;
  }
}

export default defineExtension({
  providers: (ctx) => [
    {
      type: "claude-code",
      create: (entry) =>
        new ClaudeCodeProvider({ id: entry.id, cwd: join(ctx.home, "claude-code"), executable: str(entry.options.binary) ?? installedClaude() }),
    },
  ],
});

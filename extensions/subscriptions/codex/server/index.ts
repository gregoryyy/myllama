// Codex (ChatGPT plan) as a provider extension (M35). At your own risk: see the manifest's `risk` and
// docs/research/open-source-licensing.md. Added with `just extension add codex`.
import { join } from "node:path";
import { defineExtension } from "@myllama/extension-api/server";
import { CodexProvider } from "./codex.ts";

const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

export default defineExtension({
  providers: (ctx) => [
    {
      type: "codex",
      create: (entry) =>
        new CodexProvider({ id: entry.id, cwd: join(ctx.home, "codex"), executable: str(entry.options.binary) }),
    },
  ],
});

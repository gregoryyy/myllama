// Mistral Vibe (Mistral plan) as a provider extension (M35). At your own risk: see the manifest's `risk` and
// docs/research/open-source-licensing.md. Added with `just extension add vibe`.
import { join } from "node:path";
import { defineExtension } from "@myllama/extension-api/server";
import { VibeProvider } from "./vibe.ts";

const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

export default defineExtension({
  providers: (ctx) => [
    {
      type: "vibe",
      create: (entry) =>
        new VibeProvider({
          id: entry.id,
          cwd: join(ctx.home, "vibe"),
          executable: str(entry.options.binary),
          models: Array.isArray(entry.options.models)
            ? entry.options.models.filter((m): m is string => typeof m === "string" && !!m.trim()).map((m) => m.trim())
            : undefined,
          contextWindow: typeof entry.options.contextWindow === "number" ? entry.options.contextWindow : undefined,
        }),
    },
  ],
});

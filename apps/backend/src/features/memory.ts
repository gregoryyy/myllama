// Memory (DESIGN.md §6.4a): memory.md and a project's memory.md go into chats (the `context` hook),
// models that call tools can add with `remember`, and Settings → Memory edits them.
import { broadcast } from "@myllama/kernel/events";
import type { Feature } from "../kernel/feature.ts";
import { Memory, mountMemoryRoutes } from "../memory.ts";

export function memoryFeature(): Feature {
  let memory: Memory;
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  return {
    id: "memory",
    title: "Memory",
    optional: true,
    init() {
      memory = new Memory(undefined, () => broadcast({ type: "memory_changed" }));
    },
    hooks: (k) => ({
      context: (s) => (k.settings.config.memoryEnabled ? { memory: memory.block(s.projectId) } : null),
      offer_tools: (s) => {
        if (k.settings.config.memoryEnabled) s.want.add("remember");
      },
    }),
    tools: (k) => [
      {
        local: true,
        info: { name: "remember", title: "Memory", description: "The model saves something you want remembered in later chats (Settings → Memory)." },
        def: {
          name: "remember",
          description:
            "Save one lasting fact about the user, their preferences or their work, for later chats: when they ask you to remember something, or tell you something that will clearly matter again. " +
            'One short sentence in the third person ("Prefers metric units"). Not for passing details of this chat. scope "project" keeps it to this project\'s chats.',
          parameters: {
            type: "object",
            properties: {
              fact: { type: "string", description: "what to remember, one short sentence" },
              scope: { type: "string", enum: ["all", "project"], description: "all chats (default), or only this project's" },
            },
            required: ["fact"],
          },
        },
        async run(args, ctx) {
          const fact = str(args.fact);
          if (!fact) return { content: "Missing fact.", summary: "Nothing to remember", isError: true };
          if (!k.settings.config.memoryEnabled) return { content: "Memory is turned off.", summary: "Memory is off", isError: true };
          const pid = args.scope === "project" ? (ctx.projectId ?? null) : null;
          const where = pid ? "this project's memory" : "memory";
          return memory.add(fact, pid)
            ? { content: `Saved to ${where}.`, summary: `Remembered (${where}): ${fact}` }
            : { content: `Already remembered (${where}).`, summary: `Already remembered: ${fact}` };
        },
      },
    ],
    routes: (app, k) => mountMemoryRoutes(app, { memory, enabled: () => k.settings.config.memoryEnabled, projectExists: (id) => k.projects.exists(id) }),
  };
}

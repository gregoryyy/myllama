// Memory (DESIGN.md §3.4a): memory.md and a project's memory.md go into chats (the `context` hook),
// models that call tools can add with `remember`, and Settings → Memory edits them.
import { defineExtension } from "@myllama/extension-api/server";
import { Memory, mountMemoryRoutes } from "./memory.ts";

let memory: Memory;
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export default defineExtension({
  init(ctx) {
    memory = new Memory(ctx.home, () => ctx.broadcast({ type: "memory_changed" }));
    // memory suggestions (agent-memory) check these lines too, and an accepted update rewrites one
    ctx.provide("memoryFile", {
      items: (pid) => memory.items(pid),
      replace: (pid, line, text) => memory.replace(pid, line, text),
      remove: (pid, line) => memory.remove(pid, line),
      add: (pid, line) => memory.add(line, pid),
    });
  },
  hooks: (ctx) => ({
    context: (s) => {
      if (!ctx.config().memoryEnabled) return null;
      // a project that reads others (M45) sees their memory.md too
      const reads = s.projectId ? ctx.projects.reads(s.projectId).map((id) => ({ id, name: ctx.projects.info(id)?.name ?? id })) : [];
      return { memory: memory.block(s.projectId, reads) };
    },
    offer_tools: (s) => {
      if (ctx.config().memoryEnabled) s.want.add("remember");
    },
  }),
  tools: (ctx) => [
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
      async run(args, tc) {
        const fact = str(args.fact);
        if (!fact) return { content: "Missing fact.", summary: "Nothing to remember", isError: true };
        if (!ctx.config().memoryEnabled) return { content: "Memory is turned off.", summary: "Memory is off", isError: true };
        const pid = args.scope === "project" ? (tc.projectId ?? null) : null;
        const where = pid ? "this project's memory" : "memory";
        return memory.add(fact, pid)
          ? { content: `Saved to ${where}.`, summary: `Remembered (${where}): ${fact}` }
          : { content: `Already remembered (${where}).`, summary: `Already remembered: ${fact}` };
      },
    },
  ],
  routes: (app, ctx) => mountMemoryRoutes(app, { memory, enabled: () => ctx.config().memoryEnabled, projectExists: (id) => ctx.projects.exists(id) }),
});

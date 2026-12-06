// ⌘K in the editor (ROAD.md M33): the chat's model rewrites a selection as you ask ("shorter", "in
// German"), masked like the chat and counted as an editor command, and the editor shows the result to
// replace the selection with.
import { z } from "zod";
import type { ChatMessage } from "@myllama/core";
import { HttpError, parse, withErrors } from "./http.ts";
import type { ChatCtx } from "./models.ts";

const Body = z.object({
  text: z.string().min(1).max(100_000),
  instruction: z.string().trim().min(1).max(2000),
  modelRef: z.string().min(3),
  conversationId: z.string().nullable().optional(),
  /** a chat not created yet: its project and privacy switches (M28), so it is masked as it will be */
  projectId: z.string().nullable().optional(),
  pseudonymize: z.boolean().nullable().optional(),
  mask: z.boolean().nullable().optional(),
});

export function rewritePrompt(text: string, instruction: string): ChatMessage[] {
  return [
    {
      role: "system",
      content:
        "You rewrite a passage of a document as the user asks. Reply with the rewritten passage only: no preamble, no quotes or code fences around it, " +
        "no comment after it. Keep its format (Markdown, a table, code) unless asked to change it, and its language unless asked to translate.",
    },
    { role: "user", content: `How to rewrite it: ${instruction}\n\nThe passage:\n<passage>\n${text}\n</passage>` },
  ];
}

/** The reply without thinking, and without fences a model may still put around it. */
export function cleanRewrite(reply: string, original: string): string {
  let t = reply.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  const fenced = /^```[\w-]*\n([\s\S]*?)\n```$/.exec(t);
  if (fenced && !original.trimStart().startsWith("```")) t = fenced[1]!;
  t = t.replace(/^<passage>\n?|\n?<\/passage>$/g, "");
  // keep the selection's own leading and trailing line breaks
  const lead = /^\s*/.exec(original)![0];
  const trail = /\s*$/.exec(original)![0];
  return `${lead}${t.trim()}${trail}`;
}

export const handleRewrite = withErrors<ChatCtx>(async (c, ctx) => {
  const b = await parse(c, Body);
  const conv = b.conversationId ? ctx.store.getConversation(b.conversationId) : undefined;
  if (b.conversationId && !conv) throw new HttpError(404, "conversation not found");
  // a chat not created yet: masked as it will be (M28)
  const draft = { projectId: b.projectId ?? null, pseudonymize: b.pseudonymize ?? null, mask: b.mask ?? null };
  const out = await ctx.calls.ask(b.modelRef, rewritePrompt(b.text, b.instruction), {
    kind: "editor",
    conversation: conv ?? draft,
    effort: "off",
    signal: c.req.raw.signal,
    timeoutMs: 5 * 60_000,
  });
  if (!out.trim()) throw new HttpError(503, "the model returned nothing");
  return c.json({ text: cleanRewrite(out, b.text) });
});

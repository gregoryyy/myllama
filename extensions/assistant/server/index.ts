// The personal assistant (ROAD.md M45): a project mode. Its chats answer only from the user's own
// facts (the project's knowledge graph and the graphs and memory of the projects it reads, plus what
// integrations add), cite each one, and say when the facts don't answer. They run on local models
// unless the project allows online ones, which then always get names and identifiers masked. After
// each answer, a report says what it used, which sentences nothing backs, and what left this Mac.
import { parseModelRef, type AssistantReport, type ContentPart, type Conversation, type WebSource } from "@myllama/core";
import { defineExtension, type ExtensionContext } from "@myllama/extension-api/server";
import { checkAnswer, strictInstructions } from "./check.ts";

/** A project's assistant settings, when it is in assistant mode. */
const assistantOf = (ctx: ExtensionContext, projectId: string | null | undefined) => (projectId ? ctx.projects.info(projectId) : null);

/** Why an assistant chat may not send to this provider now, or null. */
export function sendRule(
  p: { assistant: { on: boolean; online: boolean } | null; pseudonymize: boolean; mask: boolean } | null,
  conv: Pick<Conversation, "pseudonymize" | "mask">,
  billing: "local" | "api" | "subscription",
): string | null {
  if (!p?.assistant?.on || billing === "local") return null;
  if (!p.assistant.online)
    return "This is an assistant project: it answers with local models only. Pick a local model, or allow online models in the project's settings.";
  const names = conv.pseudonymize ?? p.pseudonymize;
  const ids = conv.mask ?? p.mask;
  if (!names || !ids)
    return "In an assistant project, online models get names and identifiers masked: turn Mask on for this chat (names and identifiers) to send it online.";
  return null;
}

/** The report for an answer. */
export function reportFor(
  a: {
    text: string;
    parts: ContentPart[];
    params: { facts?: { first: number; last: number }; withheld?: string[]; graph?: string[]; privacy?: { names: boolean; mask: boolean } } | undefined;
  },
  model: { ref: string; provider: string; local: boolean },
): AssistantReport {
  const sources: WebSource[] = a.parts.find((p): p is Extract<ContentPart, { type: "sources" }> => p.type === "sources")?.results ?? [];
  const checked = checkAnswer(a.text, { sources, facts: a.params?.facts ?? null, entities: a.params?.graph ?? [] });
  return {
    model: { ref: model.ref, local: model.local },
    sent: model.local ? null : { provider: model.provider, masked: { names: !!a.params?.privacy?.names, identifiers: !!a.params?.privacy?.mask } },
    withheld: a.params?.withheld ?? [],
    ...checked,
  };
}

export default defineExtension({
  hooks: (ctx) => ({
    // strict answers in an assistant project's chats
    context: (s) => (assistantOf(ctx, s.projectId)?.assistant?.on ? { instructions: strictInstructions(new Date()) } : null),
    // local models only, unless the project allows online ones (then masked)
    before_send: ({ conversation, providerId }) => {
      const why = sendRule(assistantOf(ctx, conversation.projectId), conversation, ctx.models.billing(providerId));
      return why ? { block: why } : undefined;
    },
    // what the answer used, what nothing backs, what left this Mac
    after_answer: ({ conversation, nodeId, text, parts }) => {
      if (!assistantOf(ctx, conversation.projectId)?.assistant?.on) return;
      const node = ctx.chats.getNode(nodeId);
      if (!node?.modelRef || !text.trim()) return;
      const provider = parseModelRef(node.modelRef).provider;
      const report = reportFor(
        { text, parts: parts ?? [], params: node.params },
        { ref: node.modelRef, provider, local: ctx.models.billing(provider) === "local" },
      );
      return { parts: [{ type: "assistant_report", report }] };
    },
  }),
});

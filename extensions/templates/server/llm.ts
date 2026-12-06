// A model call outside a chat: masked like the project's chats when the model is online, held to the
// project's budget and counted as the template's (ctx.models.ask).
import type { ChatMessage } from "@myllama/core";
import type { ExtensionContext } from "@myllama/extension-api/server";

/** One model call's text. */
export function ask(ctx: ExtensionContext, projectId: string, modelRef: string, messages: ChatMessage[], signal: AbortSignal): Promise<string> {
  return ctx.models.ask(modelRef, messages, { kind: "template", projectId, signal });
}

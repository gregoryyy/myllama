// A model call outside a chat, masked like the project's chats when the model is online.
import type { ChatEvent, ChatMessage } from "@myllama/core";
import type { ExtensionContext } from "@myllama/extension-api/server";
import { privacyChat } from "@myllama/privacy/pseudonyms";

/** One model call's text, masked like the project's chats when the model is online. */
export async function ask(ctx: ExtensionContext, projectId: string, modelRef: string, messages: ChatMessage[], signal: AbortSignal): Promise<string> {
  const m = await ctx.models.resolve(modelRef);
  const pseudo = ctx.models.billing(m.providerId) === "local" ? null : ctx.privacy.forRequest(projectId, m.providerId);
  const opts = ctx.models.options(m.ref);
  let text = "";
  let error: string | undefined;
  const events: AsyncIterable<ChatEvent> = privacyChat(pseudo, (r, s) => m.provider.chat(r, s))(
    { model: m.modelId, messages, keepAlive: opts.keepAlive, options: { numCtx: opts.numCtx, temperature: opts.temperature, maxOutputTokens: opts.maxOutputTokens } },
    AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)]),
  );
  for await (const ev of events) {
    if (ev.type === "text_delta") text += ev.text;
    else if (ev.type === "done" && (ev.stopReason === "error" || ev.stopReason === "refusal")) error = ev.error ?? ev.stopReason;
  }
  if (error && !text) throw new Error(`the model failed: ${error}`);
  return text;
}


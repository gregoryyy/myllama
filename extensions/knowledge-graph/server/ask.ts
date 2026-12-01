// One model, asked one prompt at a time: what the graph's extraction (M15) and its wiki (M44) share.
// A local model is asked directly; an online one sees names masked, as in chats. Usage is recorded
// like a chat's, as extraction.
import type { ChatEvent, ChatRequest, ModelInfo, Usage } from "@myllama/core";
import type { ExtensionContext } from "@myllama/extension-api/server";
import { privacyChat } from "@myllama/privacy/pseudonyms";
import { usageEvent } from "@myllama/stats/usage";

export type Chat = (req: ChatRequest, signal: AbortSignal) => AsyncIterable<ChatEvent>;

export interface ModelCall {
  ref: string;
  rm: { modelId: string; providerId: string; model: ModelInfo };
  chat: Chat;
  local: boolean;
  opts: { numCtx?: number; keepAlive?: string };
}

/** Get a model ready to be asked. */
export async function modelCall(ctx: ExtensionContext, ref: string): Promise<ModelCall> {
  const rm = await ctx.models.resolve(ref);
  const local = ctx.models.billing(rm.providerId) === "local";
  const chat: Chat = local ? (r, s) => rm.provider.chat(r, s) : privacyChat(ctx.privacy.forRequest(null, rm.providerId), (r, s) => rm.provider.chat(r, s));
  return { ref, rm, chat, local, opts: ctx.models.options(ref) };
}

/** Ask once (temperature 0, no thinking) and return the reply's text. */
export async function askText(ctx: ExtensionContext, m: ModelCall, prompt: string, signal: AbortSignal, maxOutputTokens = 4096): Promise<string> {
  let text = "";
  let usage: Usage | null = null;
  for await (const ev of m.chat(
    {
      model: m.rm.modelId,
      messages: [{ role: "user", content: prompt }],
      effort: "off",
      options: { temperature: 0, numCtx: m.opts.numCtx, maxOutputTokens },
      keepAlive: m.opts.keepAlive,
    },
    signal,
  )) {
    if (ev.type === "text_delta") text += ev.text;
    else if (ev.type === "usage") usage = ev.usage;
    else if (ev.type === "done" && ev.stopReason === "error") throw new Error(ev.error ?? "the model failed");
  }
  if (usage)
    ctx.chats.insertUsage(
      usageEvent(
        { provider: m.rm.providerId, modelRef: m.ref, kind: "extraction", billing: ctx.models.billing(m.rm.providerId), contextWindow: m.rm.model.contextWindow },
        usage,
        { contextUsedAtSend: usage.inputTokens },
      ),
    );
  return text;
}

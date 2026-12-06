// One model, asked one prompt at a time: what the graph's extraction (M15) and its wiki (M44) share.
// The call goes through ctx.models.ask: an online model sees names masked, as in chats, a used-up
// budget stops it, and its usage is recorded as extraction.
import type { ModelInfo } from "@myllama/core";
import type { ExtensionContext } from "@myllama/extension-api/server";

export interface ModelCall {
  ref: string;
  rm: { modelId: string; providerId: string; model: ModelInfo };
  local: boolean;
}

/** Get a model ready to be asked. */
export async function modelCall(ctx: ExtensionContext, ref: string): Promise<ModelCall> {
  const rm = await ctx.models.resolve(ref);
  return { ref, rm, local: ctx.models.billing(rm.providerId) === "local" };
}

/** Ask once (temperature 0, no thinking) and return the reply's text. */
export function askText(ctx: ExtensionContext, m: ModelCall, prompt: string, signal: AbortSignal, maxOutputTokens = 4096): Promise<string> {
  return ctx.models.ask(m.ref, [{ role: "user", content: prompt }], { kind: "extraction", effort: "off", temperature: 0, maxOutputTokens, signal });
}

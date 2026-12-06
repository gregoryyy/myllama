// The local model memory reads chats with (M39, M40): the one set in Settings → General → Memory,
// else the chat's when it is local, else a small local one. Never an online model: what it reads is
// the user's own conversation.
import type { ChatMessage } from "@myllama/core";
import type { ExtensionContext } from "@myllama/extension-api/server";
import { pickDetectionModel } from "@myllama/privacy/nameFinder";

/** The model to use, or null when there is no local one. Throws when the one set isn't local. */
export async function memoryModel(ctx: ExtensionContext, chatModel: string | null): Promise<string | null> {
  const { models } = ctx;
  const set = ctx.config().memoryExtract.model;
  const local = async (ref: string) => {
    try {
      return models.billing((await models.resolve(ref)).providerId) === "local";
    } catch {
      return false;
    }
  };
  if (set) {
    if (!(await local(set))) throw new Error(`${set} isn't a local model (memory suggestions use local models only)`);
    return set;
  }
  if (chatModel && (await local(chatModel))) return chatModel;
  const all = await models.list();
  return pickDetectionModel(all, (m) => models.billing(m.provider) === "local", null)?.ref ?? null;
}

/**
 * Ask once (temperature 0, no thinking, five minutes at most) and return the reply's text. The model
 * is local (memoryModel), so nothing is masked and no budget applies; the usage is counted as memory.
 */
export function askMemoryModel(ctx: ExtensionContext, ref: string, messages: ChatMessage[], maxOutputTokens = 2000): Promise<string> {
  return ctx.models.ask(ref, messages, { kind: "memory", privacy: null, budget: false, effort: "off", temperature: 0, maxOutputTokens, timeoutMs: 5 * 60_000 });
}

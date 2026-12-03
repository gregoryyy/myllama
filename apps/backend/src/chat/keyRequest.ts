// A key asked for in the chat (ROAD.md M46): a tool (learning an API) needs a service's key. The
// answer shows a row with a key field; what you type goes straight to the Keychain through the tool's
// `store`, and the tool (and so the model) only hears whether a key was given.
import { randomUUID } from "node:crypto";
import type { ServerChatEvent, ToolCallRecord } from "@myllama/core";
import { requestApproval, type ToolContext } from "@myllama/tools/tools";

export interface KeyTurn {
  writer: { parts: Array<{ type: "tool_call"; call: ToolCallRecord } | { type: string }> };
  send: (e: ServerChatEvent) => Promise<void>;
  signal: AbortSignal;
}

/** The askSecret callback a chat's tools get. Waits up to 15 minutes (getting a key can take a while). */
export function keyAsker(t: KeyTurn): NonNullable<ToolContext["askSecret"]> {
  return async (req) => {
    const rec: ToolCallRecord = {
      id: `key-${randomUUID()}`,
      name: "api_key",
      arguments: { service: req.title },
      status: "running",
      summary: `${req.title} needs a key: ${req.label}`,
    };
    t.writer.parts.push({ type: "tool_call", call: rec });
    const a = requestApproval(AbortSignal.any([t.signal, req.signal]), 15 * 60_000, req.store);
    await t.send({ type: "tool", call: { ...rec }, approval: { id: a.id, secret: { label: req.label, url: req.url ?? null } } });
    const ok = await a.decision;
    rec.status = ok ? "done" : "denied";
    rec.summary = ok ? `${req.title}: key saved to the Keychain` : `${req.title}: no key given`;
    await t.send({ type: "tool", call: { ...rec } });
    return ok;
  };
}

// MCP sampling (ROAD.md M32): an MCP server, while one of its tools runs in a chat, asks for a model
// answer. myllama shows the request as a row in the answer and asks first (Allow, Deny, or Allow for
// this chat: this server then samples without asking until the server restarts myllama); the chat's
// own model answers, masked like the chat and counted as sampling, and the server gets the text back.
import { randomUUID } from "node:crypto";
import type { ChatMessage, ServerChatEvent, ToolCallRecord } from "@myllama/core";
import type { NameMap } from "@myllama/privacy/pseudonyms";
import type { ModelCalls } from "@myllama/extension-api/server";
import { approvalRemembered, requestApproval, type ToolContext } from "@myllama/tools/tools";
import type { ResolvedModel } from "./models.ts";

/** servers allowed to sample without asking, per chat (in memory: a restart asks again) */
const allowed = new Map<string, Set<string>>();

export interface SamplingTurn {
  conversationId: string;
  rm: ResolvedModel;
  pseudo: NameMap | null;
  /** how the model is asked: with the chat's masking, counted as sampling */
  calls: ModelCalls;
  writer: { parts: Array<{ type: "tool_call"; call: ToolCallRecord } | { type: string }> };
  send: (e: ServerChatEvent) => Promise<void>;
  signal: AbortSignal;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** The sampling callback a chat's MCP tool calls get. */
export function sampler(t: SamplingTurn): NonNullable<ToolContext["sample"]> {
  return async (req) => {
    const last = req.messages.at(-1)?.text ?? "";
    const rec: ToolCallRecord = {
      id: `sampling-${randomUUID()}`,
      name: "mcp_sampling",
      arguments: {
        server: req.server,
        prompt: clip(last, 2000),
        ...(req.systemPrompt ? { system: clip(req.systemPrompt, 500) } : {}),
        maxTokens: req.maxTokens,
      },
      status: "running",
      summary: `${req.server} asks ${t.rm.model.displayName ?? t.rm.ref} for an answer`,
    };
    t.writer.parts.push({ type: "tool_call", call: rec });
    if (!allowed.get(t.conversationId)?.has(req.server)) {
      const a = requestApproval(AbortSignal.any([t.signal, req.signal]));
      await t.send({ type: "tool", call: { ...rec }, approval: { id: a.id, remember: true } });
      const ok = await a.decision;
      if (ok && approvalRemembered(a.id)) allowed.set(t.conversationId, new Set([...(allowed.get(t.conversationId) ?? []), req.server]));
      if (!ok) {
        rec.status = "denied";
        rec.summary = `${req.server} asked for a model answer: declined`;
        await t.send({ type: "tool", call: { ...rec } });
        throw new Error("The user declined the request for a model answer.");
      }
    }
    await t.send({ type: "tool", call: { ...rec } });
    const t0 = performance.now();
    const messages: ChatMessage[] = [
      ...(req.systemPrompt ? [{ role: "system" as const, content: req.systemPrompt }] : []),
      ...req.messages.map((m) => ({ role: m.role, content: m.text })),
    ];
    let text = "";
    let stop = "end";
    // the chat's masking; part of the chat's answer, so a budget only warns (in the composer), as for the answer itself
    const events = t.calls.stream(
      t.rm.ref,
      { messages, effort: "off", options: { maxOutputTokens: req.maxTokens, temperature: req.temperature } },
      { kind: "sampling", conversation: { id: t.conversationId }, privacy: t.pseudo, budget: false, signal: AbortSignal.any([t.signal, req.signal]) },
    );
    try {
      for await (const ev of events) {
        if (ev.type === "text_delta") text += ev.text;
        else if (ev.type === "done") {
          stop = ev.stopReason;
          if (ev.stopReason === "error") throw new Error(ev.error ?? "the model failed");
        }
      }
    } catch (err) {
      rec.status = "error";
      rec.error = (err as Error).message;
      await t.send({ type: "tool", call: { ...rec } });
      throw err;
    }
    rec.status = "done";
    rec.ms = Math.round(performance.now() - t0);
    rec.result = clip(text, 4000);
    await t.send({ type: "tool", call: { ...rec } });
    return { text, model: t.rm.ref, stopReason: stop === "max_tokens" ? "maxTokens" : "endTurn" };
  };
}

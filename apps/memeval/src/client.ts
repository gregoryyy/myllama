// Sending a message through myllama's own API (POST /api/messages) and reading the streamed reply.
import { nodeText, type MessageNode, type SendMessageBody, type ServerChatEvent } from "@myllama/core";

export interface Reply {
  conversationId: string;
  text: string;
  /** tools the answer called, by name */
  tools: string[];
  error?: string;
}

export async function send(base: string, body: SendMessageBody, signal?: AbortSignal): Promise<Reply> {
  const res = await fetch(`${base}/api/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });
  if (!res.ok || !res.body) throw new Error(`POST /api/messages: HTTP ${res.status} ${await res.text().catch(() => "")}`);
  let conversationId = body.conversationId ?? "";
  let final: MessageNode | null = null;
  let error: string | undefined;
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    buf += decoder.decode(chunk, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) continue;
      const ev = JSON.parse(line.slice(5)) as ServerChatEvent;
      if (ev.type === "conversation") conversationId = ev.conversation.id;
      else if (ev.type === "final") {
        final = ev.node;
        conversationId = ev.conversation.id;
      } else if (ev.type === "done" && ev.error) error = ev.error;
    }
  }
  if (!final) return { conversationId, text: "", tools: [], error: error ?? "no answer" };
  const tools = final.content.flatMap((p) => (p.type === "tool_call" ? [p.call.name] : []));
  return { conversationId, text: nodeText(final), tools, error: error ?? final.error };
}

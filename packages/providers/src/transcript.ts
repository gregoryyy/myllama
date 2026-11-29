// Earlier turns as one prompt, for agents that start a fresh session (Claude Code, Codex, Vibe).
import type { ChatMessage } from "@myllama/core";

/** Earlier turns as a transcript, for when there is no session to resume. */
export function transcriptPrompt(messages: ChatMessage[]): string {
  const turns = messages.filter((m) => m.role !== "system");
  const last = turns.at(-1);
  const earlier = turns.slice(0, -1);
  if (!earlier.length) return last?.content ?? "";
  const body = earlier.map((m) => `<${m.role}>\n${m.content}\n</${m.role}>`).join("\n\n");
  return (
    "Our conversation so far (earlier replies may have come from other AI models):\n\n" +
    `<conversation>\n${body}\n</conversation>\n\n` +
    `Now reply to my latest message:\n\n${last?.content ?? ""}`
  );
}

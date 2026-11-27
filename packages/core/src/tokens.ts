// Token estimates for the context meter and the editor (DESIGN.md §6.2). A heuristic, not a tokenizer:
// the server corrects it with provider counts (Anthropic count_tokens) or with the usage each answer
// reports, so the meter converges on the provider's numbers within a conversation.
import type { ChatMessage } from "./index.ts";

/** ≈ tokens of a text: ~4 characters per token for Latin script, ~1.5 for other scripts (CJK, Cyrillic…). */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let ascii = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) ascii++;
    else if (c >= 0xd800 && c <= 0xdbff) {
      other++; // surrogate pair (emoji…): count once
      i++;
    } else other++;
  }
  return Math.ceil(ascii / 4 + other / 1.5);
}

/** per-message framing (role markers, separators) in chat templates and APIs */
export const MESSAGE_OVERHEAD_TOKENS = 4;

export function estimateMessages(messages: Pick<ChatMessage, "content">[]): number {
  if (!messages.length) return 0;
  return messages.reduce((n, m) => n + estimateTokens(m.content) + MESSAGE_OVERHEAD_TOKENS, 3);
}

/** "12.3k", "1.2M", "850" */
export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1).replace(/\.0$/, "")}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1).replace(/\.0$/, "")}k`;
  return String(Math.round(n));
}

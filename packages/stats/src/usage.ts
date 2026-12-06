// Usage events from a provider's reported usage: one shape for every place that records a model call
// (chat, tool loop, research, compaction, claim checks).
import type { Usage, UsageEvent } from "@myllama/core";

/** Who made the call and what it was for. */
export type UsageBase = Pick<UsageEvent, "provider" | "modelRef" | "kind" | "billing"> &
  Partial<Pick<UsageEvent, "conversationId" | "nodeId" | "projectId" | "documentId" | "contextWindow" | "segments">>;

export function usageEvent(base: UsageBase, u: Usage, extra: Partial<Pick<UsageEvent, "contextUsedAtSend" | "segments">> = {}): Omit<UsageEvent, "id" | "ts"> {
  return {
    ...base,
    inputTokens: u.inputTokens,
    outputTokens: u.outputTokens,
    reasoningTokens: u.reasoningTokens,
    cacheReadTokens: u.cacheReadTokens,
    cacheWriteTokens: u.cacheWriteTokens,
    ttftMs: u.ttftMs,
    durationMs: u.durationMs,
    outputTokensPerSec: u.outputTokensPerSec,
    estimated: u.estimated ?? false,
    ...extra,
  };
}

/**
 * Add a later call's usage to an answer's total: tokens add up, the time to first token stays the
 * first call's, and so does the context size (later calls only add tool results to it).
 */
export function addUsage(total: Usage | undefined, u: Usage): Usage {
  if (!total) return u;
  const sum = (a?: number, b?: number) => (a ?? 0) + (b ?? 0) || undefined;
  return {
    ...u,
    inputTokens: total.inputTokens + u.inputTokens,
    outputTokens: total.outputTokens + u.outputTokens,
    reasoningTokens: sum(total.reasoningTokens, u.reasoningTokens),
    cacheReadTokens: sum(total.cacheReadTokens, u.cacheReadTokens),
    cacheWriteTokens: sum(total.cacheWriteTokens, u.cacheWriteTokens),
    ttftMs: total.ttftMs,
    durationMs: (total.durationMs ?? 0) + (u.durationMs ?? 0),
    contextTokens: total.contextTokens === undefined ? total.inputTokens : total.contextTokens,
  };
}

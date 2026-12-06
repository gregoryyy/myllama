// Usage events, context assembly and the meter, and usage statistics (DESIGN.md §3.1, §3.2, §3.6).
import type { ChatMessage, CompactionInfo } from "./chat.ts";

// ---------- usage events (DESIGN.md §3.6) ----------

export type UsageKind =
  | "chat"
  | "tool_loop"
  | "compaction"
  | "title"
  | "research"
  | "editor"
  | "embedding"
  | "rerank"
  | "citation_check"
  /** the knowledge graph's extraction from library files (M15) */
  | "extraction"
  /** a request from another app through the OpenAI-compatible endpoint (M26) */
  | "api"
  /** a project template's classification, extraction and report (M27) */
  | "template"
  /** memory suggestions read from a chat by a local model (M39) */
  | "memory"
  /** an MCP server asking the chat's model for an answer (M32) */
  | "sampling"
  /** the helper model's guess of your next message (M33) */
  | "suggestion";

export type Billing = "api" | "subscription" | "local";

export interface UsageEvent {
  id: string;
  ts: string;
  conversationId?: string | null;
  nodeId?: string | null;
  projectId?: string | null;
  documentId?: string | null;
  provider: string;
  modelRef: string;
  kind: UsageKind;
  billing: Billing;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens?: number | null;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
  contextWindow?: number | null;
  contextUsedAtSend?: number | null;
  ttftMs?: number | null;
  durationMs?: number | null;
  outputTokensPerSec?: number | null;
  costUsd?: number | null;
  estimated: boolean;
  /** context composition at send (tokens per segment kind), for the growth chart */
  segments?: Partial<Record<ContextSegmentKind, number>> | null;
  /** the app that made the request through the OpenAI-compatible endpoint (M26) */
  client?: string | null;
}

// ---------- context assembly and meter (DESIGN.md §3.1, §3.2) ----------

export type ContextSegmentKind =
  | "global"
  | "project"
  | "module"
  | "project_docs"
  | "canvas"
  | "skills"
  /** what the user asked to be remembered (memory.md, a project's memory.md) */
  | "memory"
  /** documents the model can pull by handle (retrieval, M21) */
  | "handles"
  | "chat_system"
  | "note"
  | "summary"
  | "history"
  | "sources"
  | "documents"
  | "draft"
  /** what the provider adds that myllama doesn't see (Claude Code's or Codex's own prompt and tools, chat templates) */
  | "provider";

export interface ContextItem {
  label: string;
  tokens: number;
  nodeId?: string;
  /** path relative to the myllama home, for items that are files */
  file?: string;
}

export interface ContextSegment {
  kind: ContextSegmentKind;
  label: string;
  tokens: number;
  items?: ContextItem[];
}

export type TokenMethod = "count_tokens" | "calibrated" | "heuristic";

export interface ContextView {
  modelRef: string;
  /** the request goes out with names replaced by placeholders */
  pseudonymized?: boolean;
  /** context window in use (runtime value for loaded Ollama models), null when unknown */
  window: number | null;
  windowSource: "model" | "override" | "runtime" | null;
  /** tokens kept free for the answer */
  outputReserve: number;
  /** auto compaction starts above this many tokens; null when auto compaction is off or the window is unknown */
  autoCompactAt: number | null;
  total: number;
  /** how the counts were made: provider count, heuristic corrected by reported usage, or plain heuristic */
  method: TokenMethod;
  segments: ContextSegment[];
  /** false when the next send won't fit in the window */
  fits: boolean;
  /** compaction in effect on this path */
  compaction: { nodeId: string; upToNodeId: string; createdAt: string; info: CompactionInfo } | null;
  /** turns that would be summarized by "Compact now" (0 when there's nothing to compact) */
  compactableMessages: number;
  /** the last answer on this path: what the provider reported vs. what the meter estimated then */
  lastReported?: { nodeId: string; modelRef?: string; inputTokens: number; predicted?: number };
  /** the assembled request (system + messages), for "View context" */
  messages?: ChatMessage[];
  /** rough cost of the next send (input at list price + a typical answer); null when not priced */
  estimatedCostUsd?: number | null;
  /** budgets this send would go over (DESIGN.md §3.6) */
  budgetWarnings?: BudgetStatus[];
}

export interface ContextRequest {
  conversationId?: string;
  /** leaf the next message goes under; defaults to the conversation's active leaf */
  parentId?: string | null;
  projectId?: string | null;
  modelRef: string;
  /** composer text not yet sent */
  draft?: string;
  /** include the assembled messages */
  includeMessages?: boolean;
  /** chat-level system prompt of a chat not created yet */
  systemPrompt?: string | null;
  /** files attached to the draft */
  attachments?: Array<{ sha: string; name: string }>;
  /** privacy switches of a chat not created yet */
  pseudonymize?: boolean | null;
  mask?: boolean | null;
  /** the composer's Library switch (what the knowledge graph adds depends on it) */
  library?: boolean | null;
}

/** A chat's privacy switches (DESIGN.md §11); null: the project's default. */
export interface PrivacySwitches {
  /** names from the list */
  pseudonymize: boolean | null;
  /** identifiers found by pattern */
  mask: boolean | null;
}

export interface CompactBody {
  conversationId: string;
  /** summarizer; defaults to compaction.model, then the conversation's last model */
  modelRef?: string;
  focus?: string;
}

// ---------- usage statistics (DESIGN.md §3.6) ----------

export interface StatsFilter {
  /** local dates, YYYY-MM-DD, inclusive */
  from?: string;
  to?: string;
  provider?: string;
  model?: string;
  project?: string;
  kind?: string;
  billing?: Billing;
}

export interface StatsTotals {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  /** calls whose token counts are estimates */
  estimatedCalls: number;
  /** API calls without a known price (cost counted as 0) */
  unpricedCalls: number;
}

export interface StatsOverview {
  filter: StatsFilter;
  stackBy: "provider" | "model";
  totals: StatsTotals;
  daily: Array<{ day: string; key: string; inputTokens: number; outputTokens: number; costUsd: number; calls: number }>;
  byProvider: Array<StatsTotals & { provider: string; billing: Billing }>;
  byModel: Array<StatsTotals & { modelRef: string; billing: Billing }>;
  byKind: Array<StatsTotals & { kind: UsageKind }>;
  topConversations: Array<{ id: string; title: string; deleted: boolean; projectId: string | null; tokens: number; costUsd: number; calls: number }>;
  topProjects: Array<{ projectId: string; tokens: number; costUsd: number; calls: number }>;
  localPerf: Array<{
    modelRef: string;
    calls: number;
    medianTps: number | null;
    medianTtftMs: number | null;
    buckets: Array<{ label: string; calls: number; medianTps: number | null; medianTtftMs: number | null }>;
  }>;
  options: { providers: string[]; models: string[]; kinds: string[]; projects: string[] };
}

export interface ConversationStats {
  /** the path shown now */
  path: StatsTotals;
  /** every version in the chat (retries, edits) */
  all: StatsTotals;
  /** chats branched from this one */
  branches: (StatsTotals & { chats: number }) | null;
  byKind: Record<string, number>;
  /** per answer: every call behind it (chat, research steps, citation checks…) */
  perNode: Record<string, { calls: number; kinds: Record<string, number>; inputTokens: number; outputTokens: number; costUsd: number; priced: boolean }>;
  /** context size per answer on the path, with its composition */
  growth: Array<{ nodeId: string; ts: string; modelRef: string; inputTokens: number; contextWindow: number | null; segments: Record<string, number> | null }>;
}

export interface BudgetConfig {
  scope: "total" | "provider" | "project";
  id?: string;
  period: "day" | "month";
  limitUsd: number;
}

export interface BudgetStatus extends BudgetConfig {
  /** position in config.yaml budgets */
  index: number;
  spentUsd: number;
  remainingUsd: number;
  exceeded: boolean;
}

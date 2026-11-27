// Shared types for myllama: provider interface, normalized chat events, conversation tree, usage.
// See DESIGN.md §3.1 (providers), §4.5 (conversation tree), §6.6 (usage events).

// ---------- models & providers ----------

export type Effort = "off" | "low" | "medium" | "high" | "max";

export interface ModelCapabilities {
  chat: boolean;
  vision: boolean;
  tools: boolean;
  thinking: boolean;
  embedding: boolean;
  effortLevels: Effort[];
}

export interface ModelInfo {
  /** "provider:model", e.g. "ollama:llama3.2:3b" */
  ref: string;
  provider: string;
  /** model id as the provider knows it, e.g. "llama3.2:3b" */
  model: string;
  displayName: string;
  /** trained maximum context length, when known */
  contextWindow?: number;
  maxOutput?: number;
  capabilities: ModelCapabilities;
  details?: {
    family?: string;
    parameterSize?: string;
    quantization?: string;
    sizeBytes?: number;
    modifiedAt?: string;
  };
}

export interface ProviderStatus {
  id: string;
  available: boolean;
  version?: string;
  error?: string;
}

/** Message as sent to a provider (already flattened from the tree). */
export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
  /** reasoning text from an earlier assistant turn, if any */
  thinking?: string;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  /** thinking on/off or a level; providers map it (DESIGN.md §3.6) */
  think?: boolean | "low" | "medium" | "high";
  options?: { numCtx?: number; temperature?: number; maxOutputTokens?: number };
  keepAlive?: string;
}

export type StopReason = "end" | "max_tokens" | "tool_use" | "refusal" | "aborted" | "error";

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  /** time to first token (text or thinking), ms */
  ttftMs?: number;
  durationMs?: number;
  outputTokensPerSec?: number;
  /** true when counts are estimates rather than provider-reported */
  estimated?: boolean;
}

export type ChatEvent =
  | { type: "text_delta"; text: string }
  | { type: "thinking_delta"; text: string }
  | { type: "usage"; usage: Usage }
  | { type: "done"; stopReason: StopReason; error?: string };

export interface Provider {
  id: string;
  status(): Promise<ProviderStatus>;
  listModels(): Promise<ModelInfo[]>;
  chat(req: ChatRequest, signal: AbortSignal): AsyncIterable<ChatEvent>;
}

export function parseModelRef(ref: string): { provider: string; model: string } {
  const i = ref.indexOf(":");
  if (i <= 0) throw new Error(`invalid model ref "${ref}" (expected provider:model)`);
  return { provider: ref.slice(0, i), model: ref.slice(i + 1) };
}

// ---------- conversation tree ----------

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string };

export type NodeRole = "user" | "assistant" | "system" | "summary";

export interface MessageNode {
  id: string;
  conversationId: string;
  parentId: string | null;
  role: NodeRole;
  content: ContentPart[];
  modelRef?: string;
  think?: ChatRequest["think"];
  usage?: Usage;
  stopReason?: StopReason;
  error?: string;
  createdAt: string;
}

export interface Conversation {
  id: string;
  title: string;
  projectId?: string | null;
  rootId: string | null;
  activeLeafId: string | null;
  branchedFrom?: string | null;
  createdAt: string;
  updatedAt: string;
}

export function nodeText(node: Pick<MessageNode, "content">, type: ContentPart["type"] = "text"): string {
  return node.content
    .filter((p) => p.type === type)
    .map((p) => p.text)
    .join("");
}

// ---------- usage events (DESIGN.md §6.6) ----------

export type UsageKind =
  | "chat"
  | "tool_loop"
  | "compaction"
  | "title"
  | "research"
  | "editor"
  | "embedding"
  | "rerank";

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
}

// ---------- HTTP API ----------

export interface SendMessageBody {
  /** omit to start a new conversation */
  conversationId?: string;
  /** parent node; defaults to the conversation's active leaf */
  parentId?: string | null;
  text: string;
  modelRef: string;
  think?: ChatRequest["think"];
}

/** Events on the SSE stream of POST /api/messages */
export type ServerChatEvent =
  | { type: "conversation"; conversation: Conversation }
  | { type: "user_node"; node: MessageNode }
  | { type: "assistant_node"; node: MessageNode }
  | ChatEvent
  | { type: "final"; node: MessageNode; conversation: Conversation };

export interface ConversationDetail {
  conversation: Conversation;
  /**
   * Nodes visible in this conversation: its own nodes plus, for a branch, the ancestor path of the
   * node it was branched from (shared with the origin conversation, not copied). The active path is
   * derived from conversation.activeLeafId.
   */
  nodes: MessageNode[];
  /** set when this conversation is a branch */
  origin?: { conversationId: string; title: string | null; nodeId: string } | null;
}

export interface RetryBody {
  conversationId: string;
  /** defaults to the model of the node being retried */
  modelRef?: string;
  think?: ChatRequest["think"];
}

export interface EditBody {
  conversationId: string;
  text: string;
  modelRef: string;
  think?: ChatRequest["think"];
}

export interface BranchBody {
  conversationId: string;
}

export interface AppInfo {
  version: string;
  home: string;
  defaultModel: string | null;
  providers: ProviderStatus[];
}

/** Nodes sharing this node's parent (including itself), oldest first. */
export function siblingsOf(nodes: MessageNode[], node: MessageNode): MessageNode[] {
  return nodes
    .filter((n) => n.parentId === node.parentId && n.role === node.role)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/**
 * The leaf to show when switching to `nodeId`: follow the most recently created child down
 * to a node without children.
 */
export function latestLeaf(nodes: MessageNode[], nodeId: string): string {
  const children = new Map<string, MessageNode[]>();
  for (const n of nodes) {
    if (!n.parentId) continue;
    const list = children.get(n.parentId) ?? [];
    list.push(n);
    children.set(n.parentId, list);
  }
  let cur = nodeId;
  const seen = new Set<string>();
  for (;;) {
    if (seen.has(cur)) return cur;
    seen.add(cur);
    const kids = children.get(cur);
    if (!kids?.length) return cur;
    cur = kids.reduce((a, b) => (b.createdAt > a.createdAt ? b : a)).id;
  }
}

/** Walk from a leaf to the root and return the path root → leaf. */
export function activePath(nodes: MessageNode[], leafId: string | null): MessageNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const path: MessageNode[] = [];
  let cur = leafId ? byId.get(leafId) : undefined;
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    path.push(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return path.reverse();
}

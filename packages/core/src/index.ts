import type { CitationCheckResult } from "./citations.ts";
export * from "./citations.ts";
export * from "./tokens.ts";
// Shared types for myllama: provider interface, normalized chat events, conversation tree, usage.
// See DESIGN.md §3.1 (providers), §4.5 (conversation tree), §6.6 (usage events).

// ---------- models & providers ----------

export type Effort = "off" | "low" | "medium" | "high" | "max";
export const EFFORTS: readonly Effort[] = ["off", "low", "medium", "high", "max"];

/**
 * Snap a requested effort to what the model supports. "off" stays off where possible; any other
 * request picks the highest "on" level not above it, else the lowest "on" level — so on an on/off
 * model (["off", "high"]) every non-off request turns thinking on. Undefined when the model has no
 * effort control.
 */
export function clampEffort(levels: readonly Effort[], requested: Effort | undefined): Effort | undefined {
  if (!levels.length) return undefined;
  const sorted = [...levels].sort((a, b) => EFFORTS.indexOf(a) - EFFORTS.indexOf(b));
  const on = sorted.filter((l) => l !== "off");
  const want = requested ?? "medium";
  if (want === "off") return sorted.includes("off") ? "off" : sorted[0];
  if (!on.length) return sorted[0];
  if (on.includes(want)) return want;
  const r = EFFORTS.indexOf(want);
  return on.filter((l) => EFFORTS.indexOf(l) <= r).at(-1) ?? on[0];
}

/** Levels that form a plain on/off switch rather than a scale. */
export function isToggleEffort(levels: readonly Effort[]): boolean {
  return levels.length === 2 && levels.includes("off");
}

export interface ModelCapabilities {
  chat: boolean;
  vision: boolean;
  tools: boolean;
  thinking: boolean;
  embedding: boolean;
  effortLevels: Effort[];
  /** the provider's own web search tool (Claude web_search, OpenAI web_search) */
  nativeWebSearch?: boolean;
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
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  /** assistant: the tools it called in this turn (tool loop, DESIGN.md §5.5) */
  toolCalls?: ToolCall[];
  /** assistant turn exactly as the provider returned it (thinking signatures, reasoning items), replayed in a tool loop */
  raw?: unknown;
  /** tool: which call this is the result of */
  toolCallId?: string;
  toolName?: string;
  /** images attached to a user message (base64), for models that can see */
  images?: Array<{ mime: string; data: string; name?: string }>;
  /** reasoning text from an earlier assistant turn, if any */
  thinking?: string;
}

export interface ToolDef {
  name: string;
  description: string;
  /** JSON Schema of the arguments */
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  /** tools the model may call; the caller runs them and sends the results back */
  tools?: ToolDef[];
  /** "none": the tools stay defined (history may refer to them) but the model must answer in text */
  toolChoice?: "auto" | "none";
  /** already clamped to the model's levels; each adapter maps it (DESIGN.md §3.6) */
  effort?: Effort;
  /** let the model use the provider's own web search tool */
  nativeWebSearch?: boolean;
  options?: { numCtx?: number; temperature?: number; maxOutputTokens?: number };
  keepAlive?: string;
  /**
   * Provider state saved with the previous answer on this path (same provider and model), e.g. a
   * Claude Code session to resume. When given, `messages` still holds the full history so the
   * adapter can fall back to it.
   */
  resume?: Record<string, unknown>;
  /**
   * Tools the host runs for agent providers that run their own tool loop (Claude Code, Codex): the
   * adapter offers them to the agent and calls `run` (which handles approval and the UI).
   */
  hostTools?: HostTools;
  /**
   * Messages sent while this answer runs (steering), for adapters that can hand them to the model
   * mid-turn (Claude Code: after a tool call, or when it would stop). `take` empties the inbox and
   * returns the notes to give the model; anything left is handled by the caller between rounds.
   */
  steer?: { take(): string[] };
  /** agent mode (DESIGN.md §3.5): the agent's own tools work in a folder, each risky call approved */
  agent?: AgentRequest;
}

export interface HostTools {
  defs: ToolDef[];
  run(call: ToolCall): Promise<{ content: string; isError?: boolean }>;
}

/** How much an agent may do without asking: "ask" (edits and commands ask), "edits" (edits don't). */
export type AgentApprovals = "ask" | "edits";

export interface AgentRequest {
  /** absolute path of the working folder */
  cwd: string;
  approvals: AgentApprovals;
  /** ask the user about one of the agent's own tool calls */
  approve(call: ToolCall, prompt: { title?: string; description?: string }): Promise<boolean>;
  /** myllama's guardrails: why this call may not run (null: it may) */
  guard?(call: ToolCall): Promise<string | null> | string | null;
}

/** A chat's agent mode settings (stored on the conversation). */
export interface AgentSettings {
  cwd: string;
  approvals: AgentApprovals;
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
  /**
   * The context the model was sent: input of the first model call (with cache). inputTokens sums all
   * calls when an agent or the tool loop made several; null: several calls, first size unknown.
   */
  contextTokens?: number | null;
}

export type ChatEvent =
  | { type: "text_delta"; text: string }
  | { type: "thinking_delta"; text: string }
  | { type: "usage"; usage: Usage }
  /** provider-side web search (native tools): a search started, or results arrived */
  | { type: "search"; status: "searching" | "done"; query?: string; results?: WebSource[] }
  /** state to store with this answer and hand back as `resume` on the next turn */
  | { type: "provider_state"; state: Record<string, unknown> }
  /** the model wants to call a tool (complete arguments); the turn ends with stopReason "tool_use" */
  | { type: "tool_call"; call: ToolCall }
  /** the provider's raw assistant turn, to send back with the tool results */
  | { type: "turn_raw"; raw: unknown }
  /** one of an agent's own tool calls (Read, Edit, Bash…): started, then finished */
  | { type: "agent_tool"; call: ToolCallRecord }
  | { type: "done"; stopReason: StopReason; error?: string };

export interface Provider {
  id: string;
  status(): Promise<ProviderStatus>;
  listModels(): Promise<ModelInfo[]>;
  chat(req: ChatRequest, signal: AbortSignal): AsyncIterable<ChatEvent>;
  /** exact input tokens for a request, where the provider can count them (Anthropic count_tokens) */
  countTokens?(req: ChatRequest, signal?: AbortSignal): Promise<number>;
  /** context length the model actually runs with now, if it differs from its trained window (Ollama) */
  runtimeContextWindow?(model: string): Promise<number | undefined>;
}

export function parseModelRef(ref: string): { provider: string; model: string } {
  const i = ref.indexOf(":");
  if (i <= 0) throw new Error(`invalid model ref "${ref}" (expected provider:model)`);
  return { provider: ref.slice(0, i), model: ref.slice(i + 1) };
}

// ---------- conversation tree ----------

export interface WebSource {
  title: string;
  url: string;
  snippet: string;
}

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  /** web search done before answering (DESIGN.md §5.2) */
  | { type: "sources"; query: string; provider?: string; results: WebSource[]; error?: string }
  /** deep research run that produced this answer (DESIGN.md §5.3) */
  | { type: "research"; state: ResearchState }
  /** claim check of this answer's citations against its sources (citations.ts) */
  | { type: "citation_check"; result: CitationCheckResult }
  /** on a summary node: what this compaction covers (DESIGN.md §6.5) */
  | { type: "compaction"; info: CompactionInfo }
  /** a canvas document this answer created or changed (DESIGN.md §7.2) */
  | { type: "document"; ref: DocumentRef }
  /** a file attached to a user message (DESIGN.md §5.1) */
  | { type: "attachment"; file: AttachmentRef }
  /** a tool the model called while answering (DESIGN.md §5.5) */
  | { type: "tool_call"; call: ToolCallRecord }
  /** a message you sent while this answer was being written, which it took into account (steering) */
  | { type: "steer"; text: string }
  /** a rule that fired during this answer (DESIGN.md §10.1 M18) */
  | { type: "rule"; firing: RuleFiring };

/** A rule that fired: what it did and why (shown in the answer, Settings → Rules). */
export interface RuleFiring {
  rule: string;
  /** rules.yaml, projects/<id>/rules.yaml, skill <name> */
  source: string;
  event: "before_send" | "before_tool" | "after_tool" | "after_answer";
  action: "block" | "ask" | "rewrite" | "note" | "command";
  /** one line: what happened */
  detail: string;
  tool?: string;
  conversationId?: string | null;
  at: string;
}

/** An API whose operations become tools (GET /api/apis). */
export interface ApiInfo {
  name: string;
  /** the spec's title */
  title: string;
  spec: string;
  baseUrl: string | null;
  auth: "none" | "bearer" | "header" | "query";
  /** the key is stored (or none is needed) */
  keySet: boolean;
  enabled: boolean;
  status: "ready" | "error" | "off" | "loading";
  error?: string;
  operations: Array<{ id: string; tool: string; method: string; path: string; summary: string; chosen: boolean; policy: ToolPolicy }>;
}

/** A workflow file (GET /api/workflows). */
export interface WorkflowInfo {
  name: string;
  title: string;
  description?: string;
  inputs: Array<{ name: string; description?: string; default?: string }>;
  /** the step ids, in order */
  steps: string[];
  /** workflows/<name>.yaml or projects/<id>/workflows/<name>.yaml */
  source: string;
  error?: string;
}

/** Settings → Rules (GET /api/rules). */
export interface RuleInfo {
  rules: Array<{
    name: string;
    on: RuleFiring["event"];
    action: RuleFiring["action"];
    tool?: string;
    match?: string;
    project?: string;
    skill?: string;
    message?: string;
    enabled: boolean;
    source: string;
  }>;
  errors: string[];
  /** recent firings, newest first */
  log: RuleFiring[];
}

export interface ToolCallRecord {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  status: "running" | "done" | "error" | "denied";
  /** denied by a rule (rules.yaml…), not by you */
  blocked?: boolean;
  /** tokens of documents this call pulled into the context (retrieval) */
  pulled?: number;
  /** short description for the UI, e.g. "Searched the web for “…”" */
  summary?: string;
  /** what the model got back (truncated for display) */
  result?: string;
  error?: string;
  ms?: number;
}

export interface AttachmentRef {
  /** sha256 of the content (uploads are stored once per content) */
  sha: string;
  /** the name it was attached under */
  name: string;
  mime: string;
  size: number;
  kind: "image" | "document";
  pages?: number | null;
  /** tokens of the extracted text (documents) */
  tokens?: number | null;
}

export interface DocumentRef {
  documentId: string;
  versionId: string;
  /** version number after this change */
  version: number;
  title: string;
  docType: DocType;
  action: "created" | "rewritten" | "edited";
  /** edits applied / not applied (find text not found) */
  changes?: number;
  failed?: number;
  /** e.g. "based on v3; your edits in v4 were replaced" */
  note?: string;
}

export interface CompactionInfo {
  /** last node the summary replaces; the summary node is its child */
  upToNodeId: string;
  /** messages summarized (user + assistant) */
  messages: number;
  /** estimated context of the summarized part before and after */
  tokensBefore: number;
  tokensAfter: number;
  modelRef: string;
  focus?: string;
  auto: boolean;
  /** rules (`rule:` lines) and kept messages from the summarized part, carried on word for word */
  kept?: KeptItem[];
}

/** The colours of highlights and chats (M23). */
export type ChatColor = "yellow" | "green" | "blue" | "pink" | "purple";
export const CHAT_COLORS: readonly ChatColor[] = ["yellow", "green", "blue", "pink", "purple"];

/** A highlighted passage of a message, with your note and tags (M23). */
export interface Annotation {
  id: string;
  conversationId: string;
  nodeId: string;
  /** the highlighted text, as selected */
  quote: string;
  /** which occurrence of the quote in the message (0: the first) */
  occurrence: number;
  note: string;
  color: ChatColor;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  /** the chat's title (in lists across chats) */
  chatTitle?: string;
}

/** A rule or message that compaction keeps word for word. */
export interface KeptItem {
  text: string;
  nodeId: string;
  kind: "rule" | "message";
  role?: "user" | "assistant";
}

/** How a chat gets its documents: all in the prompt, handles to pull from, or small ones in and large ones by handle. */
export type RetrievalMode = "eager" | "lazy" | "hybrid";

export type ResearchStepStatus = "pending" | "searching" | "reading" | "writing" | "done" | "error" | "skipped";

export interface ResearchStep {
  question: string;
  query: string;
  status: ResearchStepStatus;
  /** sources this step found */
  sources: number;
  error?: string;
}

export interface ResearchState {
  /** awaiting_plan: paused for the user to edit and approve the plan; interrupted: the server stopped mid-run */
  status: "planning" | "awaiting_plan" | "researching" | "writing" | "done" | "error" | "stopped" | "interrupted";
  /** "native": the model searches with its provider's tool; "myllama": myllama searches and reads pages */
  mode: "native" | "myllama";
  steps: ResearchStep[];
  startedAt: string;
  finishedAt?: string;
  /** total distinct sources */
  sources: number;
  error?: string;
  /** where the plan, notes and sources were saved */
  notesPath?: string;
  /** budget hit, e.g. "time limit (10 min)" */
  limited?: string;
  /** what the model calls cost so far (API models; local and subscription calls are free) */
  spentUsd?: number;
  maxCostUsd?: number;
  tokens?: { input: number; output: number };
  /** the report was written to this canvas document */
  documentId?: string;
  /** what you added while it ran (steering); used by the steps after it and the report */
  added?: string[];
}

export type NodeRole = "user" | "assistant" | "system" | "summary";

export interface MessageNode {
  id: string;
  conversationId: string;
  parentId: string | null;
  role: NodeRole;
  content: ContentPart[];
  modelRef?: string;
  effort?: Effort;
  /** M1–M2 rows only (before effort existed) */
  think?: boolean | string;
  usage?: Usage;
  stopReason?: StopReason;
  error?: string;
  /** opaque per-provider state, e.g. the Claude Code session this answer lives in */
  providerState?: Record<string, unknown>;
  /** how an answer was made: model settings and the choices that applied (assistant nodes) */
  params?: ReplyParams;
  /** when the answer was starred (bookmarked); absent when it isn't */
  starredAt?: string;
  /** kept word for word through compaction (DESIGN.md §10.3 M21) */
  kept?: boolean;
  /** the meter's estimate of the context this answer was sent with (server-side bookkeeping) */
  contextEstimate?: number;
  /** what the meter showed for that context (exact count or calibrated estimate) */
  contextPredicted?: number;
  createdAt: string;
}

/** Chats matching a search (GET /api/chats/search), best match first. */
export interface ChatSearchResult {
  conversation: { id: string; title: string; projectId: string | null; updatedAt: string };
  /** the title matches too */
  titleMatch: boolean;
  /** matching messages (and highlights' notes); the snippet marks matches with \u0001 … \u0002 */
  hits: Array<{ nodeId: string; role: "user" | "assistant" | "note"; snippet: string; createdAt: string; annotationId?: string }>;
  /** the chat's tags that match */
  tagMatch?: string[];
}

/** Memory: what chats are told about you (GET /api/memory). */
export interface MemoryView {
  enabled: boolean;
  /** ~/.myllama/memory.md, for all chats */
  global: { file: string; items: string[] };
  /** the project's memory.md, for its chats */
  project: { file: string; items: string[] } | null;
}

/** A process myllama starts, watches or relies on (GET /api/services, DESIGN.md §10.2). */
export interface ServiceInfo {
  id: string;
  title: string;
  /** the feature it belongs to */
  feature: string;
  /** managed: myllama starts and restarts it; external: runs on its own (Ollama); command: run per use (whisper-cli) */
  kind: "managed" | "external" | "command";
  state: "ready" | "starting" | "stopped" | "unavailable" | "off";
  detail?: string;
  /** what it can do now (e.g. "pdf", "ocr", "ner") */
  capabilities?: string[];
  canRestart: boolean;
}

/** A feature module and what it adds (GET /api/features). */
export interface FeatureInfo {
  id: string;
  title: string;
  /** can be turned off (config.yaml features.disabled) */
  optional: boolean;
  enabled: boolean;
  hooks: string[];
  tools: string[];
  services: string[];
}

/** Voice (GET /api/voice): dictation runs whisper.cpp on this machine. */
export interface VoiceStatus {
  dictation: {
    available: boolean;
    /** the whisper.cpp model in use (file name) */
    model: string | null;
    /** auto, or a language code */
    language: string;
    /** why dictation can't run, and how to fix it */
    problem: string | null;
    /** the Silero VAD model whisper uses to skip silence and noise (file name), if there is one (M24) */
    vad?: string | null;
  };
  /** neural voices on this computer (M24) */
  speech?: {
    kokoro: { available: boolean; detail: string | null; problem: string | null; voices: KokoroVoice[] };
  };
}

export interface KokoroVoice {
  /** e.g. af_heart: the first letter is the language, the second f/m */
  id: string;
  /** en-us, en-gb, es, fr-fr, hi, it, ja, pt-br, cmn */
  lang: string;
  gender: "female" | "male";
}

/** POST /api/voice/transcribe */
export interface Transcript {
  text: string;
  model: string;
  ms: number;
}

/** A starred answer on the Starred page (GET /api/starred). */
export interface StarredAnswer {
  nodeId: string;
  starredAt: string;
  createdAt: string;
  modelRef?: string;
  /** the question it answers, shortened */
  question: string;
  /** the answer, shortened */
  answer: string;
  /** a chat it can be opened in */
  conversation: { id: string; title: string; projectId: string | null };
}

/** How an assistant answer was made (stored with it; shown in its details). */
export interface ReplyParams {
  /** provider kind: ollama, anthropic, openai, claude-code, codex… */
  providerType?: string;
  effort?: Effort;
  temperature?: number;
  /** context window the model ran with (models.yaml numCtx/contextWindow, else the model's own) */
  contextWindow?: number;
  maxOutputTokens?: number;
  /** "native": the provider's own search; true: myllama's search; false: none */
  webSearch?: WebSearchMode;
  research?: boolean;
  library?: boolean;
  /** tools offered to the model */
  tools?: string[];
  /** agent mode: the folder and how edits were approved */
  agent?: AgentSettings | null;
  /** what was hidden from an online model */
  privacy?: { names: boolean; mask: boolean };
  /** a workflow run: which, with what inputs, and its steps in order (M22) */
  workflow?: { name: string; inputs: Record<string, string>; steps: Array<{ id: string; kind: "tool" | "prompt"; items?: number }> };
  /** how documents reached the model, and what this answer read by handle (M21) */
  retrieval?: { mode: RetrievalMode; budget: number; pulled: number };
}

export interface Conversation {
  id: string;
  title: string;
  projectId?: string | null;
  /** chat-level system prompt (DESIGN.md §6.1 item 6) */
  systemPrompt?: string | null;
  /** canvas documents open in this chat; they go into the context (DESIGN.md §7.2) */
  openDocuments?: string[];
  /** agent mode: Claude Code / Codex work in this folder (DESIGN.md §3.5) */
  agent?: AgentSettings | null;
  /** pseudonymize names for non-local models; null: the project's default */
  pseudonymize?: boolean | null;
  /** mask identifiers (emails, phone numbers…) for non-local models; null: the project's default */
  mask?: boolean | null;
  /** search the library when answering; null: the project's default (off outside projects) */
  library?: boolean | null;
  /** how documents reach the model; null: the project's default (eager outside projects) */
  retrieval?: RetrievalMode | null;
  /** your tags (M23) */
  tags?: string[];
  /** a colour for the chat in the sidebar (M23) */
  color?: ChatColor | null;
  rootId: string | null;
  activeLeafId: string | null;
  branchedFrom?: string | null;
  createdAt: string;
  updatedAt: string;
}

export function nodeText(node: Pick<MessageNode, "content">, type: "text" | "thinking" = "text"): string {
  return node.content
    .filter((p): p is Extract<ContentPart, { type: "text" | "thinking" }> => p.type === type)
    .map((p) => p.text)
    .join("");
}

export function nodeSources(node: Pick<MessageNode, "content">): Extract<ContentPart, { type: "sources" }> | undefined {
  return node.content.find((p): p is Extract<ContentPart, { type: "sources" }> => p.type === "sources");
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
  | "rerank"
  | "citation_check";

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
}

// ---------- HTTP API ----------

export interface SendMessageBody {
  /** omit to start a new conversation */
  conversationId?: string;
  /** parent node; defaults to the conversation's active leaf */
  parentId?: string | null;
  text: string;
  modelRef: string;
  effort?: Effort;
  /** search the web first (true: myllama's search; "native": the provider's own search tool) */
  webSearch?: WebSearchMode;
  /** run deep research instead of a single answer; searches with the webSearch engine choice */
  research?: boolean;
  /** built-in tools the model may call (models with tool support) */
  tools?: string[];
  /** project for a new conversation */
  projectId?: string | null;
  /** chat-level system prompt for a new conversation */
  systemPrompt?: string | null;
  /** uploaded files to attach (POST /api/uploads first) */
  attachments?: Array<{ sha: string; name: string }>;
  /** agent mode for a new conversation */
  agent?: AgentSettings | null;
  /** pseudonymization for a new conversation (null: the project's default) */
  pseudonymize?: boolean | null;
  /** masking for a new conversation (null: the project's default) */
  mask?: boolean | null;
  /** said in conversation mode: the answer is read aloud as it's written (M24) */
  spoken?: boolean;
}

/** Events on the SSE stream of POST /api/messages */
export type ServerChatEvent =
  | { type: "conversation"; conversation: Conversation }
  | { type: "user_node"; node: MessageNode }
  | { type: "assistant_node"; node: MessageNode }
  | { type: "search"; status: "searching" | "done" | "error"; query: string; provider?: string; results?: WebSource[]; error?: string }
  | { type: "research"; state: ResearchState }
  /** a canvas document is being written (streaming) or was saved by this answer */
  | { type: "document"; status: "streaming" | "done"; document: CanvasDocument; version: DocumentVersionMeta; ref?: DocumentRef; content?: string }
  | { type: "document_delta"; documentId: string; text: string }
  /** a tool call started, finished, or waits for your approval */
  | { type: "tool"; call: ToolCallRecord; approval?: { id: string } }
  /** the history is being compacted before this answer (auto compaction) */
  | { type: "compaction"; status: "running" | "done" | "error"; node?: MessageNode; error?: string }
  /** a steering message reached the model (POST /api/nodes/:id/steer) */
  | { type: "steered"; text: string }
  | Exclude<ChatEvent, { type: "search" | "provider_state" | "tool_call" | "turn_raw" }>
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
  tools?: string[];
  /** defaults to the model of the node being retried */
  modelRef?: string;
  /** defaults to the effort of the node being retried */
  effort?: Effort;
  /** defaults to how the retried answer searched */
  webSearch?: WebSearchMode;
  /** defaults to whether the retried answer was a research run */
  research?: boolean;
}

export interface EditBody {
  conversationId: string;
  text: string;
  tools?: string[];
  attachments?: Array<{ sha: string; name: string }>;
  modelRef: string;
  effort?: Effort;
  webSearch?: WebSearchMode;
  research?: boolean;
}

/** false/undefined: no search; true: myllama's search before answering; "native": provider's tool. */
export type WebSearchMode = boolean | "native";

/** Provider label stored on sources found by a native search tool. */
export const NATIVE_SEARCH_LABEL: Record<string, string> = {
  anthropic: "Claude web search",
  openai: "OpenAI web search",
  "claude-code": "Claude web search (subscription)",
  codex: "Codex web search (ChatGPT plan)",
};

export interface BranchBody {
  conversationId: string;
}

export interface AppInfo {
  version: string;
  home: string;
  defaultModel: string | null;
  defaultEffort: Effort;
  providers: ProviderStatus[];
  /** web search provider that would be used now, or null if none is usable */
  search: { provider: string | null };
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
    // summary nodes hang off the node they summarize up to; they are never part of a visible path
    if (!n.parentId || n.role === "summary") continue;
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

// ---------- settings (DESIGN.md §8) ----------

export type ConfigFileName = "config" | "providers" | "models";

export type SecretSource = "keychain" | "file" | "env" | "literal";

export interface SecretStatus {
  name: string;
  set: boolean;
  source: SecretSource | null;
}

export interface ProviderSettingsView {
  id: string;
  type: "ollama" | "anthropic" | "openai" | "mistral" | "claude-code" | "codex" | "vibe";
  enabled: boolean;
  baseUrl?: string;
  /** "responses" | "chat" for openai-type providers */
  api?: string;
  /** reference as written in providers.yaml, e.g. "${keychain:anthropic}"; literal keys are never returned */
  apiKeyRef?: string;
  /** secret name this provider's key is stored under */
  secretName?: string;
  key: SecretStatus | null;
  status: ProviderStatus;
  builtIn: boolean;
  options: Record<string, unknown>;
}

export interface SettingsFileView {
  name: ConfigFileName;
  path: string;
  exists: boolean;
  /** validation or parse error; the last good config stays in use */
  error: string | null;
}

export interface SettingsView {
  home: string;
  files: SettingsFileView[];
  /** parsed config.yaml values (after defaults) */
  config: Record<string, unknown>;
  /** JSON Schema of config.yaml, used to render the General form */
  configSchema: unknown;
  providers: ProviderSettingsView[];
  modelOverrides: Record<string, Record<string, unknown>>;
  secretsBackend: "keychain" | "file";
  search: SearchSettingsView;
}

export interface SearchSettingsView {
  /** configured choice: "auto" or a provider id */
  provider: string;
  /** provider auto mode (or the explicit choice) would use now */
  active: string | null;
  searxngUrl: string | null;
  providers: Array<{ id: string; name: string; cost: string; needsKey: boolean; needsUrl: boolean; description: string; available: boolean; reason?: string }>;
  keys: { brave: SecretStatus; tavily: SecretStatus };
}

/** A change to one YAML file: set or delete the value at a key path. */
export type SettingsOp = { path: (string | number)[]; value: unknown } | { path: (string | number)[]; delete: true };


// ---------- projects (DESIGN.md §6.3) ----------

export interface ProjectSummary {
  /** folder name under ~/.myllama/projects */
  id: string;
  name: string;
  description?: string;
}

export interface PromptModuleInfo {
  /** file name in prompts/ */
  file: string;
  title: string;
  enabled: boolean;
  /** only for these model refs (globs allowed: "ollama:*") */
  when?: string[];
  /** estimated tokens of the rendered body */
  tokens: number;
  /** frontmatter problem, if any */
  error?: string;
}

export interface ProjectDetail extends ProjectSummary {
  /** path relative to the myllama home, e.g. "projects/thesis" */
  path: string;
  defaults: { model?: string; effort?: Effort };
  /** estimated tokens of the project's AGENTS.md */
  agentsTokens: number;
  modules: PromptModuleInfo[];
  /** new chats in this project pseudonymize names for non-local models */
  pseudonymize?: boolean;
  /** new chats in this project mask identifiers for non-local models */
  mask?: boolean;
  /** new chats in this project search the library */
  library?: boolean;
  /** what summaries of this project's chats must keep, how long they may be, which model writes them */
  summary?: SummaryPrefs;
  /** how this project's chats get their documents, and how many tokens a turn may pull */
  retrieval?: { mode: RetrievalMode; budget: number };
  /** project.yaml problem; the last readable values are shown */
  error?: string;
}

export interface ProjectPatch {
  name?: string;
  description?: string;
  defaults?: { model?: string | null; effort?: Effort | null };
  /** new module order and enable flags (all modules) */
  modules?: Array<{ file: string; enabled: boolean }>;
  pseudonymize?: boolean | null;
  mask?: boolean | null;
  library?: boolean | null;
  summary?: { keep?: string | null; maxWords?: number | null; model?: string | null } | null;
  retrieval?: { mode?: RetrievalMode; budget?: number } | null;
}

/** Summary preferences (project.yaml `summary:`). */
export interface SummaryPrefs {
  /** what a summary must keep, in words ("decisions, amounts, deadlines, open questions") */
  keep?: string;
  /** at most this many words */
  maxWords?: number;
  /** the model that writes it (provider:model) */
  model?: string;
}

// ---------- context assembly and meter (DESIGN.md §6.1, §6.2) ----------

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
  /** budgets this send would go over (DESIGN.md §6.6) */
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
}

/** A chat's privacy switches (DESIGN.md §5.5a); null: the project's default. */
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

// ---------- editable files (DESIGN.md §7.1) ----------

export interface RawFile {
  /** relative to the myllama home */
  path: string;
  text: string;
  /** sha256 of the text; send back as baseHash to detect concurrent edits */
  hash: string;
  exists: boolean;
  mtime?: string;
}

export interface FileVersion {
  id: number;
  ts: string;
  hash: string;
  size: number;
}

// ---------- canvas documents (DESIGN.md §7.2) ----------

export type DocType = "markdown" | "code" | "html" | "csv" | "svg" | "mermaid";
export const DOC_TYPES: readonly DocType[] = ["markdown", "code", "html", "csv", "svg", "mermaid"];

export interface CanvasDocument {
  id: string;
  title: string;
  type: DocType;
  /** for code: the language (python, ts…) */
  language?: string;
  conversationId?: string | null;
  projectId?: string | null;
  /** project file once saved to a project, relative to the myllama home */
  path?: string | null;
  /** newest version overall */
  currentVersionId: string;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentVersionMeta {
  id: string;
  documentId: string;
  parentVersionId?: string | null;
  number: number;
  author: "user" | "model";
  /** chat message that produced it (model) or the leaf it was edited on (user) */
  nodeId?: string | null;
  modelRef?: string | null;
  note?: string | null;
  size: number;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentView {
  document: CanvasDocument;
  versions: DocumentVersionMeta[];
  /** the version for the requested branch (or the newest) */
  version: DocumentVersionMeta;
  content: string;
  /** a newer version exists on another branch */
  newerElsewhere?: number;
}

// ---------- project documents (DESIGN.md §7.3) ----------

/** pinned: in every turn; manual: only when @-mentioned; off: never sent. ("indexed" arrives with RAG, M9.) */
export type DocContextMode = "pinned" | "manual" | "off";

export interface ProjectDoc {
  /** file name in the project's docs/ folder */
  file: string;
  title: string;
  /** markdown, text, csv, json, code… */
  kind: string;
  size: number;
  tokens: number;
  context: DocContextMode;
  updatedAt: string;
  /** conversation it was saved from */
  source?: string;
  /** canvas document it came from */
  documentId?: string;
}

// ---------- usage statistics (DESIGN.md §6.6) ----------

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

// ---------- Ollama model management (DESIGN.md §3.2, M7) ----------

export interface OllamaInstalled {
  name: string;
  size: number;
  digest: string;
  modifiedAt: string;
  capabilities: string[];
  family?: string;
  parameterSize?: string;
  quantization?: string;
  format?: string;
  parent?: string;
}

export interface OllamaRunning {
  name: string;
  /** bytes in memory */
  size: number;
  sizeVram: number;
  expiresAt?: string;
  /** context length it was loaded with */
  contextLength?: number;
}

export interface OllamaModelDetail {
  name: string;
  suggestedName: string;
  /** trained context length */
  contextLength?: number;
  parameters: string[];
  system: string | null;
  template: string | null;
  license: string | null;
  capabilities: string[];
  details: Record<string, unknown>;
  /** starting point for "Create variant" */
  modelfile: string;
}

export interface OllamaPullJob {
  id: string;
  name: string;
  status: "running" | "done" | "error" | "cancelled";
  /** Ollama's status text, e.g. "pulling manifest", "verifying sha256 digest" */
  phase: string;
  completed: number;
  total: number;
  startedAt: string;
  finishedAt?: string;
  error?: string;
}

// ---------- uploads (DESIGN.md §5.1) ----------

export interface UploadInfo {
  sha: string;
  /** the name it was first uploaded under */
  name: string;
  mime: string;
  size: number;
  kind: "image" | "document";
  status: "pending" | "ready" | "error";
  /** pymupdf4llm, markitdown, pdfjs, mammoth, text… */
  extractor?: string | null;
  pages?: number | null;
  tables?: number | null;
  tokens?: number | null;
  /** "text" (text layer), "ocr" or "mixed" */
  quality?: string | null;
  title?: string | null;
  error?: string | null;
}

export interface WorkerStatus {
  state: "off" | "starting" | "ready" | "unavailable";
  detail?: string;
  capabilities?: { pdf?: string; office?: string; ocr?: string | null; extensions?: string[]; ner?: string | null; tts?: string | null };
}

// ---------- tools (DESIGN.md §5.5) ----------

export type ToolPolicy = "auto" | "ask" | "deny";

export interface ToolInfo {
  name: string;
  title: string;
  description: string;
  policy: ToolPolicy;
  /** why it can't be used right now (e.g. no search provider) */
  unavailable?: string;
}

// ---------- library (RAG over folders, DESIGN.md §5.4) ----------

export interface LibraryRootConfig {
  path: string;
  name?: string;
  /** globs relative to the root; default: every supported file */
  include?: string[];
  exclude?: string[];
}

export interface LibraryStatus {
  roots: Array<LibraryRootConfig & { exists: boolean; files: number; indexed: number; errors: number }>;
  files: number;
  indexed: number;
  pending: number;
  errors: number;
  chunks: number;
  /** "ollama:qwen3-embedding:0.6b", or null when no embedding model is available (keyword search only) */
  embedModel: string | null;
  dimensions: number | null;
  /** vectors can be searched (sqlite-vec loaded and an embedding model set) */
  vectors: boolean;
  state: "idle" | "scanning" | "indexing";
  /** file being indexed now */
  current?: string;
  /** the last few errors */
  recentErrors: Array<{ id: number; rel: string; error: string }>;
}

export interface LibraryFileInfo {
  id: number;
  root: string;
  path: string;
  rel: string;
  size: number;
  status: "pending" | "indexed" | "error";
  error?: string | null;
  title?: string | null;
  pages?: number | null;
  chunks?: number | null;
  extractor?: string | null;
  indexedAt?: string | null;
}

export interface LibraryHit {
  chunkId: number;
  fileId: number;
  /** file path relative to its root */
  rel: string;
  root: string;
  title?: string | null;
  pageFrom?: number | null;
  pageTo?: number | null;
  heading?: string | null;
  text: string;
  /** fused score (reciprocal rank fusion) and the ranks it came from */
  score: number;
  bm25Rank?: number;
  vectorRank?: number;
  distance?: number;
}

/** Where a library citation points: the in-app viewer of a file, at a page. */
export function libraryUrl(fileId: number, page?: number | null): string {
  return `/library/f/${fileId}${page ? `?page=${page}` : ""}`;
}

// ---------- skills (DESIGN.md §6.4) ----------

/** Pseudonymization (privacy): a name replaced by a placeholder before text leaves the machine. */
export type PseudonymKind = "person" | "org" | "place" | "other";

export interface PseudonymEntry {
  name: string;
  aliases?: string[];
  kind: PseudonymKind;
  /** e.g. PERSON_1 (sent as [PERSON_1]) */
  placeholder?: string;
}

/** Identifiers masked by pattern (pseudonyms.yaml `patterns:`). */
export interface MaskPatterns {
  email: boolean;
  phone: boolean;
  iban: boolean;
  card: boolean;
  ip: boolean;
  /** your own: a label (gives the placeholder, e.g. CUSTOMER_NUMBER_1) and a regular expression */
  custom: Array<{ label: string; regex: string }>;
}

/** A name found in a chat by detection (not on the list), masked like a listed one unless you say not to. */
export interface FoundName {
  name: string;
  kind: PseudonymKind;
  /** e.g. PERSON_7: kept, so the name reads the same in every chat */
  placeholder: string;
  /** auto: masked; ignored: never masked (and not found again) */
  status: "auto" | "ignored";
  /** the chat it was first found in */
  conversationId: string | null;
  foundAt: string;
  /** you've seen it (the chat's notice is dismissed) */
  reviewed: boolean;
  /** what found it: worker (GLiNER) or model (a local model) */
  engine: string;
}

/** How names are found in chats that mask names (GET /api/pseudonyms/detection). */
export interface NameDetectionStatus {
  /** what's in use: worker (GLiNER in the Python worker), model (a local model), off */
  engine: "worker" | "model" | "off";
  /** the setting: auto picks worker, then model */
  setting: "auto" | "worker" | "model" | "off";
  /** the local model used when engine is model */
  model: string | null;
  detail: string;
  /** the last failure, if the last scan failed */
  error: string | null;
}

/** A name a local model found, for you to confirm. */
export interface PseudonymSuggestion {
  name: string;
  aliases: string[];
  kind: PseudonymKind;
  /** already in the names file */
  known: boolean;
}

/** One MCP server from ~/.myllama/mcp.yaml (DESIGN.md §5.5). */
export interface McpServerInfo {
  name: string;
  transport: "stdio" | "http";
  /** the command line or URL */
  target: string;
  enabled: boolean;
  status: "off" | "starting" | "ready" | "error";
  error?: string;
  version?: string;
  /** default approval for its tools */
  policy: ToolPolicy;
  tools: Array<{ name: string; fullName: string; description: string; policy: ToolPolicy }>;
  /** the last lines the server wrote to stderr */
  stderr: string[];
}

export interface McpStatus {
  file: string;
  exists: boolean;
  /** mcp.yaml couldn't be read */
  error: string | null;
  servers: McpServerInfo[];
}

/** GET /api/skills/:name */
export interface SkillDetail extends SkillInfo {
  body: string;
  /** path under ~/.myllama for the file editor (editable skills only) */
  file: string | null;
}

export interface SkillInfo {
  /** GET /api/skills/claude: a copy is already in ~/.myllama/skills */
  imported?: boolean;
  name: string;
  description: string;
  /** myllama: ~/.myllama/skills · project: <project>/skills · claude: ~/.claude/skills · claude-synced: Claude's synced copies */
  source: "myllama" | "project" | "claude" | "claude-synced";
  /** the skill's folder */
  path: string;
  enabled: boolean;
  /** tokens of the instructions (SKILL.md body) */
  tokens: number;
  /** other files in the folder, relative paths */
  resources: string[];
  /** SKILL.md can be edited in myllama (Claude's skills are shown read-only) */
  editable: boolean;
  lastUsed?: string | null;
  uses?: number;
}

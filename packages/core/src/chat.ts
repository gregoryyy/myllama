// Models and providers, the conversation tree and its content parts, chat events, and the HTTP API's request and response shapes (DESIGN.md §1.1, §2.5, §11).
import type { CitationCheckResult } from "./citations.ts";
import type { CanvasDocument, DocType, DocumentVersionMeta } from "./documents.ts";
import type { ToolPolicy } from "./tools.ts";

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
  /** assistant: the tools it called in this turn (tool loop, DESIGN.md §10) */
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
  /** already clamped to the model's levels; each adapter maps it (DESIGN.md §1.6) */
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
  /** agent mode (DESIGN.md §1.5): the agent's own tools work in a folder, each risky call approved */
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
  /**
   * false: the agent's own file and shell tools are off, and it works through the host tools
   * (list_files, read_file…), whose results are masked: a chat that masks (M30). Agents that can't
   * turn theirs off (Codex) ignore it.
   */
  ownTools?: boolean;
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
  /** web search done before answering (DESIGN.md §6) */
  | { type: "sources"; query: string; provider?: string; results: WebSource[]; error?: string }
  /** deep research run that produced this answer (DESIGN.md §8) */
  | { type: "research"; state: ResearchState }
  /** claim check of this answer's citations against its sources (citations.ts) */
  | { type: "citation_check"; result: CitationCheckResult }
  /** on a summary node: what this compaction covers (DESIGN.md §3.5) */
  | { type: "compaction"; info: CompactionInfo }
  /** a canvas document this answer created or changed (DESIGN.md §12.2) */
  | { type: "document"; ref: DocumentRef }
  /** canvas.auto: ask (M33): a document the model wrote, offered in the answer; "Open in canvas" makes it one (documentId then) */
  | { type: "document_offer"; title: string; docType: string; language?: string; content: string; documentId?: string }
  /** the personal assistant's account of an answer (M45): what it used, what nothing backs, what stayed on this Mac */
  | { type: "assistant_report"; report: AssistantReport }
  /** a file attached to a user message (DESIGN.md §4) */
  | { type: "attachment"; file: AttachmentRef }
  /** a tool the model called while answering (DESIGN.md §10) */
  | { type: "tool_call"; call: ToolCallRecord }
  /** a message you sent while this answer was being written, which it took into account (steering) */
  | { type: "steer"; text: string }
  /** a rule that fired during this answer (ROAD.md §2 M18) */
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
  /** calls to this Mac or the local network run without asking (M28) */
  local?: boolean;
  status: "ready" | "error" | "off" | "loading";
  error?: string;
  operations: Array<{
    id: string;
    tool: string;
    method: string;
    path: string;
    summary: string;
    chosen: boolean;
    policy: ToolPolicy;
    tested?: string | null;
    stale?: boolean;
  }>;
  /** an API the model learned in a chat (M46), not added by hand */
  learned?: ApiLearned;
}

/** How a learned API stands (M46): drafted in a chat, waiting in the memory inbox, kept, out of date, or turned down. */
export type ApiLearnedStatus = "draft" | "pending" | "accepted" | "stale" | "rejected";

export interface ApiLearned {
  status: ApiLearnedStatus;
  /** what it is for, in a line */
  summary: string | null;
  /** the documentation it was learned from */
  docs: string[];
  /** where a key is made (when it needs one) */
  keyUrl: string | null;
  /** the chat that learned it */
  conversationId: string | null;
  /** when it was first accepted (its tools are offered in other chats from then on) */
  accepted: string | null;
  /** the spec's version: 1, then one more each time the model learns it again */
  version: number;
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
  /** files the tool made (an audio file, M25), shown and played in the answer */
  files?: AttachmentRef[];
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
  /** audio: a sound file a tool made (speech, M25); kept as a file, not read by models */
  kind: "image" | "document" | "audio";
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

/** A tag as stored: lower-case words joined by -, without #. */
export function cleanTag(t: string): string {
  return t
    .trim()
    .replace(/^#+/, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

export const cleanTags = (tags: string[]) => [...new Set(tags.map(cleanTag).filter(Boolean))].slice(0, 20);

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
  /** queued: waiting for other research runs to finish (at most two run at once); awaiting_answers: paused for the user
   *  to answer clarifying questions (M14); awaiting_plan: paused for the user to edit and approve the plan; interrupted:
   *  the server stopped mid-run */
  status: "queued" | "planning" | "awaiting_answers" | "awaiting_plan" | "researching" | "writing" | "done" | "error" | "stopped" | "interrupted";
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
  /** clarifying questions asked before planning (M14), each with the answer the model would assume; then what was answered
   *  ([] when the questions were skipped) */
  clarify?: { questions: Clarification[]; answers?: ClarifyAnswer[] };
  /** the part of a knowledge graph the run started from (M17) */
  graph?: { from: string; entities: number; relations: number };
}

/**
 * A part of a knowledge graph that deep research starts from (ROAD.md M17): a project's default, kept
 * in its knowledge-graph.yaml, or a run's own choice.
 */
export interface GraphSelection {
  /** a graph's id; absent: the graph chats use */
  graph?: string | null;
  /** a snapshot of it; absent: its current state */
  snapshot?: string | null;
  /** entity types (narrower ones included); empty: all */
  types?: string[];
  /** predicates of the relations kept; empty: all */
  predicates?: string[];
  /** library paths (globs like "deals/acme/**") the entities must be found in; empty: all */
  files?: string[];
  /** steps around the entities the question names (0–2; default 1) */
  hops?: number;
  /** at most this many entities (default 30) */
  limit?: number;
}

/** Limits for one research run (the rest of config.yaml's research budget applies). */
export interface ResearchLimits {
  maxMinutes?: number;
  maxCostUsd?: number;
  maxSubquestions?: number;
}

/** A run's graph basis: the project's default, none, or a selection of its own. */
export type GraphChoice = "default" | "none" | GraphSelection;

/** A clarifying question for deep research, with the answer the model would assume if you don't say. */
export interface Clarification {
  question: string;
  suggestion: string;
}

export interface ClarifyAnswer {
  question: string;
  answer: string;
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
  /** kept word for word through compaction (ROAD.md §3 M21) */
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

/** A process myllama starts, watches or relies on (GET /api/services, ARCH.md §2). */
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
  /** not turned off in config.yaml */
  enabled: boolean;
  /** running now: started with myllama and not turned off since (turning one on that didn't start needs a restart) */
  active: boolean;
  hooks: string[];
  tools: string[];
  services: string[];
  /** an extension package (M34): where it is, whether it has a browser part, why it couldn't load */
  extension?: { dir: string; api: number; web: boolean; description?: string };
  error?: string;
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
/** What an assistant answer used and kept local (M45). */
export interface AssistantReport {
  /** the model, and whether it ran on this Mac */
  model: { ref: string; local: boolean };
  /** what went to an online model (null: nothing left this Mac) */
  sent: { provider: string; masked: { names: boolean; identifiers: boolean } } | null;
  /** facts kept from an online model by their privacy rule ("Calendar") */
  withheld: string[];
  /** the things from the graph and the sources the answer cites */
  used: { entities: string[]; sources: Array<{ n: number; title: string }>; memory: boolean };
  /** sentences that state something, and the ones no fact backs (no citation of the user's facts) */
  sentences: number;
  unbacked: string[];
  /** sentences that cite the web, not the user's facts */
  web: number;
  /** the answer says it can't answer from the facts */
  declined: boolean;
}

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
  /** what the knowledge graph part was about: the entities the message named (M42) */
  graph?: string[];
  /** the source numbers of the user's own facts (the graph part and what integrations add, M45), first to last */
  facts?: { first: number; last: number };
  /** facts kept from an online model by their privacy rule (M45) */
  withheld?: string[];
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
  /** chat-level system prompt (DESIGN.md §3.1 item 6) */
  systemPrompt?: string | null;
  /** canvas documents open in this chat; they go into the context (DESIGN.md §12.2) */
  openDocuments?: string[];
  /** agent mode: Claude Code / Codex work in this folder (DESIGN.md §1.5) */
  agent?: AgentSettings | null;
  /** pseudonymize names for non-local models; null: the project's default */
  pseudonymize?: boolean | null;
  /** mask identifiers (emails, phone numbers…) for non-local models; null: the project's default */
  mask?: boolean | null;
  /** search the library when answering; null: the project's default (off outside projects) */
  library?: boolean | null;
  /** only these library folders (absolute paths, M31); null: the project's, else the whole library */
  libraryFolders?: string[] | null;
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

/**
 * A node's text (or thinking). Text written in different tool rounds is stored as separate parts with
 * the tool calls between them; each round starts a new paragraph instead of running on.
 */
export function nodeText(node: Pick<MessageNode, "content">, type: "text" | "thinking" = "text"): string {
  let out = "";
  let between = false;
  for (const p of node.content) {
    if (p.type !== type) {
      between = out !== "";
      continue;
    }
    const text = (p as Extract<ContentPart, { type: "text" | "thinking" }>).text;
    if (between && text && !/\s$/.test(out) && !/^\s/.test(text)) out += "\n\n";
    out += text;
    between = false;
  }
  return out;
}

export function nodeSources(node: Pick<MessageNode, "content">): Extract<ContentPart, { type: "sources" }> | undefined {
  return node.content.find((p): p is Extract<ContentPart, { type: "sources" }> => p.type === "sources");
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
  /** deep research: the part of a knowledge graph it starts from (M17; default: the project's) */
  researchGraph?: GraphChoice;
  /** deep research: limits for this run instead of config.yaml's (a question of the research workspace, M17) */
  researchBudget?: ResearchLimits;
  /** deep research: ask clarifying questions first (default: config.yaml's research.clarify); false for a branch run */
  researchClarify?: boolean;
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
  /** canvas.auto: ask (M33): a document offered in the answer, while it is written */
  | { type: "offer"; status: "streaming" | "done"; title: string; docType: string; content?: string }
  | { type: "offer_delta"; text: string }
  /** a tool call started, finished, or waits for your approval */
  | {
      type: "tool";
      call: ToolCallRecord;
      approval?: {
        id: string;
        /** a second yes is offered: "Allow for this chat" (MCP sampling, M32), or rememberLabel ("Always for this API", M28) */
        remember?: boolean;
        rememberLabel?: string;
        /** a key is asked for instead (M46): saved to the Keychain, never shown to the model */
        secret?: { label: string; url?: string | null };
      };
    }
  /** the history is being compacted before this answer (auto compaction) */
  | { type: "compaction"; status: "running" | "done" | "error"; node?: MessageNode; error?: string }
  /** a steering message reached the model (POST /api/nodes/:id/steer) */
  | { type: "steered"; text: string }
  | Exclude<ChatEvent, { type: "search" | "provider_state" | "tool_call" | "turn_raw" }>
  | { type: "final"; node: MessageNode; conversation: Conversation };

export interface ConversationDetail {
  conversation: Conversation;
  /** an answer running in this chat now (its assistant node): follow it with POST /api/answers/:id/follow (M33) */
  running?: string | null;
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
  return nodes.filter((n) => n.parentId === node.parentId && n.role === node.role).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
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

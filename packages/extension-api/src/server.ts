// The server side of an extension (M34, ARCH.md §2). An extension's server part exports
// `defineExtension({...})`; the backend gives it an ExtensionContext: narrow views of what the server
// shares, never the server's own objects. Its routes are mounted at /api/ext/<id>.
import type { DatabaseSync } from "node:sqlite";
import type {
  AttachmentRef,
  ChatEvent,
  ChatMessage,
  ChatRequest,
  Clarification,
  ClarifyAnswer,
  Conversation,
  Effort,
  GraphChoice,
  GraphSelection,
  ModelInfo,
  ResearchLimits,
  ResearchState,
  Provider,
  ServerChatEvent,
  UsageKind,
  WebSource,
} from "@myllama/core";
import type { Documents } from "@myllama/documents/documents";
import type { ServerEvent } from "@myllama/kernel/events";
import type { ContextContribution, ContextScope, FactsPart, HookMap, HookName, ToolVerdict } from "@myllama/kernel/hooks";
import type { Service } from "@myllama/kernel/services";
import type { NameMap, PrivacyConv, PrivacyParts } from "@myllama/privacy/pseudonyms";
import type { ResearchBudget } from "@myllama/research/research";
import type { Store } from "@myllama/store/db";
import type { BuiltIn } from "@myllama/tools/tools";
import type { Worker } from "@myllama/retrieval/worker";
import type { Library } from "@myllama/retrieval/library";
import type { Hono } from "hono";

export { BudgetBlocked, ModelFailed } from "./http.ts";
export type { BuiltIn, ContextContribution, ContextScope, FactsPart, Service, ServerEvent, HookMap, HookName, ToolVerdict };

/** Hooks an extension registers: a hook, or { fn, priority } (lower runs first). */
export type ExtensionHooks = { [K in HookName]?: HookMap[K] | { fn: HookMap[K]; priority: number } };

export interface ServerExtension {
  /** create its objects (the context is the same in every call) */
  init?(ctx: ExtensionContext): void | Promise<void>;
  hooks?(ctx: ExtensionContext): ExtensionHooks;
  tools?(ctx: ExtensionContext): BuiltIn[];
  services?(ctx: ExtensionContext): Service[];
  /** chat providers it adds: each one a provider type that providers.yaml entries can use */
  providers?(ctx: ExtensionContext): ProviderType[];
  /** its endpoints; `app` is mounted at /api/ext/<id> once every extension started */
  routes?(app: Hono, ctx: ExtensionContext): void;
  /**
   * endpoints other programs call with their own credentials (the OpenAI-compatible API, M26), mounted
   * at `publicPath` ("/v1") outside the launch token that guards /api. The extension checks access itself.
   */
  publicPath?: `/${string}`;
  publicRoutes?(app: Hono, ctx: ExtensionContext): void;
  stop?(ctx: ExtensionContext): void | Promise<void>;
}

export const defineExtension = (e: ServerExtension): ServerExtension => e;

/** A provider type an extension adds (M35): Claude Code, Codex and Vibe are extensions of this kind. */
export interface ProviderType {
  /** the `type` in providers.yaml ("claude-code") */
  type: string;
  /** a provider for one providers.yaml entry: its id and its other fields (binary, models…) */
  create(entry: { id: string; options: Record<string, unknown> }): Provider;
}

/** The settings an extension can read (config.yaml, as myllama read it). */
export interface HostConfig {
  memoryEnabled: boolean;
  /** memories suggested after each answer (M39): which wait in the inbox, and the model (null: pick a local one) */
  memoryExtract: { enabled: boolean; confirm: "all" | "inferred" | "none"; model: string | null };
  /** dictation: the whisper.cpp model (null: look for one) and the spoken language */
  voice: { model: string | null; language: string };
  /** how each tool runs: on its own, after asking, or never (config.yaml tools:) */
  toolPolicies: Record<string, "auto" | "ask" | "deny">;
  /** the server's port (other apps reach it at http://localhost:<port>) */
  port: number;
}

/** Chats, as far as extensions may read and change them. */
export type ChatStore = Pick<
  Store,
  | "getConversation"
  | "listConversations"
  | "ancestors"
  | "createConversation"
  | "insertNode"
  | "getNode"
  | "isVisible"
  | "visibleNodes"
  | "updateConversation"
  | "setNodeContent"
  | "finishNode"
  | "insertUsage"
  | "pricer"
  | "setStarred"
  | "starredNodes"
  | "annotations"
  | "annotation"
  | "addAnnotation"
  | "updateAnnotation"
  | "deleteAnnotation"
  | "tags"
>;

/** The Python worker, for extensions that run models in it. */
/** The document library (DESIGN.md §5): its files and their extracted text, read-only. */
export type LibraryAccess = Pick<Library, "files" | "file" | "fileText" | "status" | "search">;

export type WorkerAccess = Pick<Worker, "addExtras" | "addRuntime" | "status" | "ready" | "tts" | "voices" | "speak">;

/** A chat model, resolved from its reference ("anthropic:claude-sonnet-5-5"). */
export interface ResolvedModel {
  provider: Provider;
  providerId: string;
  modelId: string;
  model: ModelInfo;
  ref: string;
}

/**
 * How a model call outside a chat's own reply is made (`ctx.models.ask` and `stream`). Every such call
 * goes through one path, so each one is masked, held to the budgets and counted the same way:
 * - masking: an online model sees the chat's (or else the project's) masked text; a local one the real text;
 * - budgets: a call to an API model stops with `BudgetBlocked` when a budget for it is used up;
 * - usage: what the provider reports is recorded under `kind`, with the chat and project.
 */
export interface ModelCallOptions {
  /** what the call is for, in the usage statistics */
  kind: UsageKind;
  /** a chat: its masking switches apply, and the usage counts toward it (no id: a chat not created yet) */
  conversation?: PrivacyConv | null;
  /** an answer in that chat the call is about (the usage is shown with it) */
  nodeId?: string | null;
  /** the project whose masking and budget apply when there is no chat (null: the defaults) */
  projectId?: string | null;
  /** the name map to use instead of the chat's or project's; null sends the real text */
  privacy?: NameMap | null;
  /** false: don't stop at a used-up budget (for calls that are part of sending a chat, which only warns) */
  budget?: boolean;
  signal?: AbortSignal;
}

/** A one-off question: `ask` returns the reply's text. */
export interface ModelAskOptions extends ModelCallOptions {
  /** thinking (default: the model's own default; "off" for none) */
  effort?: Effort;
  temperature?: number;
  maxOutputTokens?: number;
  /** stop waiting after this long (default 10 minutes) */
  timeoutMs?: number;
}

export interface ModelCalls {
  /**
   * Ask once and return the reply's text. Throws `ModelFailed` (503) when the model fails or declines
   * without text, and `BudgetBlocked` (429) when a budget is used up; route handlers turn both into
   * JSON errors (withErrors).
   */
  ask(ref: string, messages: ChatMessage[], opts: ModelAskOptions): Promise<string>;
  /**
   * The model's events for one request, masked and counted (`model` is filled in, and the model's
   * options from models.yaml where the request leaves them out). Throws `BudgetBlocked` before sending.
   */
  stream(ref: string, req: Omit<ChatRequest, "model">, opts: ModelCallOptions): AsyncIterable<ChatEvent>;
}

export interface ExtensionContext {
  readonly id: string;
  /** ~/.myllama (or $MYLLAMA_HOME) */
  readonly home: string;
  /** where myllama keeps its data (the database, uploads) */
  readonly dataDir: string;
  config(): HostConfig;
  /** tell the browser something changed (GET /api/events) */
  broadcast(ev: ServerEvent): void;
  secrets: {
    /** the value of a secret reference ("keychain:name", "env:NAME", a literal) */
    resolve(ref: string | undefined): string | null;
    set(name: string, value: string): void;
  };
  chats: ChatStore;
  /** the database, for the extension's own tables */
  db: DatabaseSync;
  projects: {
    exists(id: string): boolean;
    /** the projects a project reads (their memory and graph, M45), with the ones those read */
    reads(id: string): string[];
    /** a project's name and its assistant settings (M45); null when there is no such project */
    info(id: string): { name: string; assistant: { on: boolean; online: boolean } | null; pseudonymize: boolean; mask: boolean } | null;
  };
  documents: Documents;
  /** store a file the extension made (speech…), to show in an answer or attach (M25) */
  uploads: {
    add(name: string, data: Uint8Array, mime?: string): AttachmentRef;
    /** an attached document's extracted text (null: none, or not a document) */
    text(sha: string): string | null;
  };
  /** a canvas document changed: other windows and its project file follow */
  documentChanged(id: string, versionId: string, content: string): void;
  worker: WorkerAccess;
  /** the library's indexed files and their text (Markdown with <!-- page N --> markers) */
  library: LibraryAccess;
  models: {
    /** every model the providers offer now (refresh: ask them again) */
    list(refresh?: boolean): Promise<ModelInfo[]>;
    resolve(ref: string): Promise<ResolvedModel>;
    billing(providerId: string): "local" | "api" | "subscription";
    /** the model's options from models.yaml, and the provider's output limit */
    options(ref: string): { keepAlive?: string; numCtx?: number; temperature?: number; maxOutputTokens?: number };
    /** ask a model once, masked, within the budgets and counted (ModelCalls) */
    ask: ModelCalls["ask"];
    /** a model's events for one request, masked, within the budgets and counted (ModelCalls) */
    stream: ModelCalls["stream"];
  };
  search: {
    /** the web search set up in Settings → Search */
    web(query: string, signal: AbortSignal): Promise<{ provider: string; results: WebSource[] }>;
    /** the web search set up now, or null when there is none */
    provider(): string | null;
    /** a public web page as Markdown, through the page pipeline (the worker's trafilatura, Readability, the file pipeline for PDF and Office) */
    page(url: string, signal: AbortSignal, maxChars?: number): Promise<{ url: string; title: string; text: string; date: string | null; extractor: string }>;
  };
  budgets: {
    /** why a request is blocked (a budget covering this provider or project is used up), or null */
    blocked(providerId: string, projectId: string | null): string | null;
  };
  privacy: {
    /** the name map that hides what `parts` lists (masking), or null */
    namesFor(parts: PrivacyParts, conversationId: string | null): NameMap | null;
    /** the name map for a request outside a chat: the project's masking (or the default) for this provider, or null */
    forRequest(projectId: string | null, providerId: string): NameMap | null;
  };
  prompts: {
    /** the system prompt a chat in this project starts from (AGENTS.md, the project's prompt), without the canvas and skills instructions */
    system(projectId: string | null, modelRef: string): string | null;
  };
  /** offer one of the contracts the core uses (below) */
  provide<K extends keyof Provided>(name: K, impl: Provided[K]): void;
  /** a contract another extension provides (at call time: it may load after this one), or undefined */
  provided<K extends keyof Provided>(name: K): Provided[K] | undefined;
}

// ---------- contracts the core uses when an extension offers them

/** What a deep research job is started with (stored, so it can be resumed). */
export interface ResearchJobInput {
  question: string;
  context: ChatMessage[];
  system: string | null;
  mode: "native" | "myllama";
  effort?: Effort;
  budget: ResearchBudget;
  reviewPlan: boolean;
  /** ask clarifying questions before planning when the question is vague (M14; config.yaml `research.clarify`) */
  clarify?: boolean;
  /** the questions it asked and what the user answered ([] when skipped) */
  questions?: Clarification[];
  answers?: ClarifyAnswer[];
  sourcesLabel: string;
  /** the chat uses the library: each sub-question searches it too */
  library?: boolean;
  /** false: no web search is set up, so only the library is searched */
  web?: boolean;
  /** what the chat hides from this (non-local) model */
  privacy?: PrivacyParts;
  /** jobs saved before masking had its own switch: names and identifiers */
  pseudonymize?: boolean;
  /** what the user added while it ran (steering), kept so a resumed run still knows */
  added?: string[];
  /** the part of a knowledge graph it starts from (M17): the run's choice (default: the project's) */
  graph?: GraphChoice;
  /** …and what that gave when the run started, kept so a resumed run uses the same */
  graphBasis?: GraphBasis | null;
}

/** Deep research (the research extension): the chat starts a job for an answer and shows its progress. */
export interface ResearchRunner {
  start(args: { conversation: Conversation; nodeId: string; model: ResolvedModel; input: ResearchJobInput }): void;
  subscribe(nodeId: string, fn: (e: ServerChatEvent) => void): { unsubscribe: () => void; done: Promise<void> } | null;
  /** a message for a running job; false when none runs for this answer */
  steer(nodeId: string, text: string): boolean;
}

/** A term in a parsed RDF triple: an IRI, a blank node ("_:b0") or a literal. */
export type RdfTerm = { type: "iri" | "blank"; value: string } | { type: "literal"; value: string; lang?: string; datatype?: string };

/** One triple from an RDF file (the graph name of quads is dropped). */
export interface RdfTriple {
  s: RdfTerm;
  p: string;
  o: RdfTerm;
}

export type RdfFormat = "turtle" | "ntriples" | "trig" | "nquads" | "rdfxml" | "jsonld";

/** RDF parsers (the rdf extension): ontologies and vocabularies for the knowledge graph (M16). */
export interface RdfParser {
  formats: RdfFormat[];
  /** the triples of a file; nothing is fetched from the web (JSON-LD remote contexts are refused) */
  parse(text: string, format: RdfFormat, baseIri?: string): Promise<RdfTriple[]>;
}

/** What deep research starts from (M17): a part of a knowledge graph, as text for the planner and the report. */
export interface GraphBasis {
  /** one line per entity with its relations; places cited as [[g1]], [[g2]]… into `sources` */
  text: string;
  sources: WebSource[];
  entities: string[];
  relations: number;
  /** where it came from, for the report: the graph, its snapshot and ontology */
  from: string;
}

/** The knowledge graph (the knowledge-graph extension), for other extensions. */
export interface KnowledgeGraphAccess {
  /** the part of a graph a research question starts from; null when the choice is "none" or nothing fits */
  basis(question: string, o: { projectId: string | null; choice?: GraphChoice }): GraphBasis | null;
  /** the entities a text names, in the graph a project's research starts from (its default, else the chats graph) */
  named(text: string, o: { projectId: string | null; max?: number }): string[];
  /** a project's own graph (M27): reuse or make a graph of this name, import an ontology into it, make it the project's research basis, and extract the files */
  setup(o: GraphSetup): Promise<{ graphId: string }>;
  /** how the extraction running now (or last) goes */
  extraction(): {
    status: "idle" | "running" | "done" | "stopped" | "error";
    graph: string | null;
    done: number;
    total: number;
    errors: string[];
    note: string | null;
  };
  /** the entities of these types (narrower ones included) in a project's research graph, the most mentioned first, with where they were found */
  entities(projectId: string, o: { types?: string[]; limit?: number }): Array<{ label: string; type: string; description: string | null; places: WebSource[] }>;
  /** what you confirmed from a chat (a memory suggestion, M39) into the chat's graph (its project's, else the default), the chat cited as the place (M43) */
  fromChat(o: ChatFacts): void;
}

/** Things and relations confirmed from a chat, for the knowledge graph (M43). */
export interface ChatFacts {
  projectId: string | null;
  conversationId: string;
  nodeId: string | null;
  /** the things it is about; type when known */
  entities: Array<{ name: string; type?: string }>;
  relations: Array<{ src: string; rel: string; dst: string }>;
  /** what is cited for them: the fact, or the user's words */
  quote: string;
}

/** A project's own graph (M27): its name, an ontology, the research basis, and what to extract. */
export interface GraphSetup {
  projectId: string;
  /** the graph's name; a graph with this name is reused */
  graph: string;
  /** an ontology or vocabulary for it (CSV, or RDF with the rdf extension), by file name */
  ontology?: { name: string; file: string; content: string } | null;
  /** the project's research basis; its graph is set to this one */
  basis?: GraphSelection;
  /** library files to extract */
  fileIds: number[];
  /** the model to extract with (default: a local model) */
  model?: string | null;
}

/** The research workspace (the research extension, M17), for other extensions (M27). */
export interface ResearchWorkspace {
  /** add questions to a project's tree, each with questions under it; one already there (same text, same place) is skipped; returns how many were added */
  seed(projectId: string, questions: SeedQuestion[]): number;
  /** research a question now, on the server, in its own chat in the project (added to the tree), without clarifying questions */
  ask(o: { projectId: string; question: string; modelRef: string; limits?: ResearchLimits; web?: boolean }): Promise<{ questionId: string; nodeId: string }>;
  /** a run's state, short answer and report with its numbered sources; null when there is no such run */
  result(
    nodeId: string,
  ): { status: ResearchState["status"]; answer: string | null; documentId: string | null; report: string | null; sources: WebSource[] } | null;
}

export interface SeedQuestion {
  question: string;
  notes?: string;
  children?: SeedQuestion[];
}

/** memory.md and a project's memory.md, line by line (the `memory` extension), for memory suggestions (M39) */
export interface MemoryFileAccess {
  /** the remembered lines: for all chats (null) or a project's */
  items(projectId: string | null): string[];
  /** put `text` in place of the line that reads `line` (case aside); false when that line is gone */
  replace(projectId: string | null, line: string, text: string): boolean;
  /** take out the line that reads `line`; false when it is gone */
  remove(projectId: string | null, line: string): boolean;
  /** add a line (as /remember does); false when it is there already */
  add(projectId: string | null, line: string): boolean;
}

/** Speech to text on this machine (the voice extension's whisper.cpp), for audio attachments (M31). */
export interface Transcriber {
  /** null when it can run, else why not */
  problem(): string | null;
  /** a sound file's words; `timeoutMs` for long recordings */
  transcribe(path: string, o?: { timeoutMs?: number }): Promise<{ text: string; model: string; ms: number }>;
}

/** A learned API's profile, as the memory inbox shows and keeps it (M46). */
export interface ApiProfile {
  /** its name in apis.yaml ("open-meteo") */
  name: string;
  title: string;
  /** what it is for, in a line */
  summary: string;
  baseUrl: string;
  auth: "none" | "bearer" | "header" | "query";
  docs: string[];
  /** the operations that worked when tested */
  operations: Array<{ id: string; method: string; path: string; summary: string }>;
  /** the spec file (relative to ~/.myllama) and its version */
  spec: string;
  version: number;
  /** when it was tested */
  tested: string;
}

/** The memory inbox (agent memory, M39), for profiles other extensions propose (M46). */
export interface MemoryInbox {
  /** propose a learned API: it waits in the inbox, or is kept at once when Settings → Memory says so; null when memory is off */
  proposeApi(p: ApiProfile, w: { projectId: string | null; conversationId: string | null }): { id: string; status: "pending" | "accepted" } | null;
}

/** Learned APIs (the apis extension, M46): told what you decided in the memory inbox. */
export interface ApiProfiles {
  /** accepted: its tools are offered in chats that name it; rejected: no longer offered */
  decided(name: string, decision: "accepted" | "rejected"): void;
}

export interface Provided {
  memoryFile: MemoryFileAccess;
  memoryInbox: MemoryInbox;
  apiProfiles: ApiProfiles;
  transcriber: Transcriber;
  research: ResearchRunner;
  researchWorkspace: ResearchWorkspace;
  rdf: RdfParser;
  knowledgeGraph: KnowledgeGraphAccess;
}

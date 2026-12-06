// What a chat turn works with: the services it needs (ChatCtx) and the model it runs on.
import {
  clampEffort,
  parseModelRef,
  type AttachmentRef,
  type ChatEvent,
  type ChatRequest,
  type Conversation,
  type Effort,
  type MessageNode,
  type ModelInfo,
  type UsageEvent,
} from "@myllama/core";
import type { HookBus } from "@myllama/kernel/hooks";
import type { Scratch } from "@myllama/retrieval/scratch";
import type { Workflows } from "@myllama/agents/workflows";
import type { SearchSettings } from "@myllama/search";
import type { ContextService } from "../context.ts";
import type { Store } from "@myllama/store/db";
import type { Documents } from "@myllama/documents/documents";
import type { Library } from "@myllama/retrieval/library";
import type { Mcp } from "../mcp.ts";
import type { ProjectDocs } from "../projectDocs.ts";
import type { Projects } from "../projects.ts";
import type { Providers } from "../providers.ts";
import type { NameMap } from "@myllama/privacy/pseudonyms";
import type { ResearchBudget } from "@myllama/research/research";
import type { ModelCallOptions, ModelCalls, ResearchRunner } from "@myllama/extension-api/server";
import type { Skills } from "../skills.ts";
import type { Uploads } from "@myllama/retrieval/uploads";
import { HttpError } from "./http.ts";

/** most rounds of tool calls in one answer */
export const MAX_TOOL_ROUNDS = 8;
/** …and in agent mode with myllama's workspace tools (M22) */
export const AGENT_MAX_ROUNDS = 40;

/** Providers that run their own tool loop: myllama's tools go to them as host tools. */
export const AGENT_PROVIDERS = new Set(["claude-code", "codex", "vibe"]);
/** agents whose own file tools can be turned off, so what they read in a masking chat is masked (M30); Codex's can't */
export const MASKING_AGENTS = new Set(["claude-code", "vibe"]);

/**
 * The folder myllama's workspace tools work in this turn (M22), or null: models that run our tool loop
 * and call tools, and agents whose own file tools are turned off because the chat masks (M30).
 */
export function workspaceFor(o: {
  agent: { cwd: string } | null | undefined;
  providerType: string;
  masking: boolean;
  callsTools: boolean;
}): { cwd: string } | null {
  if (!o.agent) return null;
  if (AGENT_PROVIDERS.has(o.providerType)) return o.masking && MASKING_AGENTS.has(o.providerType) ? { cwd: o.agent.cwd } : null;
  return o.callsTools ? { cwd: o.agent.cwd } : null;
}

/** The host's own options: what the first call of an answer sent, for the context meter. */
export interface HostCallOptions extends ModelCallOptions {
  segments?: UsageEvent["segments"];
}

/** ModelCalls as the host uses them: a model already resolved (a chat's reply), and the host's options. */
export interface HostModelCalls extends ModelCalls {
  stream(model: string | ResolvedModel, req: Omit<ChatRequest, "model">, opts: HostCallOptions): AsyncIterable<ChatEvent>;
}

export interface ChatCtx {
  store: Store;
  providers: Providers;
  /** every model call, the reply's own included: masked, within the budgets, counted */
  calls: HostModelCalls;
  /** current web search settings (config + keys) */
  search: () => SearchSettings;
  /** current deep research budget (config.yaml `research:`) */
  researchBudget: () => ResearchBudget;
  /** ask clarifying questions before planning a vague question (config.yaml `research.clarify`: auto, the default, or off; M14) */
  researchClarify: () => boolean;
  /** pause research runs after planning for the user to edit the plan (config.yaml `research.reviewPlan`) */
  researchReviewPlan: () => boolean;
  /** deep research (the research extension), or undefined when it's off */
  research: () => ResearchRunner | undefined;
  /** the map for what a chat hides from this provider (names, identifiers; non-local), else null */
  privacy: (conv: Pick<Conversation, "id" | "pseudonymize" | "mask" | "projectId">, providerId: string) => NameMap | null;
  context: ContextService;
  projects: Projects;
  documents: Documents;
  projectDocs: ProjectDocs;
  uploads: Uploads;
  library: Library;
  skills: Skills;
  mcp: Mcp;
  /** where features step into a turn (ARCH.md §2) */
  hooks: HookBus;
  /** each chat's scratch store (M21) */
  scratch: Scratch;
  /** workflow files (M22) */
  workflows: Workflows;
}

export type { ResolvedModel } from "@myllama/extension-api/server";
import type { ResolvedModel } from "@myllama/extension-api/server";

export async function resolveModel(providers: Providers, ref: string): Promise<ResolvedModel> {
  let providerId: string;
  let modelId: string;
  try {
    ({ provider: providerId, model: modelId } = parseModelRef(ref));
  } catch (err) {
    throw new HttpError(400, (err as Error).message);
  }
  const provider = providers.get(providerId);
  if (!provider) throw new HttpError(400, `provider "${providerId}" is not configured`);
  const model = await providers.model(ref);
  if (!model) throw new HttpError(404, `model "${ref}" not found`);
  if (!model.capabilities.chat) throw new HttpError(400, `model "${ref}" does not support chat`);
  return { provider, providerId, modelId, model, ref };
}

/** Snap the requested (or default) effort to the model's levels; undefined if it has none. */
export function effortFor(providers: Providers, model: ModelInfo, requested: Effort | undefined): Effort | undefined {
  return clampEffort(model.capabilities.effortLevels, requested ?? providers.config.defaultEffort);
}

/** Effort recorded on a node; M1–M2 rows stored a think flag instead. */
/** Whether a chat searches the library: its own setting, else its project's; never with nothing indexed. */
export function chatLibrary(ctx: Pick<ChatCtx, "projects" | "library">, conv: Pick<Conversation, "library" | "projectId">, asked?: boolean): boolean {
  const project = conv.projectId && ctx.projects.exists(conv.projectId) ? ctx.projects.get(conv.projectId) : null;
  const on = asked ?? conv.library ?? project?.library === true;
  return on && ctx.library.status().indexed > 0;
}

/** What a chat's searches may return (M31): the library (its folders), a project's indexed documents, long attachments. */
export interface LibraryScope {
  /** the library's own folders */
  library: boolean;
  /** only these library folders (none: all) */
  folders: string[];
  /** "project:<id>" (indexed documents), "att:<sha>" (an attachment too long to send whole) */
  scopes: string[];
}

/**
 * A chat's search scope for this turn. A project's indexed documents and the chat's long attachments
 * are registered with the library here (indexed in the background the first time), so they're found
 * by library_search and the automatic search even with the Library switch off.
 */
export function libraryScope(
  ctx: Pick<ChatCtx, "projects" | "library" | "projectDocs" | "uploads">,
  conv: Pick<Conversation, "projectId" | "libraryFolders">,
  o: { library: boolean; attachments: AttachmentRef[]; inlineLimit: number },
): LibraryScope {
  const project = conv.projectId && ctx.projects.exists(conv.projectId) ? ctx.projects.get(conv.projectId) : null;
  const scopes: string[] = [];
  if (project) {
    const docs = ctx.projectDocs.indexed(project.id);
    ctx.library.syncScope(`project:${project.id}`, docs);
    if (docs.length) scopes.push(`project:${project.id}`);
  }
  for (const a of o.attachments) {
    if (a.kind !== "document" || (a.tokens ?? 0) <= o.inlineLimit || scopes.includes(`att:${a.sha}`)) continue;
    ctx.library.syncScope(`att:${a.sha}`, [{ path: ctx.uploads.blobPath(a.sha, a.name), rel: a.name }]);
    scopes.push(`att:${a.sha}`);
  }
  return { library: o.library, folders: chatFolders(ctx, conv), scopes };
}

/** The library folders a chat searches and reads (M31): its own, else its project's; none: all. */
export function chatFolders(ctx: Pick<ChatCtx, "projects">, conv: Pick<Conversation, "projectId" | "libraryFolders">): string[] {
  const project = conv.projectId && ctx.projects.exists(conv.projectId) ? ctx.projects.get(conv.projectId) : null;
  return conv.libraryFolders ?? project?.libraryFolders ?? [];
}

/** The search options for a scope (nothing when it allows nothing). */
export const searchIn = (s: LibraryScope) => ({ library: s.library, folders: s.folders, scopes: s.scopes });

export function nodeEffort(node: MessageNode): Effort | undefined {
  if (node.effort) return node.effort;
  if (node.think === false) return "off";
  if (node.think !== undefined && node.think !== null) return "high";
  return undefined;
}

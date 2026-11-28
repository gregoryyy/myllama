// Chat endpoints. All three stream the assistant reply over SSE and persist it with its usage:
//   POST /api/messages          new user message (optionally under a given parent)
//   POST /api/nodes/:id/edit    new sibling of a user message, then a reply   (DESIGN.md §4.2)
//   POST /api/nodes/:id/retry   new sibling of an assistant message           (DESIGN.md §4.4)
import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import {
  EFFORTS,
  activePath,
  clampEffort,
  nodeText,
  parseModelRef,
  type ChatMessage,
  type ContentPart,
  type Conversation,
  type Effort,
  type MessageNode,
  type ModelInfo,
  type Provider,
  type ServerChatEvent,
  type StopReason,
  type Usage,
  type WebSearchMode,
  type ToolCall,
  type ToolCallRecord,
  type ToolDef,
  type WebSource,
  type ResearchState,
  NATIVE_SEARCH_LABEL,
} from "@myllama/core";
import { webSearch, type SearchSettings } from "@myllama/search";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR } from "./config.ts";
import { runCompaction } from "./compactRoutes.ts";
import { CanvasWriter } from "./canvasWriter.ts";
import type { Documents } from "./documents.ts";
import { broadcast } from "./events.ts";
import type { ProjectDocs } from "./projectDocs.ts";
import type { Uploads } from "./uploads.ts";
import { hitSource, libraryBlock, type Library } from "./library.ts";
import { answerApproval, BUILT_IN, findTool, requestApproval } from "./tools.ts";
import { mayBeSkillRequest, skillRequest, type Skills } from "./skills.ts";
import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve as resolvePath } from "node:path";
import type { Mcp } from "./mcp.ts";


/** most rounds of tool calls in one answer */
const MAX_TOOL_ROUNDS = 8;

/** Tools offered this turn: the ones selected in the composer (if the model can call tools), plus
 * read_attachment whenever files are attached. Native web search replaces our web_search. */
function toolsForTurn(ctx: Ctx, rm: ResolvedModel, selected: string[], hasAttachments: boolean, native: boolean, projectId: string | null): ToolDef[] {
  if (!rm.model.capabilities.tools) return [];
  const want = new Set(selected);
  if (hasAttachments) want.add("read_attachment");
  if (ctx.skills.enabled(projectId).length) {
    want.add("load_skill");
    want.add("read_skill_file");
  }
  if (native) want.delete("web_search");
  const policies = ctx.providers.config.toolPolicies;
  // MCP: "mcp:<server>" selects a server's tools; full names (from a retried answer) select one tool
  const mcp = ctx.mcp.defs(want).filter((d) => (policies[d.name] ?? ctx.mcp.defaultPolicy(d.name)) !== "deny");
  return [...BUILT_IN.filter((t) => want.has(t.def.name) && policies[t.def.name] !== "deny").map((t) => t.def), ...mcp];
}

const ApprovalBody = z.object({ approve: z.boolean() });

/** POST /api/tool-approvals/:id — your answer to an "ask" tool call. */
export const handleApproval = withErrors(async (c) => {
  const body = await parse(c, ApprovalBody);
  return answerApproval(c.req.param("id")!, body.approve) ? c.json({ ok: true }) : c.json({ error: "that approval is no longer waiting" }, 404);
});
import { attachmentsOf, assembleContext, skillCommand, compactablePrefix, heuristicTotal, keepsThinking, modelSwitchNote, previousSample, type ContextService } from "./context.ts";
import type { Projects } from "./projects.ts";
import { fetchPageText } from "./pages.ts";
import { runResearch, type ResearchBudget } from "./research.ts";
import { activeSearchProvider } from "./search.ts";
import { queryFrom, sourcesBlock } from "./search.ts";
import type { Store } from "./db.ts";
import type { Providers } from "./providers.ts";

const EffortField = z.enum(EFFORTS).optional();

const SendBody = z.object({
  conversationId: z.string().optional(),
  parentId: z.string().nullable().optional(),
  text: z.string().min(1).max(1_000_000),
  modelRef: z.string().min(3),
  effort: EffortField,
  webSearch: z.union([z.boolean(), z.literal("native")]).optional(),
  research: z.boolean().optional(),
  library: z.boolean().optional(),
  tools: z.array(z.string().max(80)).max(300).optional(),
  projectId: z.string().nullable().optional(),
  systemPrompt: z.string().max(200_000).nullable().optional(),
  attachments: z.array(z.object({ sha: z.string().regex(/^[a-f0-9]{64}$/), name: z.string().min(1).max(300) })).max(20).optional(),
  /** agent mode for a new chat */
  agent: z.object({ cwd: z.string().min(1).max(1000), approvals: z.enum(["ask", "edits"]) }).nullable().optional(),
});
const EditBody = z.object({
  conversationId: z.string(),
  library: z.boolean().optional(),
  tools: z.array(z.string().max(80)).max(300).optional(),
  text: z.string().min(1).max(1_000_000),
  attachments: z.array(z.object({ sha: z.string().regex(/^[a-f0-9]{64}$/), name: z.string().min(1).max(300) })).max(20).optional(),

  modelRef: z.string().min(3),
  effort: EffortField,
  webSearch: z.union([z.boolean(), z.literal("native")]).optional(),
  research: z.boolean().optional(),
});
const RetryBody = z.object({
  conversationId: z.string(),
  library: z.boolean().optional(),
  tools: z.array(z.string().max(80)).max(300).optional(),
  modelRef: z.string().min(3).optional(),
  effort: EffortField,
  webSearch: z.union([z.boolean(), z.literal("native")]).optional(),
  research: z.boolean().optional(),
});

/** Providers that run their own tool loop: myllama's tools go to them as host tools. */
const AGENT_PROVIDERS = new Set(["claude-code", "codex"]);

/** A working folder for agent mode: an existing folder, by absolute path (~ allowed), not / or your home itself. */
export function agentFolder(path: string): string {
  const abs = resolvePath(path.trim().startsWith("~") ? join(homedir(), path.trim().slice(1)) : path.trim());
  let real: string;
  try {
    real = realpathSync(abs);
  } catch {
    throw new HttpError(400, `${path} doesn't exist`);
  }
  if (!statSync(real).isDirectory()) throw new HttpError(400, `${path} isn't a folder`);
  if (real === "/" || real === realpathSync(homedir())) throw new HttpError(400, "pick a project folder, not / or your whole home folder");
  return real;
}

export function titleFrom(text: string): string {
  const line = text.trim().split("\n").find((l) => l.trim()) ?? "New chat";
  const clean = line.replace(/^[#>*\-\s]+/, "").trim();
  return clean.length > 60 ? `${clean.slice(0, 57).trimEnd()}…` : clean || "New chat";
}

/** Flatten the active path into provider messages (no project or compaction). Kept for tests and simple callers. */
export function toChatMessages(path: MessageNode[], system: string | null, currentModelRef?: string): ChatMessage[] {
  return assembleContext({ prompts: { global: system, project: null, chatSystem: null }, path, summary: null, modelRef: currentModelRef ?? "" }).messages;
}

export { modelSwitchNote };

export class HttpError extends Error {
  constructor(
    readonly status: 400 | 404,
    message: string,
  ) {
    super(message);
  }
}

interface Ctx {
  store: Store;
  providers: Providers;
  /** current web search settings (config + keys) */
  search: () => SearchSettings;
  /** current deep research budget (config.yaml `research:`) */
  researchBudget: () => ResearchBudget;
  context: ContextService;
  projects: Projects;
  documents: Documents;
  projectDocs: ProjectDocs;
  uploads: Uploads;
  library: Library;
  skills: Skills;
  mcp: Mcp;
}

interface ResolvedModel {
  provider: Provider;
  providerId: string;
  modelId: string;
  model: ModelInfo;
  ref: string;
}

async function resolveModel(providers: Providers, ref: string): Promise<ResolvedModel> {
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
function effortFor(providers: Providers, model: ModelInfo, requested: Effort | undefined): Effort | undefined {
  return clampEffort(model.capabilities.effortLevels, requested ?? providers.config.defaultEffort);
}

/** Effort recorded on a node; M1–M2 rows stored a think flag instead. */
function nodeEffort(node: MessageNode): Effort | undefined {
  if (node.effort) return node.effort;
  if (node.think === false) return "off";
  if (node.think !== undefined && node.think !== null) return "high";
  return undefined;
}

async function parse<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new HttpError(400, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return parsed.data;
}

function liveConversation(store: Store, id: string): Conversation {
  const conv = store.getConversation(id);
  if (!conv) throw new HttpError(404, "conversation not found");
  return conv;
}

function visibleNode(store: Store, conv: Conversation, nodeId: string): MessageNode {
  const node = store.getNode(nodeId);
  if (!node || !store.isVisible(conv, nodeId)) throw new HttpError(404, "message not found in this conversation");
  return node;
}

function withErrors(fn: (c: Context, ctx: Ctx) => Promise<Response>) {
  return async (c: Context, ctx: Ctx): Promise<Response> => {
    try {
      return await fn(c, ctx);
    } catch (err) {
      if (err instanceof HttpError) return c.json({ error: err.message }, err.status);
      throw err;
    }
  };
}

/** Insert a user node under `parentId` and stream a reply to it. */
async function userTurn(
  c: Context,
  ctx: Ctx,
  args: {
    conversation: Conversation | null;
    parentId: string | null;
    text: string;
    modelRef: string;
    effort?: Effort;
    webSearch?: WebSearchMode;
    research?: boolean;
    projectId?: string | null;
    systemPrompt?: string | null;
    attachments?: Array<{ sha: string; name: string }>;
    tools?: string[];
    library?: boolean;
    agent?: { cwd: string; approvals: "ask" | "edits" } | null;
  },
): Promise<Response> {
  const { store, providers } = ctx;
  const rm = await resolveModel(providers, args.modelRef);
  // attached files: wait for extraction (usually done while you typed)
  const attachmentParts: ContentPart[] = [];
  for (const a of args.attachments ?? []) {
    const info = await ctx.uploads.ready(a.sha);
    if (!info) throw new HttpError(400, `file ${a.name} wasn't uploaded`);
    if (info.status === "error") throw new HttpError(400, `couldn't read ${a.name}: ${info.error}`);
    attachmentParts.push({ type: "attachment", file: ctx.uploads.ref(a.sha, a.name)! });
  }
  if (!args.conversation && args.projectId && !ctx.projects.exists(args.projectId)) throw new HttpError(404, "project not found");
  const agent = !args.conversation && args.agent ? { ...args.agent, cwd: agentFolder(args.agent.cwd) } : null;
  let conversation =
    args.conversation ?? store.createConversation(titleFrom(args.text), { projectId: args.projectId ?? null, systemPrompt: args.systemPrompt?.trim() || null, agent });
  const userNode = store.insertNode({
    conversationId: conversation.id,
    parentId: args.parentId,
    role: "user",
    content: [{ type: "text", text: args.text }, ...attachmentParts],
  });
  if (!conversation.rootId) conversation = store.updateConversation(conversation.id, { rootId: userNode.id })!;
  return streamReply(c, ctx, {
    conversation,
    userNode,
    rm,
    effort: effortFor(providers, rm.model, args.effort),
    webSearch: args.webSearch ?? false,
    research: !!args.research,
    emitUser: true,
    tools: args.tools,
    library: args.library,
  });
}

export const handleSend = withErrors(async (c, ctx) => {
  const body = await parse(c, SendBody);
  const conversation = body.conversationId ? liveConversation(ctx.store, body.conversationId) : null;
  let parentId: string | null = null;
  if (conversation) {
    parentId = body.parentId !== undefined ? body.parentId : conversation.activeLeafId;
    if (parentId) visibleNode(ctx.store, conversation, parentId);
  }
  return userTurn(c, ctx, {
    conversation,
    parentId,
    text: body.text,
    modelRef: body.modelRef,
    effort: body.effort,
    webSearch: body.webSearch,
    research: body.research,
    projectId: body.projectId,
    systemPrompt: body.systemPrompt,
    attachments: body.attachments,
    tools: body.tools,
    library: body.library,
    agent: body.agent,
  });
});

export const handleEdit = withErrors(async (c, ctx) => {
  const body = await parse(c, EditBody);
  const conversation = liveConversation(ctx.store, body.conversationId);
  const node = visibleNode(ctx.store, conversation, c.req.param("id")!);
  if (node.role !== "user") throw new HttpError(400, "only user messages can be edited");
  return userTurn(c, ctx, {
    conversation,
    parentId: node.parentId,
    text: body.text,
    modelRef: body.modelRef,
    effort: body.effort,
    webSearch: body.webSearch,
    research: body.research,
    attachments: body.attachments,
    tools: body.tools,
    library: body.library,
  });
});

export const handleRetry = withErrors(async (c, ctx) => {
  const body = await parse(c, RetryBody);
  const conversation = liveConversation(ctx.store, body.conversationId);
  const node = visibleNode(ctx.store, conversation, c.req.param("id")!);
  if (node.role !== "assistant" || !node.parentId) throw new HttpError(400, "only assistant replies can be retried");
  const userNode = visibleNode(ctx.store, conversation, node.parentId);
  const modelRef = body.modelRef ?? node.modelRef;
  if (!modelRef) throw new HttpError(400, "no model given");
  const rm = await resolveModel(ctx.providers, modelRef);
  const effort = effortFor(ctx.providers, rm.model, body.effort ?? (modelRef === node.modelRef ? nodeEffort(node) : undefined));
  const prior = node.content.find((p): p is Extract<ContentPart, { type: "sources" }> => p.type === "sources");
  const priorMode: WebSearchMode = prior ? (Object.values(NATIVE_SEARCH_LABEL).includes(prior.provider ?? "") ? "native" : true) : false;
  const webSearchFlag = body.webSearch ?? priorMode;
  const research = body.research ?? node.content.some((p) => p.type === "research");
  // a retry uses the tools selected now; without a selection, the ones the retried answer used
  const usedTools = [...new Set(node.content.flatMap((p) => (p.type === "tool_call" ? [p.call.name] : [])))];
  return streamReply(c, ctx, { conversation, userNode, rm, effort, webSearch: webSearchFlag, research, emitUser: false,
    tools: body.tools ?? usedTools,
    library: body.library ?? node.content.some((p) => (p.type === "tool_call" && p.call.name === "library_search") || (p.type === "sources" && p.provider === "Library")),
  });
});

/** Create an assistant node under `userNode`, make it the active leaf, and stream the reply into it. */
function streamReply(
  c: Context,
  ctx: Ctx,
  args: {
    conversation: Conversation;
    userNode: MessageNode;
    rm: ResolvedModel;
    effort?: Effort;
    webSearch: WebSearchMode;
    research?: boolean;
    emitUser: boolean;
    tools?: string[];
    library?: boolean;
  },
): Response {
  const { store, providers, search, researchBudget, context } = ctx;
  const { userNode, rm, effort } = args;
  const assistantNode = store.insertNode({
    conversationId: args.conversation.id,
    parentId: userNode.id,
    role: "assistant",
    content: [],
    modelRef: rm.ref,
    effort,
  });
  const conversation = store.updateConversation(args.conversation.id, { activeLeafId: assistantNode.id })!;
  const path = activePath(store.visibleNodes(conversation), userNode.id);
  const skillsByTool = context.skillsByTool(rm.ref, rm.model.capabilities.tools);
  const prompts = context.promptParts(conversation, null, rm.ref, { skillsByTool });
  // `/skill name …`: the skill goes in front of the message (context.ts); count the use once
  const asked = skillCommand(nodeText(userNode));
  const askedSkill = asked && args.emitUser ? ctx.skills.get(asked.name, conversation.projectId) : undefined;
  if (askedSkill?.enabled) store.skillUsed(askedSkill.name);
  const override = providers.override(rm.ref);
  const providerType = providers.typeOf(rm.providerId);
  // Anthropic requires max_tokens; others use their own default unless overridden
  const maxOutputTokens = override?.maxOutputTokens ?? (providerType === "anthropic" ? providers.config.maxOutputTokens : undefined);

  return streamSSE(c, async (stream) => {
    const abort = new AbortController();
    stream.onAbort(() => abort.abort());
    const send = async (e: ServerChatEvent) => {
      if (stream.aborted) return;
      try {
        await stream.writeSSE({ data: JSON.stringify(e) });
      } catch {
        abort.abort();
      }
    };

    await send({ type: "conversation", conversation });
    if (args.emitUser) await send({ type: "user_node", node: userNode });
    await send({ type: "assistant_node", node: assistantNode });

    // ---- context (DESIGN.md §6.1), compacting first when it would overflow (§6.5)
    let summary = context.summaryOn(conversation, path);
    const turnDocs = context.turnDocs(conversation, path, nodeText(userNode));
    const provider = providers.get(rm.providerId);
    const win = await context.windowInfo(rm.model, provider);
    const fileOpts = context.fileOptions(rm.model, win.window, conversation.projectId);
    {
      const pre = assembleContext({ ...fileOpts, prompts, path, summary, modelRef: rm.ref, turnDocs });
      const m = await context.measure(pre, rm.model, provider, { signal: abort.signal });
      const keep = providers.config.compaction.keepTurns;
      if (win.autoCompactAt && m.total > win.autoCompactAt && compactablePrefix(pre.history, keep).length) {
        await send({ type: "compaction", status: "running" });
        try {
          const node = await runCompaction(ctx, conversation, path, { auto: true, chatModelRef: rm.ref }, abort.signal);
          if (node) summary = node;
          await send({ type: "compaction", status: "done", node: node ?? undefined });
        } catch (err) {
          await send({ type: "compaction", status: "error", error: abort.signal.aborted ? "stopped" : (err as Error).message });
        }
      }
    }
    let assembled = assembleContext({ ...fileOpts, prompts, path, summary, modelRef: rm.ref, turnDocs });
    let messages = assembled.messages;
    // Provider state of the answer this turn continues (same model only), e.g. a Claude Code session to fork.
    // A session from before a compaction still holds the full history, so it isn't resumed.
    const prev = path.at(-2);
    let resume =
      prev?.role === "assistant" && prev.modelRef === rm.ref && prev.providerState && !(summary && prev.createdAt < summary.createdAt)
        ? prev.providerState
        : undefined;
    // Codex threads can't fork: resume one only while that answer is still its latest turn (not after a
    // retry, edit or branch continued it elsewhere)
    if (resume && typeof resume.threadId === "string" && store.threadAdvanced(resume.threadId, Number(resume.turns ?? 0))) resume = undefined;
    const recordEstimate = async () => {
      const heuristic = heuristicTotal(assembled);
      const m = await context.measure(assembled, rm.model, provider, { signal: abort.signal }).catch(() => null);
      store.setContextEstimate(assistantNode.id, heuristic, m?.total ?? heuristic);
      // what the context was made of, for the growth chart (DESIGN.md §6.6)
      const segments: Partial<Record<string, number>> = {};
      for (const seg of assembled.segments) segments[seg.kind] = (segments[seg.kind] ?? 0) + Math.round(seg.tokens * (m?.scale ?? 1));
      const prev = previousSample(assembled, rm.ref);
      // only when the session is actually resumed does it carry the previous answer's thinking
      return {
        heuristic,
        segments,
        prev: prev && resume && keepsThinking(providerType) ? { ...prev, heuristic: prev.heuristic - prev.thinking } : prev,
      };
    };

    if (args.research) {
      // ---- deep research: plan → gather → report, all on the chosen model (DESIGN.md §5.3)
      const modelNative = !!rm.model.capabilities.nativeWebSearch;
      const ourSearch = activeSearchProvider(search());
      const mode: "native" | "myllama" | null =
        args.webSearch === "native" && modelNative ? "native" : ourSearch ? "myllama" : modelNative ? "native" : null;
      const sourcesLabel = mode === "native" ? (NATIVE_SEARCH_LABEL[providerType ?? ""] ?? "web search") : `research via ${ourSearch}`;
      const system = messages[0]?.role === "system" ? messages[0].content : null;
      const history = messages.filter((m) => m.role !== "system").slice(0, -1);
      const question = nodeText(userNode);

      let text = "";
      let state: ResearchState | null = null;
      let found: Extract<ContentPart, { type: "sources" }>["results"] = [];
      const total: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
      const started = performance.now();
      let firstTextAt: number | undefined;
      let stopReason: StopReason = "end";
      let error: string | undefined;

      if (!mode) {
        stopReason = "error";
        error = "Deep research needs web search: set up a provider in Settings → Search, or pick a model with its own search.";
      } else {
        const runs = runResearch(
          { question, context: history, system, mode, effort, budget: researchBudget() },
          {
            llm: (req, signal) =>
              rm.provider.chat(
                {
                  model: rm.modelId,
                  messages: req.messages,
                  effort: effortFor(providers, rm.model, req.effort ?? effort),
                  nativeWebSearch: req.nativeWebSearch || undefined,
                  keepAlive: override?.keepAlive,
                  options: { numCtx: override?.numCtx, temperature: override?.temperature, maxOutputTokens },
                },
                signal,
              ),
            search: async (q, signal) => {
              const r = await webSearch(q, search(), { limit: 8, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) });
              return { provider: r.provider, results: r.results };
            },
            fetchPage: (url, signal) => fetchPageText(url, { signal }),
          },
          abort.signal,
        );
        for await (const out of runs) {
          if (out.type === "state") {
            state = out.state;
            await send({ type: "research", state: out.state });
          } else if (out.type === "sources") {
            found = out.sources;
            await send({ type: "search", status: "done", query: question, provider: sourcesLabel, results: found });
          } else if (out.type === "text") {
            firstTextAt ??= performance.now();
            text += out.text;
            await send({ type: "text_delta", text: out.text });
          } else if (out.type === "usage") {
            total.inputTokens += out.usage.inputTokens;
            total.outputTokens += out.usage.outputTokens;
            total.cacheReadTokens = (total.cacheReadTokens ?? 0) + (out.usage.cacheReadTokens ?? 0);
            store.insertUsage({
              conversationId: conversation.id,
              nodeId: assistantNode.id,
              provider: rm.providerId,
              modelRef: rm.ref,
              kind: "research",
              billing: providers.billingOf(rm.providerId),
              inputTokens: out.usage.inputTokens,
              outputTokens: out.usage.outputTokens,
              reasoningTokens: out.usage.reasoningTokens,
              cacheReadTokens: out.usage.cacheReadTokens,
              cacheWriteTokens: out.usage.cacheWriteTokens,
              contextWindow: rm.model.contextWindow,
              contextUsedAtSend: out.usage.inputTokens,
              ttftMs: out.usage.ttftMs,
              durationMs: out.usage.durationMs,
              outputTokensPerSec: out.usage.outputTokensPerSec,
              estimated: out.usage.estimated ?? false,
            });
          } else if (out.type === "done") {
            if (!out.ok) {
              stopReason = out.error === "stopped" ? "aborted" : "error";
              error = out.error === "stopped" ? undefined : out.error;
            }
            if (out.notes && state) {
              try {
                const dir = join(DATA_DIR, "research");
                mkdirSync(dir, { recursive: true });
                const file = join(dir, `${assistantNode.id}.md`);
                writeFileSync(file, out.notes, "utf8");
                const withNotes: ResearchState = { ...(state as ResearchState), notesPath: file };
                state = withNotes;
                await send({ type: "research", state: withNotes });
              } catch {
                /* notes are a convenience */
              }
            }
          }
        }
        if (abort.signal.aborted) stopReason = "aborted";
      }

      total.durationMs = Math.round(performance.now() - started);
      if (firstTextAt !== undefined) total.ttftMs = Math.round(firstTextAt - started);
      const content: ContentPart[] = [];
      if (state) content.push({ type: "research", state });
      if (found.length) content.push({ type: "sources", query: question, provider: sourcesLabel, results: found });
      if (text) content.push({ type: "text", text });
      if (error) await send({ type: "done", stopReason, error });
      const finished = store.finishNode(assistantNode.id, { content, usage: total.outputTokens ? total : undefined, stopReason, error });
      await send({ type: "final", node: finished, conversation: store.getConversation(conversation.id) ?? conversation });
      return;
    }

    // "native": the model searches with its provider's own tool while answering (if it can);
    // otherwise myllama searches first, so every provider (tool-calling or not) can use the results.
    const native = args.webSearch === "native" && !!rm.model.capabilities.nativeWebSearch;
    const nativeLabel = NATIVE_SEARCH_LABEL[providerType ?? ""] ?? "web search";
    let sources: Extract<ContentPart, { type: "sources" }> | null = null;
    // ---- library (DESIGN.md §5.4): models that call tools search it themselves; others get the best
    // passages with the message, numbered as sources so [n] links to file and page
    const pathAttachments = path.flatMap((n) => attachmentsOf(n));
    const toolDefs = toolsForTurn(ctx, rm, [...(args.tools ?? []), ...(args.library ? ["library_search"] : [])], pathAttachments.length > 0, native, conversation.projectId ?? null);
    const blocks: string[] = [];
    let libSources: WebSource[] = [];
    if (args.library && !toolDefs.some((t) => t.name === "library_search")) {
      const query = nodeText(userNode).slice(0, 2000);
      await send({ type: "search", status: "searching", query, provider: "Library" });
      try {
        const hits = await ctx.library.search(query, { signal: abort.signal });
        libSources = hits.map(hitSource);
        sources = { type: "sources", query, provider: "Library", results: [...libSources] };
        await send({ type: "search", status: "done", query, provider: "Library", results: sources.results });
        if (hits.length) blocks.push(libraryBlock(hits));
      } catch (err) {
        await send({ type: "search", status: "error", query, provider: "Library", error: (err as Error).message });
      }
      if (blocks.length) {
        assembled = assembleContext({ ...fileOpts, prompts, path, summary, modelRef: rm.ref, turnDocs, sourcesBlock: blocks.join("\n\n") });
        messages = assembled.messages;
      }
    }
    if (args.webSearch && !native) {
      const query = queryFrom(nodeText(userNode));
      await send({ type: "search", status: "searching", query });
      try {
        const r = await webSearch(query, search(), { limit: 6, signal: AbortSignal.any([abort.signal, AbortSignal.timeout(20_000)]) });
        sources = { type: "sources", query, provider: libSources.length ? `Library + ${r.provider}` : r.provider, results: [...libSources, ...r.results] };
        await send({ type: "search", status: "done", query, provider: sources.provider, results: sources.results });
        if (r.results.length) {
          blocks.push(sourcesBlock(query, r.results, undefined, libSources.length));
          assembled = assembleContext({ ...fileOpts, prompts, path, summary, modelRef: rm.ref, turnDocs, sourcesBlock: blocks.join("\n\n") });
          messages = assembled.messages;
        }
      } catch (err) {
        const error = abort.signal.aborted ? "stopped" : (err as Error).message;
        sources = { type: "sources", query, results: [], error };
        await send({ type: "search", status: "error", query, error });
      }
    }

    const sent = await recordEstimate();
    // the model has now seen these versions of the open documents
    for (const d of turnDocs) if (d.kind === "open" && d.id && d.versionId) ctx.documents.setModelSeen(d.id, d.versionId);
    const writer = new CanvasWriter({
      documents: ctx.documents,
      conversationId: conversation.id,
      nodeId: assistantNode.id,
      modelRef: rm.ref,
      pathIds: new Set([...path.map((n) => n.id), assistantNode.id]),
      send,
      onCreate: (id) => {
        const cur = store.getConversation(conversation.id);
        if (cur && !cur.openDocuments?.includes(id)) store.updateConversation(conversation.id, { openDocuments: [...(cur.openDocuments ?? []), id] }, { touch: false });
      },
      onChange: (id, versionId, content) => documentChanged(ctx, id, versionId, content),
    });
    const relay = async (t: string) => {
      if (t) await send({ type: "text_delta", text: t });
    };
    let text = "";
    let thinking = "";
    let usage: Usage | undefined;
    let stopReason: StopReason = "error";
    let error: string | undefined;
    let providerState: Record<string, unknown> | undefined;

    // ---- tool loop (DESIGN.md §5.5): the model calls tools, we run them and send the results back
    const policies = providers.config.toolPolicies;
    let loopMessages = messages;
    const toolSources: WebSource[] = sources?.results ?? [];
    const billing = providers.billingOf(rm.providerId);
    const record = (u: Usage, kind: "chat" | "tool_loop", withSegments: boolean) =>
      store.insertUsage({
        conversationId: conversation.id,
        nodeId: assistantNode.id,
        provider: rm.providerId,
        modelRef: rm.ref,
        kind,
        billing,
        inputTokens: u.inputTokens,
        outputTokens: u.outputTokens,
        reasoningTokens: u.reasoningTokens,
        cacheReadTokens: u.cacheReadTokens,
        cacheWriteTokens: u.cacheWriteTokens,
        contextWindow: rm.model.contextWindow,
        contextUsedAtSend: u.inputTokens,
        ttftMs: u.ttftMs,
        durationMs: u.durationMs,
        outputTokensPerSec: u.outputTokensPerSec,
        estimated: u.estimated ?? false,
        segments: withSegments ? sent.segments : undefined,
      });

    /** Run one tool call: policy, approval, the tool, and its row in the answer. */
    const runCall = async (call: ToolCall): Promise<{ content: string; isError?: boolean }> => {
      const rec: ToolCallRecord = { id: call.id, name: call.name, arguments: call.arguments, status: "running" };
      writer.parts.push({ type: "tool_call", call: rec });
      const tool = findTool(call.name) ?? ctx.mcp.tool(call.name);
      const policy = policies[call.name] ?? (call.name.startsWith("mcp__") ? (ctx.mcp.defaultPolicy(call.name) ?? "ask") : "auto");
      let out: { content: string; summary: string; isError?: boolean };
      if (!tool || !toolDefs.some((d) => d.name === call.name)) {
        out = { content: `There is no tool named ${call.name}.`, summary: `Unknown tool ${call.name}`, isError: true };
      } else if (policy === "deny") {
        out = { content: "This tool is turned off.", summary: `${tool.info.title}: turned off`, isError: true };
        rec.status = "denied";
      } else {
        let allowed = true;
        if (policy === "ask") {
          const a = requestApproval(abort.signal);
          await send({ type: "tool", call: { ...rec }, approval: { id: a.id } });
          allowed = await a.decision;
        }
        if (!allowed) {
          rec.status = "denied";
          out = { content: "The user declined this tool call. Answer without it, or ask the user.", summary: `${tool.info.title}: declined` };
        } else {
          await send({ type: "tool", call: { ...rec } });
          const t0 = performance.now();
          try {
            out = await tool.run(call.arguments, {
              signal: abort.signal,
              search: async (q, signal) => {
                const r = await webSearch(q, search(), { limit: 6, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) });
                return { provider: r.provider, results: r.results };
              },
              fetchPage: (url, signal) => fetchPageText(url, { signal, maxChars: 20_000 }),
              attachments: pathAttachments,
              readAttachment: (sha) => ctx.uploads.text(sha),
              library: (q, signal) => ctx.library.search(q, { signal }),
              skills: ctx.skills,
              projectId: conversation.projectId,
              onSkill: (name) => store.skillUsed(name),
              sources: toolSources,
            });
          } catch (err) {
            out = { content: `Error: ${(err as Error).message}`, summary: `${tool.info.title} failed: ${(err as Error).message}`, isError: true };
          }
          rec.ms = Math.round(performance.now() - t0);
        }
      }
      if (rec.status === "running") rec.status = out.isError ? "error" : "done";
      rec.summary = out.summary;
      rec.result = out.content.length > 4000 ? `${out.content.slice(0, 4000)}…` : out.content;
      if (out.isError && rec.status === "error") rec.error = out.content.slice(0, 300);
      await send({ type: "tool", call: { ...rec } });
      return { content: out.content, isError: out.isError };
    };

    // agent providers (Claude Code, Codex) run their own loop: our tools go to them as host tools,
    // and in agent mode their own tool calls show as rows and risky ones are approved here
    const agentProvider = AGENT_PROVIDERS.has(providerType ?? "");
    const hostTools = agentProvider && toolDefs.length ? { defs: toolDefs, run: runCall } : undefined;
    const agentRows = new Map<string, ToolCallRecord>();
    const agentRow = (call: ToolCallRecord): ToolCallRecord => {
      let rec = agentRows.get(call.id);
      if (!rec) {
        rec = { ...call };
        agentRows.set(call.id, rec);
        writer.parts.push({ type: "tool_call", call: rec });
      } else {
        const denied = rec.status === "denied";
        Object.assign(rec, call);
        if (denied) rec.status = "denied";
      }
      return rec;
    };
    const agentSettings = agentProvider ? conversation.agent : null;
    const agentReq = agentSettings
      ? {
          cwd: agentSettings.cwd,
          approvals: agentSettings.approvals,
          approve: async (call: ToolCall, prompt: { title?: string; description?: string }) => {
            const rec = agentRow({ id: call.id, name: call.name, arguments: call.arguments, status: "running", summary: agentRows.get(call.id)?.summary ?? prompt.title ?? call.name });
            const a = requestApproval(abort.signal);
            await send({ type: "tool", call: { ...rec, summary: prompt.title ?? rec.summary }, approval: { id: a.id } });
            const ok = await a.decision;
            if (!ok) rec.status = "denied";
            await send({ type: "tool", call: { ...rec } });
            return ok;
          },
        }
      : undefined;

    let finalRound = false;
    // models without tools ask for a skill by replying LOAD_SKILL: name (DESIGN.md §6.4)
    const skillByText = !skillsByTool && ctx.skills.enabled(conversation.projectId).length > 0;
    const loadedSkills = new Set<string>();
    try {
      for (let round = 0; ; round++) {
        const calls: ToolCall[] = [];
        let raw: unknown;
        let roundText = "";
        let held = skillByText && !finalRound; // the round's start, until it can't be LOAD_SKILL
        let roundUsage: Usage | undefined;
        let roundStop: StopReason = "error";
        let roundError: string | undefined;
        for await (const ev of rm.provider.chat(
          {
            model: rm.modelId,
            messages: loopMessages,
            effort,
            nativeWebSearch: native || undefined,
            tools: toolDefs.length && !hostTools ? toolDefs : undefined,
            hostTools,
            agent: agentReq,
            toolChoice: finalRound ? "none" : undefined,
            keepAlive: override?.keepAlive,
            options: { numCtx: override?.numCtx, temperature: override?.temperature, maxOutputTokens },
            resume: round === 0 ? resume : undefined,
          },
          abort.signal,
        )) {
          if (ev.type === "provider_state") {
            providerState = ev.state; // server-side only
            continue;
          }
          if (ev.type === "tool_call") {
            calls.push(ev.call);
            continue;
          }
          if (ev.type === "turn_raw") {
            raw = ev.raw;
            continue;
          }
          if (ev.type === "agent_tool") {
            await send({ type: "tool", call: { ...agentRow(ev.call) } });
            continue;
          }
          if (ev.type === "search") {
            // native search progress: merge into one sources part and relay in the same shape as ours
            sources ??= { type: "sources", query: "", provider: nativeLabel, results: toolSources };
            if (ev.query) sources.query = sources.query ? `${sources.query}; ${ev.query}` : ev.query;
            for (const r of ev.results ?? []) if (!sources.results.some((x) => x.url === r.url)) sources.results.push(r);
            await send({
              type: "search",
              status: ev.status,
              query: ev.query ?? sources.query,
              provider: nativeLabel,
              ...(ev.status === "done" ? { results: sources.results } : {}),
            });
            continue;
          }
          if (ev.type === "text_delta") {
            roundText += ev.text;
            if (held) {
              if (mayBeSkillRequest(roundText)) continue;
              held = false;
              await relay(await writer.feed(roundText));
              continue;
            }
            // chat text passes through; <document>/<edit> blocks go to the canvas
            await relay(await writer.feed(ev.text));
            continue;
          }
          if (ev.type === "thinking_delta") {
            thinking += ev.text;
            await send(ev);
            continue;
          }
          if (ev.type === "usage") {
            roundUsage = ev.usage;
            continue;
          }
          if (ev.type === "done") {
            roundStop = ev.stopReason;
            roundError = ev.error;
          }
        }
        if (roundUsage) {
          record(roundUsage, round === 0 ? "chat" : "tool_loop", round === 0);
          if (round === 0 && !roundUsage.estimated && roundUsage.inputTokens > 0)
            store.recordCalibration(rm.ref, { heuristic: sent.heuristic, reported: roundUsage.inputTokens, prev: sent.prev });
          usage = usage
            ? {
                ...roundUsage,
                inputTokens: usage.inputTokens + roundUsage.inputTokens,
                outputTokens: usage.outputTokens + roundUsage.outputTokens,
                reasoningTokens: (usage.reasoningTokens ?? 0) + (roundUsage.reasoningTokens ?? 0) || undefined,
                cacheReadTokens: (usage.cacheReadTokens ?? 0) + (roundUsage.cacheReadTokens ?? 0) || undefined,
                cacheWriteTokens: (usage.cacheWriteTokens ?? 0) + (roundUsage.cacheWriteTokens ?? 0) || undefined,
                ttftMs: usage.ttftMs,
                durationMs: (usage.durationMs ?? 0) + (roundUsage.durationMs ?? 0),
              }
            : roundUsage;
          await send({ type: "usage", usage });
        }
        stopReason = roundStop;
        error = roundError;
        // a LOAD_SKILL / READ_SKILL_FILE reply: send what was asked for and let the model carry on
        if (held) {
          const want = skillRequest(roundText);
          const key = want ? `${want.kind}:${want.name}:${want.kind === "read" ? want.path : ""}`.toLowerCase() : "";
          if (want && !abort.signal.aborted && !roundError && !loadedSkills.has(key)) {
            loadedSkills.add(key);
            const pid = conversation.projectId;
            const r =
              want.kind === "load"
                ? ctx.skills.loadText(want.name, pid, false)
                : { ...ctx.skills.readFile(want.name, want.path, pid), skill: null };
            const rec: ToolCallRecord =
              want.kind === "load"
                ? { id: `skill-${round}`, name: "load_skill", arguments: { name: want.name }, status: r.ok ? "done" : "error", summary: r.ok ? `Loaded the skill “${want.name}”` : `No skill “${want.name}”`, result: r.text.slice(0, 4000) }
                : { id: `skill-${round}`, name: "read_skill_file", arguments: { skill: want.name, path: want.path }, status: r.ok ? "done" : "error", summary: r.ok ? `Read ${want.path} from the skill “${want.name}”` : `Couldn't read ${want.path} from “${want.name}”`, result: r.text.slice(0, 4000) };
            writer.parts.push({ type: "tool_call", call: rec });
            await send({ type: "tool", call: { ...rec } });
            if (want.kind === "load" && r.ok) store.skillUsed(want.name);
            const reply =
              want.kind === "load"
                ? r.ok
                  ? `${r.text}\n\n---\nThat is the skill you asked for. Now answer my previous message, following it.`
                  : `${r.text} Answer my previous message without it.`
                : r.ok
                  ? `<skill_file skill="${want.name}" path="${want.path}">\n${r.text}\n</skill_file>\n\nThat is the file you asked for. Carry on with my previous message.`
                  : `${r.text} Carry on with my previous message without it.`;
            loopMessages = [...loopMessages, { role: "assistant", content: roundText.trim() }, { role: "user", content: reply }];
            if (round + 1 >= MAX_TOOL_ROUNDS) finalRound = true;
            continue;
          }
          held = false;
          await relay(await writer.feed(roundText));
        }
        const more = roundStop === "tool_use" && calls.length > 0 && !abort.signal.aborted && !finalRound;
        if (!more) {
          if (roundStop === "tool_use") stopReason = "end"; // calls in the final round are ignored
          await relay(await writer.finish());
          await send({ type: "done", stopReason, ...(error ? { error } : {}) });
          break;
        }

        // run the calls (in order), each one approved by its policy
        const results: ChatMessage[] = [];
        for (const call of calls) {
          const out = await runCall(call);
          results.push({ role: "tool", toolCallId: call.id, toolName: call.name, content: out.content });
        }
        // web_search results become this answer's sources (for citation chips)
        if (toolSources.length) {
          sources ??= { type: "sources", query: "", provider: "", results: toolSources };
          const used = new Set(writer.parts.flatMap((p) => (p.type === "tool_call" ? [p.call.name] : [])));
          const lib = used.has("library_search");
          const web = used.has("web_search") || used.has("web_fetch");
          sources.provider = lib && web ? "Library + web search" : lib ? "Library" : (sources.provider || "web search (tool)");
          const queries = calls.filter((c) => c.name === "web_search" || c.name === "library_search").map((c) => String(c.arguments.query ?? ""));
          if (queries.length) sources.query = [sources.query, ...queries].filter(Boolean).join("; ");
          await send({ type: "search", status: "done", query: sources.query, provider: sources.provider, results: toolSources });
        }
        loopMessages = [...loopMessages, { role: "assistant", content: roundText, toolCalls: calls, raw }, ...results];
        // out of rounds: one more turn that has to answer from what it found
        if (round + 1 >= MAX_TOOL_ROUNDS) {
          finalRound = true;
          loopMessages = [
            ...loopMessages,
            { role: "user", content: "You have used all the tool calls available for this answer. Answer now from the results above, without calling tools; say what you couldn't find." },
          ];
        }
      }
    } catch (err) {
      stopReason = abort.signal.aborted ? "aborted" : "error";
      error = abort.signal.aborted ? undefined : (err as Error).message;
    }
    if (abort.signal.aborted && stopReason !== "end") stopReason = "aborted";
    await relay(await writer.finish()).catch(() => undefined); // stopped mid-document: keep what was written
    // a call still marked running was interrupted
    for (const p of writer.parts) if (p.type === "tool_call" && p.call.status === "running") p.call.status = "error";
    text = writer.text();

    const content: ContentPart[] = [];
    if (sources) content.push(sources);
    if (thinking) content.push({ type: "thinking", text: thinking });
    content.push(...writer.parts);
    const finished = store.finishNode(assistantNode.id, { content, usage, stopReason, error, providerState });

    await send({ type: "final", node: finished, conversation: store.getConversation(conversation.id) ?? conversation });
  });
}

const BranchBody = z.object({ conversationId: z.string() });

export const handleBranch = withErrors(async (c, { store }) => {
  const body = await parse(c, BranchBody);
  const conversation = liveConversation(store, body.conversationId);
  const node = visibleNode(store, conversation, c.req.param("id")!);
  const branch = store.branchConversation(node.id, conversation.title, conversation);
  return c.json(branch, 201);
});

const PatchConversation = z
  .object({
    title: z.string().min(1).max(200).optional(),
    activeLeafId: z.string().optional(),
    projectId: z.string().nullable().optional(),
    systemPrompt: z.string().max(200_000).nullable().optional(),
    openDocuments: z.array(z.string()).max(50).optional(),
    agent: z.object({ cwd: z.string().min(1).max(1000), approvals: z.enum(["ask", "edits"]) }).nullable().optional(),
  })
  .refine((b) => Object.values(b).some((v) => v !== undefined), "nothing to update");

export const handlePatchConversation = withErrors(async (c, { store, projects }) => {
  const body = await parse(c, PatchConversation);
  const conversation = liveConversation(store, c.req.param("id")!);
  const agent = body.agent ? { ...body.agent, cwd: agentFolder(body.agent.cwd) } : body.agent;
  if (body.activeLeafId) visibleNode(store, conversation, body.activeLeafId);
  if (body.projectId && !projects.exists(body.projectId)) throw new HttpError(404, "project not found");
  const updated = store.updateConversation(
    conversation.id,
    { title: body.title, activeLeafId: body.activeLeafId, projectId: body.projectId, systemPrompt: body.systemPrompt, openDocuments: body.openDocuments, agent },
    // switching versions isn't new activity; renaming, moving or a new system prompt is
    { touch: body.title !== undefined || body.projectId !== undefined || body.systemPrompt !== undefined || body.agent !== undefined },
  );
  return c.json(updated);
});

/** A document got a new version: tell other windows, and update its project file if it was saved to one. */
export function documentChanged(ctx: Pick<Ctx, "documents" | "projectDocs">, id: string, versionId: string, content: string): void {
  broadcast({ type: "document_changed", id, versionId });
  const doc = ctx.documents.get(id);
  const m = doc?.path ? /^projects\/([a-z0-9][a-z0-9-]*)\/docs\/(.+)$/.exec(doc.path) : null;
  if (m) {
    try {
      ctx.projectDocs.writeBody(m[1]!, m[2]!, content);
    } catch {
      /* the project file was removed: the document stays in the chat */
    }
  }
}

// Chat endpoints. Send, edit and retry stream the assistant reply over SSE (reply.ts):
//   POST /api/messages            new user message (optionally under a given parent)
//   POST /api/nodes/:id/edit      new sibling of a user message, then a reply   (DESIGN.md §2.2)
//   POST /api/nodes/:id/retry     new sibling of an assistant message           (DESIGN.md §2.4)
//   POST /api/nodes/:id/branch    a new chat sharing the history up to a node
//   PATCH /api/conversations/:id  title, active leaf, project, prompt, documents, agent, privacy (names, masking), library
//   POST /api/tool-approvals/:id  your answer to an "ask" tool call
//   POST /api/nodes/:id/steer     a message for an answer that is still being written (steering.ts)
import type { Context } from "hono";
import { z } from "zod";
import {
  cleanTags,
  EFFORTS,
  NATIVE_SEARCH_LABEL,
  type ChatMessage,
  type ContentPart,
  type Conversation,
  type Effort,
  type MessageNode,
  type WebSearchMode,
} from "@myllama/core";
import { agentFolder } from "../routes/agentRoutes.ts";
import { assembleContext, modelSwitchNote } from "../context/assemble.ts";
import { answerApproval } from "@myllama/tools/tools";
import { HttpError, liveConversation, parse, visibleNode, withErrors } from "./http.ts";
import { chatLibrary, effortFor, nodeEffort, resolveModel, type ChatCtx } from "./models.ts";
import { streamReply } from "./reply.ts";
import { steerAnswer } from "./steering.ts";

const EffortField = z.enum(EFFORTS).optional();
const WebSearchField = z.union([z.boolean(), z.literal("native")]).optional();
const ToolsField = z.array(z.string().max(80)).max(300).optional();
const AttachmentsField = z
  .array(z.object({ sha: z.string().regex(/^[a-f0-9]{64}$/), name: z.string().min(1).max(300) }))
  .max(20)
  .optional();
/** a research run's graph basis (M17): the project's default, none, or a selection */
const GraphChoiceField = z
  .union([
    z.enum(["default", "none"]),
    z.object({
      graph: z.string().max(80).nullable().optional(),
      snapshot: z.string().max(80).nullable().optional(),
      types: z.array(z.string().max(60)).max(50).optional(),
      predicates: z.array(z.string().max(60)).max(50).optional(),
      files: z.array(z.string().max(300)).max(50).optional(),
      hops: z.number().int().min(0).max(2).optional(),
      limit: z.number().int().min(1).max(200).optional(),
    }),
  ])
  .optional();
const AgentField = z
  .object({ cwd: z.string().min(1).max(1000), approvals: z.enum(["ask", "edits"]) })
  .nullable()
  .optional();

/** What every request that makes a reply can say about it. */
const ReplyOptions = {
  effort: EffortField,
  webSearch: WebSearchField,
  research: z.boolean().optional(),
  researchGraph: GraphChoiceField,
  researchBudget: z
    .object({
      maxMinutes: z.number().int().min(1).max(60).optional(),
      maxCostUsd: z.number().min(0).max(100).optional(),
      maxSubquestions: z.number().int().min(1).max(8).optional(),
    })
    .optional(),
  researchClarify: z.boolean().optional(),
  library: z.boolean().optional(),
  /** a new chat's library folders (M31) */
  libraryFolders: z.array(z.string().min(1).max(1000)).max(50).optional(),
  tools: ToolsField,
};

const SendBody = z.object({
  ...ReplyOptions,
  conversationId: z.string().optional(),
  parentId: z.string().nullable().optional(),
  text: z.string().min(1).max(1_000_000),
  modelRef: z.string().min(3),
  attachments: AttachmentsField,
  // a new chat's settings
  projectId: z.string().nullable().optional(),
  systemPrompt: z.string().max(200_000).nullable().optional(),
  agent: AgentField,
  pseudonymize: z.boolean().nullable().optional(),
  mask: z.boolean().nullable().optional(),
  // said in conversation mode: the answer will be heard, not read (M24)
  spoken: z.boolean().optional(),
});
const EditBody = z.object({
  ...ReplyOptions,
  conversationId: z.string(),
  text: z.string().min(1).max(1_000_000),
  modelRef: z.string().min(3),
  attachments: AttachmentsField,
});
const RetryBody = z.object({ ...ReplyOptions, conversationId: z.string(), modelRef: z.string().min(3).optional() });
const BranchBody = z.object({ conversationId: z.string() });
// `value`: the key, when the approval asks for one (M46); it goes to the Keychain, nowhere else
const ApprovalBody = z.object({ approve: z.boolean(), remember: z.boolean().optional(), value: z.string().max(8000).optional() });
const SteerBody = z.object({ text: z.string().trim().min(1).max(100_000) });
const PatchConversation = z
  .object({
    title: z.string().min(1).max(200).optional(),
    activeLeafId: z.string().optional(),
    projectId: z.string().nullable().optional(),
    systemPrompt: z.string().max(200_000).nullable().optional(),
    openDocuments: z.array(z.string()).max(50).optional(),
    agent: AgentField,
    pseudonymize: z.boolean().nullable().optional(),
    mask: z.boolean().nullable().optional(),
    library: z.boolean().nullable().optional(),
    libraryFolders: z.array(z.string().min(1).max(1000)).max(50).nullable().optional(),
    retrieval: z.enum(["eager", "lazy", "hybrid"]).nullable().optional(),
    tags: z.array(z.string().max(60)).max(20).optional(),
    color: z.enum(["yellow", "green", "blue", "pink", "purple"]).nullable().optional(),
  })
  .refine((b) => Object.values(b).some((v) => v !== undefined), "nothing to update");

export function titleFrom(text: string): string {
  const line =
    text
      .trim()
      .split("\n")
      .find((l) => l.trim()) ?? "New chat";
  const clean = line.replace(/^[#>*\-\s]+/, "").trim();
  return clean.length > 60 ? `${clean.slice(0, 57).trimEnd()}…` : clean || "New chat";
}

/** Flatten the active path into provider messages (no project or compaction). Kept for tests and simple callers. */
export function toChatMessages(path: MessageNode[], system: string | null, currentModelRef?: string): ChatMessage[] {
  return assembleContext({ prompts: { global: system, project: null, chatSystem: null }, path, summary: null, modelRef: currentModelRef ?? "" }).messages;
}

export { modelSwitchNote };

/** Insert a user node under `parentId` (creating the chat if needed) and stream a reply to it. */
async function userTurn(
  c: Context,
  ctx: ChatCtx,
  args: Omit<z.infer<typeof SendBody>, "conversationId" | "parentId"> & { conversation: Conversation | null; parentId: string | null },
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
  let conversation = args.conversation;
  if (!conversation) {
    if (args.projectId && !ctx.projects.exists(args.projectId)) throw new HttpError(404, "project not found");
    conversation = store.createConversation(titleFrom(args.text), {
      projectId: args.projectId ?? null,
      systemPrompt: args.systemPrompt?.trim() || null,
      agent: args.agent ? { ...args.agent, cwd: agentFolder(args.agent.cwd) } : null,
      pseudonymize: args.pseudonymize ?? null,
      mask: args.mask ?? null,
      // a new chat's library choice is its setting
      library: args.library ?? null,
      libraryFolders: args.libraryFolders?.length ? args.libraryFolders : null,
    });
  }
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
    researchGraph: args.researchGraph,
    researchBudget: args.researchBudget,
    researchClarify: args.researchClarify,
    emitUser: true,
    tools: args.tools,
    library: chatLibrary(ctx, conversation, args.library),
    spoken: args.spoken,
  });
}

export const handleSend = withErrors<ChatCtx>(async (c, ctx) => {
  const { conversationId, parentId: requestedParent, ...body } = await parse(c, SendBody);
  const conversation = conversationId ? liveConversation(ctx.store, conversationId) : null;
  let parentId: string | null = null;
  if (conversation) {
    parentId = requestedParent !== undefined ? requestedParent : conversation.activeLeafId;
    if (parentId) visibleNode(ctx.store, conversation, parentId);
  }
  return userTurn(c, ctx, { ...body, conversation, parentId });
});

export const handleEdit = withErrors<ChatCtx>(async (c, ctx) => {
  const body = await parse(c, EditBody);
  const conversation = liveConversation(ctx.store, body.conversationId);
  const node = visibleNode(ctx.store, conversation, c.req.param("id")!);
  if (node.role !== "user") throw new HttpError(400, "only user messages can be edited");
  return userTurn(c, ctx, { ...body, conversation, parentId: node.parentId });
});

export const handleRetry = withErrors<ChatCtx>(async (c, ctx) => {
  const body = await parse(c, RetryBody);
  const conversation = liveConversation(ctx.store, body.conversationId);
  const node = visibleNode(ctx.store, conversation, c.req.param("id")!);
  if (node.role !== "assistant" || !node.parentId) throw new HttpError(400, "only assistant replies can be retried");
  const userNode = visibleNode(ctx.store, conversation, node.parentId);
  const modelRef = body.modelRef ?? node.modelRef;
  if (!modelRef) throw new HttpError(400, "no model given");
  const rm = await resolveModel(ctx.providers, modelRef);
  // without new choices, a retry does what the retried answer did
  const prior = node.content.find((p): p is Extract<ContentPart, { type: "sources" }> => p.type === "sources");
  const priorSearch: WebSearchMode = prior ? (Object.values(NATIVE_SEARCH_LABEL).includes(prior.provider ?? "") ? "native" : true) : false;
  const usedTools = [...new Set(node.content.flatMap((p) => (p.type === "tool_call" ? [p.call.name] : [])))];
  const effort: Effort | undefined = body.effort ?? (modelRef === node.modelRef ? nodeEffort(node) : undefined);
  return streamReply(c, ctx, {
    conversation,
    userNode,
    rm,
    effort: effortFor(ctx.providers, rm.model, effort),
    webSearch: body.webSearch ?? priorSearch,
    research: body.research ?? node.content.some((p) => p.type === "research"),
    researchGraph: body.researchGraph,
    researchBudget: body.researchBudget,
    researchClarify: body.researchClarify,
    emitUser: false,
    tools: body.tools ?? usedTools,
    library: chatLibrary(ctx, conversation, body.library),
  });
});

export const handleBranch = withErrors<ChatCtx>(async (c, { store }) => {
  const body = await parse(c, BranchBody);
  const conversation = liveConversation(store, body.conversationId);
  const node = visibleNode(store, conversation, c.req.param("id")!);
  return c.json(store.branchConversation(node.id, conversation.title, conversation), 201);
});

export const handlePatchConversation = withErrors<ChatCtx>(async (c, { store, projects }) => {
  const body = await parse(c, PatchConversation);
  const conversation = liveConversation(store, c.req.param("id")!);
  const agent = body.agent ? { ...body.agent, cwd: agentFolder(body.agent.cwd) } : body.agent;
  if (body.activeLeafId) visibleNode(store, conversation, body.activeLeafId);
  if (body.projectId && !projects.exists(body.projectId)) throw new HttpError(404, "project not found");
  const { activeLeafId: _leaf, openDocuments: _docs, ...changes } = body;
  const updated = store.updateConversation(
    conversation.id,
    { ...body, agent, ...(body.tags ? { tags: cleanTags(body.tags) } : {}) },
    // switching versions or documents isn't new activity; renaming, moving or other settings are
    { touch: Object.values(changes).some((v) => v !== undefined) },
  );
  return c.json(updated);
});

export const handleApproval = withErrors<ChatCtx>(async (c) => {
  const body = await parse(c, ApprovalBody);
  return answerApproval(c.req.param("id")!, body.approve, body.remember === true, body.value)
    ? c.json({ ok: true })
    : c.json({ error: "that approval is no longer waiting" }, 404);
});

/** A message for a running answer: it joins that answer (or its research job) instead of waiting. */
export const handleSteer = withErrors<ChatCtx>(async (c, ctx) => {
  const { text } = await parse(c, SteerBody);
  const id = c.req.param("id")!;
  if (steerAnswer(id, text)) return c.json({ ok: true, to: "answer" });
  if (ctx.research()?.steer(id, text)) return c.json({ ok: true, to: "research" });
  return c.json({ error: "that answer isn't running any more" }, 409);
});

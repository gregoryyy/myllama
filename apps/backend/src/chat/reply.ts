// One assistant reply, streamed over SSE (DESIGN.md §2): the context (compacting first if it would
// overflow), deep research as a background job, searching first, then the model's rounds with tool
// calls and skill requests, and finally the answer saved with its parts and usage.
import { startAnswer } from "./running.ts";
import type { Context } from "hono";
import {
  NATIVE_SEARCH_LABEL,
  activePath,
  nodeText,
  type ChatRequest,
  type ContentPart,
  type Conversation,
  type Effort,
  type GraphChoice,
  type ResearchLimits,
  type MessageNode,
  type ReplyParams,
  type ServerChatEvent,
  type ToolDef,
  type ToolCallRecord,
  type AttachmentRef,
  type StopReason,
  type WebSearchMode,
} from "@myllama/core";
import { CanvasWriter } from "@myllama/documents/canvasWriter";
import { runCompaction } from "../routes/compactRoutes.ts";
import {
  assembleContext,
  attachmentsOf,
  compactablePrefix,
  heuristicTotal,
  keepsThinking,
  previousSample,
  skillCommand,
  skillMentions,
  type Assembled,
  type AssembleArgs,
} from "../context.ts";
import { documentChanged } from "../routes/documentRoutes.ts";
import { pseudonymizedChat, type NameMap } from "@myllama/privacy/pseudonyms";
import { activeSearchProvider } from "../search.ts";
import { usageEvent } from "@myllama/stats/usage";
import { AGENT_PROVIDERS, chatFolders, libraryScope, resolveModel, workspaceFor, type ChatCtx, type LibraryScope, type ResolvedModel } from "./models.ts";
import { WORKSPACE_TOOLS } from "@myllama/agents/workspace";
import { presearch, type SourcesPart } from "./presearch.ts";
import { openInbox, type SteerInbox } from "./steering.ts";
import { runToolCall, toolsForTurn, type ToolTurn } from "./toolRunner.ts";
import { docSource, RETRIEVAL_TOOLS, type RetrievalScope } from "@myllama/tools/retrieval";
import { pool, runSubchat } from "./subchat.ts";
import { builtIns } from "@myllama/tools/tools";
import { RoundLoop, type RoundsInput, type RoundsResult } from "./roundLoop.ts";
import { lines, parseInvocation, render, renderDeep, type StepOutput, type Workflow } from "@myllama/agents/workflows";

export interface ReplyArgs {
  conversation: Conversation;
  userNode: MessageNode;
  rm: ResolvedModel;
  effort?: Effort;
  webSearch: WebSearchMode;
  research?: boolean;
  /** deep research: the part of a knowledge graph it starts from (M17) */
  researchGraph?: GraphChoice;
  /** deep research: this run's limits over config.yaml's */
  researchBudget?: ResearchLimits;
  /** deep research: clarifying questions first (default: config.yaml's) */
  researchClarify?: boolean;
  /** send the user node first (a new message, not a retry) */
  emitUser: boolean;
  tools?: string[];
  library?: boolean;
  /** conversation mode: the answer is read aloud as it's written (M24) */
  spoken?: boolean;
}

/** What a model is told when you talk with it (M24). */
export const SPOKEN_NOTE =
  "# Conversation mode\n\nThe user is talking with you by voice and hears your answers read aloud while you write them. " +
  "Answer in plain spoken sentences, without tables, code blocks, headings or lists of links, and put the answer first. " +
  "Keep answers short unless the user asks for more (a story or an explanation they ask for can be as long as it needs).";

/** Create an assistant node under `userNode`, make it the active leaf, and stream the reply into it. */
export function streamReply(c: Context, ctx: ChatCtx, args: ReplyArgs): Response {
  const turn = new ReplyTurn(ctx, args);
  // the answer runs on its own: this request and later ones follow it; only Stop ends it (M33)
  return startAnswer(c, { conversationId: turn.conversationId, nodeId: turn.nodeId }, (signal, send) => turn.run(signal, send));
}

class ReplyTurn {
  private readonly conversation: Conversation;
  private readonly assistantNode: MessageNode;
  get conversationId(): string {
    return this.conversation.id;
  }
  get nodeId(): string {
    return this.assistantNode.id;
  }
  private readonly path: MessageNode[];
  private readonly providerType: string | undefined;
  /** names → placeholders for this chat and provider (on, non-local, names listed) */
  private readonly pseudo: NameMap | null;
  /** documents to read by handle this turn, and its reading budget (M21) */
  private retrieval: RetrievalScope | null = null;
  /** the source numbers of the user's own facts (M45) */
  private factsRange: { first: number; last: number } | null = null;
  /** what the chat's searches may return (M31) */
  private libScope: LibraryScope | null = null;

  /**
   * agent mode with myllama's own workspace tools (M22): the chat's folder, for models that run our
   * tool loop, and for agents whose own file tools are turned off because the chat masks (M30)
   */
  private get workspace(): { cwd: string } | null {
    return workspaceFor({
      agent: this.args.conversation.agent,
      providerType: this.providerType ?? "",
      masking: !!this.pseudo,
      callsTools: !!this.args.rm.model.capabilities.tools,
    });
  }
  /** agent mode (Claude Code / Codex with their own tools): its context is calibrated apart */
  private readonly agentMode: boolean;
  private readonly skillsByTool: boolean;
  private readonly contextArgs: Omit<AssembleArgs, "summary" | "files" | "vision" | "inlineLimit" | "skillText" | "sourcesBlock">;
  private send!: (e: ServerChatEvent) => Promise<void>;
  private signal!: AbortSignal;
  private inbox: SteerInbox | null = null;

  constructor(
    private readonly ctx: ChatCtx,
    private readonly args: ReplyArgs,
  ) {
    const { store, providers, context } = ctx;
    const { userNode, rm } = args;
    this.providerType = providers.typeOf(rm.providerId);
    this.pseudo = ctx.privacy(args.conversation, rm.providerId);
    this.agentMode = !!args.conversation.agent && AGENT_PROVIDERS.has(this.providerType ?? "");
    this.assistantNode = store.insertNode({
      conversationId: args.conversation.id,
      parentId: userNode.id,
      role: "assistant",
      content: [],
      modelRef: rm.ref,
      effort: args.effort,
      params: this.params(),
    });
    this.conversation = store.updateConversation(args.conversation.id, { activeLeafId: this.assistantNode.id })!;
    this.path = activePath(store.visibleNodes(this.conversation), userNode.id);
    this.skillsByTool = context.skillsByTool(rm.ref, rm.model.capabilities.tools);
    const parts = context.promptParts(this.conversation, null, rm.ref, {
      skillsByTool: this.skillsByTool,
      query: nodeText(userNode),
      library: !!this.args.library,
    });
    // conversation mode: the answer is heard, so it stays in the chat (no canvas) and reads well aloud (M24)
    const prompts = this.args.spoken ? { ...parts, canvas: null, spoken: SPOKEN_NOTE } : parts;
    const turnDocs = context.turnDocs(this.conversation, this.path, nodeText(userNode));
    this.contextArgs = { prompts, path: this.path, modelRef: rm.ref, turnDocs };
    // `/skill name …`: the skill goes in front of the message (context.ts); count the use once
    const asked = skillCommand(nodeText(userNode));
    const askedSkill = asked && args.emitUser ? ctx.skills.get(asked.name, this.conversation.projectId) : undefined;
    if (askedSkill?.enabled) store.skillUsed(askedSkill.name);
    // …and each `@skill` mentioned (M32)
    if (!asked && args.emitUser)
      for (const n of skillMentions(nodeText(userNode))) {
        const s = ctx.skills.get(n, this.conversation.projectId);
        if (s?.enabled && s.name.toLowerCase() === n.toLowerCase()) store.skillUsed(s.name);
      }
  }

  /** How this answer is made: the model's settings and the choices that apply (tools are added once known). */
  private params(tools?: string[]): ReplyParams {
    const { providers } = this.ctx;
    const { rm, args } = { rm: this.args.rm, args: this.args };
    const o = providers.override(rm.ref);
    const maxOutputTokens = o?.maxOutputTokens ?? (this.providerType === "anthropic" ? providers.config.maxOutputTokens : undefined);
    const native = args.webSearch === "native" && !!rm.model.capabilities.nativeWebSearch;
    return {
      providerType: this.providerType,
      ...(args.effort ? { effort: args.effort } : {}),
      ...(o?.temperature !== undefined ? { temperature: o.temperature } : {}),
      ...(rm.model.contextWindow ? { contextWindow: rm.model.contextWindow } : {}),
      ...(maxOutputTokens ? { maxOutputTokens } : {}),
      webSearch: args.webSearch ? (native ? "native" : true) : false,
      research: !!args.research,
      library: !!args.library,
      ...(this.contextArgs?.prompts.graph?.entities?.length ? { graph: this.contextArgs.prompts.graph.entities } : {}),
      ...(this.factsRange ? { facts: this.factsRange } : {}),
      ...(this.contextArgs?.prompts.withheld?.length ? { withheld: this.contextArgs.prompts.withheld } : {}),
      ...(tools ? { tools } : {}),
      ...(this.agentMode ? { agent: args.conversation.agent } : {}),
      ...(this.pseudo ? { privacy: this.pseudo.parts } : {}),
      ...(this.retrieval ? { retrieval: { mode: this.retrieval.mode, budget: this.retrieval.budget.limit, pulled: this.retrieval.budget.used } } : {}),
    };
  }

  async run(signal: AbortSignal, send: (e: ServerChatEvent) => Promise<void>): Promise<void> {
    // messages sent while this answer runs (steering) wait here; research jobs take theirs themselves
    const box = this.args.research ? null : openInbox(this.assistantNode.id);
    this.inbox = box?.inbox ?? null;
    try {
      await this.runTurn(signal, send);
    } finally {
      box?.close();
    }
  }

  private async runTurn(signal: AbortSignal, send: (e: ServerChatEvent) => Promise<void>): Promise<void> {
    this.signal = signal;
    this.send = send;
    const { store } = this.ctx;
    await send({ type: "conversation", conversation: this.conversation });
    if (this.args.emitUser) await send({ type: "user_node", node: this.args.userNode });
    await send({ type: "assistant_node", node: this.assistantNode });

    const { assemble, summary, inlineLimit } = await this.prepareContext();
    if (this.args.research) return this.research(assemble());

    // "native": the model searches with its provider's own tool while answering (if it can);
    // otherwise myllama searches first, so every provider (tool-calling or not) can use the results
    const { rm } = this.args;
    const native = this.args.webSearch === "native" && !!rm.model.capabilities.nativeWebSearch;
    const attachments = this.path.flatMap((n) => attachmentsOf(n));
    // retrieval by handles (M21): with documents to read from, models that call tools get list/outline/read
    const retrieval = this.retrievalScope(attachments);
    // the library (or its folders), the project's indexed documents and long attachments are searched (M31)
    const scope = libraryScope(this.ctx, this.conversation, { library: !!this.args.library, attachments, inlineLimit });
    this.libScope = scope;
    const searchable = scope.library || scope.scopes.length > 0;
    const toolDefs = toolsForTurn(
      this.ctx,
      rm,
      [
        ...(this.args.tools ?? []),
        ...(searchable ? ["library_search"] : []),
        ...(retrieval ? RETRIEVAL_TOOLS : []),
        // sub-chats for models that run our tool loop (agents have their own sub-agents)
        ...((retrieval || this.workspace) && !AGENT_PROVIDERS.has(this.providerType ?? "") ? ["delegate", "delegate_each"] : []),
        // agent mode for models that call tools (M22): the chat's folder is their workspace
        ...(this.workspace ? WORKSPACE_TOOLS : []),
      ],
      attachments.length > 0,
      native,
      this.conversation.projectId ?? null,
      // the message names a service learned before, or web search is on to learn one (M46)
      { text: nodeText(this.args.userNode), web: !!this.args.webSearch },
    );
    this.retrieval = retrieval;
    store.setNodeParams(this.assistantNode.id, this.params(toolDefs.map((t) => t.name)));
    // `/workflow name key=value…`: the workflow's steps run instead of a model answer (M22)
    const invocation = parseInvocation(nodeText(this.args.userNode));
    if (invocation) return this.finish(await this.runWorkflow(invocation, attachments), toolDefs);
    const pre = await presearch({
      message: nodeText(this.args.userNode),
      // models that call tools search the library themselves
      library: searchable && !toolDefs.some((t) => t.name === "library_search") ? this.ctx.library : null,
      libraryScope: scope,
      web: this.args.webSearch && !native ? this.ctx.search() : null,
      pseudo: this.pseudo,
      send,
      signal,
    });
    // the knowledge graph part's places (M42) become numbered sources after the ones searched first
    const sources = await this.graphSources(pre.sources, send);
    const assembled = assemble(pre.blocks.length ? pre.blocks.join("\n\n") : undefined, pre.sources?.results.length ?? 0);
    const sent = await this.recordEstimate(assembled, summary);
    // the model has now seen these versions of the open documents
    for (const d of this.contextArgs.turnDocs ?? []) if (d.kind === "open" && d.id && d.versionId) this.ctx.documents.setModelSeen(d.id, d.versionId);

    const answer = await this.rounds({ messages: assembled.messages, toolDefs, attachments, native, sources, sent, resume: this.resumeState(summary) });
    await this.finish(answer, toolDefs);
  }

  /** The answer's sources with the knowledge graph part's places added after the searched ones, shown as found. */
  private async graphSources(pre: SourcesPart | null, send: (e: ServerChatEvent) => Promise<void>): Promise<SourcesPart | null> {
    const g = this.contextArgs.prompts.graph;
    if (!g?.sources?.length) return pre;
    const sources: SourcesPart = pre ?? { type: "sources", query: "", provider: "", results: [] };
    // the user's own facts are these numbers (the assistant's report checks citations against them, M45)
    this.factsRange = { first: sources.results.length + 1, last: sources.results.length + g.sources.length };
    sources.results.push(...g.sources);
    sources.provider = sources.provider ? `${sources.provider} + knowledge graph` : "Knowledge graph";
    sources.query = [sources.query, g.entities?.join(", ")].filter(Boolean).join("; ");
    await send({ type: "search", status: "done", query: sources.query, provider: sources.provider, results: sources.results });
    return sources;
  }

  /** Save the answer (with the notes of rules on it) and send it. */
  private async finish(answer: Awaited<ReturnType<ReplyTurn["rounds"]>>, toolDefs: ToolDef[]): Promise<void> {
    const { store } = this.ctx;
    const send = this.send;
    const content: ContentPart[] = [];
    if (answer.sources) content.push(answer.sources);
    if (answer.thinking) content.push({ type: "thinking", text: answer.thinking });
    content.push(...answer.parts);
    // what this answer read by handle (the trace shows each step; the total goes with its details), and which sources are the user's facts
    if (this.retrieval || this.factsRange || this.contextArgs?.prompts.withheld?.length)
      store.setNodeParams(this.assistantNode.id, this.params(toolDefs.map((t) => t.name)));
    // rules on the finished answer: notes shown with it
    const text = answer.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");
    const after = await this.ctx.hooks.afterAnswer({ conversation: this.conversation, nodeId: this.assistantNode.id, text, parts: content });
    for (const firing of after.firings) content.push({ type: "rule", firing });
    // what features add to the answer (the assistant's report, M45)
    content.push(...after.parts);
    const finished = store.finishNode(this.assistantNode.id, {
      content,
      usage: answer.usage,
      stopReason: answer.stopReason,
      error: answer.error,
      providerState: answer.providerState,
    });
    await send({ type: "final", node: finished, conversation: store.getConversation(this.conversation.id) ?? this.conversation });
  }

  /**
   * A workflow run (M22): its steps in order, each a row in the answer; prompt steps run as helpers with
   * their own context (temperature 0, so a re-run does the same), tool steps through the usual policies,
   * rules and guardrails. The last step's output is the answer.
   */
  private async runWorkflow(
    inv: { name: string; inputs: Record<string, string> },
    attachments: AttachmentRef[],
  ): Promise<Awaited<ReturnType<ReplyTurn["rounds"]>>> {
    const { ctx, conversation, assistantNode, pseudo, send, signal } = this;
    const { store, providers } = ctx;
    const writer = new CanvasWriter({
      documents: ctx.documents,
      conversationId: conversation.id,
      nodeId: assistantNode.id,
      modelRef: this.args.rm.ref,
      pathIds: new Set([...this.path.map((n) => n.id), assistantNode.id]),
      send,
      onCreate: () => undefined,
      onChange: (id, versionId, content) => documentChanged(ctx, id, versionId, content),
    });
    const fail = async (message: string) => {
      await send({ type: "done", stopReason: "error", error: message });
      return {
        parts: writer.parts,
        usage: undefined,
        stopReason: "error" as StopReason,
        error: message,
        providerState: undefined,
        sources: null,
        thinking: "",
      };
    };
    let wf: Workflow;
    try {
      wf = ctx.workflows.get(inv.name, conversation.projectId ?? null);
    } catch (err) {
      return fail((err as Error).message);
    }
    const inputs: Record<string, string> = {};
    for (const i of wf.inputs) {
      const v = inv.inputs[i.name] ?? i.default;
      if (v === undefined) return fail(`The workflow “${wf.title}” needs ${i.name}= (${i.description ?? "an input"}).`);
      inputs[i.name] = v;
    }
    // the tools its steps name, and the reading tools for its helpers
    const reading = [
      ...(this.workspace ? ["list_files", "read_file", "search_files"] : []),
      ...(this.retrieval ? RETRIEVAL_TOOLS.filter((t) => !t.startsWith("save")) : []),
    ];
    const want = new Set([...wf.steps.flatMap((s) => (s.tool ? [s.tool] : (s.tools ?? reading))), ...reading]);
    const defs = [
      ...builtIns()
        .filter((b) => want.has(b.def.name))
        .map((b) => b.def),
      ...ctx.mcp.defs(want),
      ...ctx.hooks.extraTools(want),
    ];
    const turn: ToolTurn = {
      ctx,
      conversation,
      toolDefs: defs,
      writer,
      send,
      signal,
      pseudo,
      attachments,
      sources: [],
      retrieval: this.retrieval ?? undefined,
      workspace: this.workspace ?? undefined,
      libraryScope: this.libScope ?? undefined,
    };
    const chatFor = async (ref: string) => {
      const rm = await resolveModel(providers, ref);
      const map = ctx.privacy(conversation, rm.providerId);
      const chat = (r: ChatRequest, s: AbortSignal) => rm.provider.chat(r, s);
      return { rm, chat: map ? pseudonymizedChat(chat, map) : chat };
    };
    const outputs: Record<string, StepOutput> = {};
    const trace: NonNullable<ReplyParams["workflow"]>["steps"] = [];
    const usageBase = {
      conversationId: conversation.id,
      nodeId: assistantNode.id,
      provider: this.args.rm.providerId,
      modelRef: this.args.rm.ref,
      billing: providers.billingOf(this.args.rm.providerId),
    };
    const row = async (rec: ToolCallRecord) => {
      const at = writer.parts.findIndex((p) => p.type === "tool_call" && p.call.id === rec.id);
      if (at >= 0) writer.parts[at] = { type: "tool_call", call: rec };
      else writer.parts.push({ type: "tool_call", call: rec });
      await send({ type: "tool", call: { ...rec } });
    };
    try {
      for (const [n, step] of wf.steps.entries()) {
        if (signal.aborted) break;
        const scope = { inputs, steps: outputs };
        const items = step.each === undefined ? null : Array.isArray(step.each) ? step.each.map((x) => render(x, scope)) : lines(render(step.each, scope));
        const label = `Step ${n + 1} of ${wf.steps.length} · ${step.id}`;
        if (step.tool) {
          // a tool step: through the usual policies, rules and guardrails (its own row)
          const results: string[] = [];
          for (const [i, item] of (items ?? [null]).entries()) {
            const args = renderDeep(step.args ?? {}, { ...scope, item: item ?? undefined });
            const id = `wf-${step.id}${items ? `-${i}` : ""}`;
            const out = await runToolCall(turn, { id, name: step.tool, arguments: args });
            const rec = writer.parts.findLast((p) => p.type === "tool_call" && p.call.id === id);
            if (rec?.type === "tool_call") await row({ ...rec.call, summary: `${label}: ${rec.call.summary ?? step.tool}` });
            if (out.isError && !items) throw new Error(`step ${step.id} failed: ${out.content.slice(0, 300)}`);
            results.push(items ? `## ${item}\n${out.content}` : out.content);
          }
          outputs[step.id] = { output: results.join("\n\n") };
          trace.push({ id: step.id, kind: "tool", ...(items ? { items: items.length } : {}) });
        } else {
          // a prompt step: a helper with its own context, the same every run (temperature 0)
          const { rm, chat } = await chatFor(step.model ?? wf.model ?? this.args.rm.ref);
          const stepDefs = defs.filter((d) => (step.tools ?? reading).includes(d.name));
          const rec: ToolCallRecord = {
            id: `wf-${step.id}`,
            name: `workflow:${step.id}`,
            arguments: { prompt: step.prompt!.slice(0, 500), ...(items ? { items: items.length } : {}) },
            status: "running",
            summary: `${label}…`,
          };
          await row(rec);
          const t0 = performance.now();
          const runOne = (task: string) =>
            runSubchat({
              chat,
              request: { model: rm.modelId, options: { temperature: 0 } },
              task,
              toolDefs: stepDefs,
              runTool: async (call) => {
                const sub: ToolTurn = { ...turn, toolDefs: stepDefs, writer: { parts: [] } as unknown as ToolTurn["writer"], send: async () => undefined };
                return runToolCall(sub, call);
              },
              signal,
              onUsage: (u) =>
                store.insertUsage(
                  usageEvent({ ...usageBase, provider: rm.providerId, modelRef: rm.ref, billing: providers.billingOf(rm.providerId), kind: "tool_loop" }, u),
                ),
            });
          let output: string;
          let steps = 0;
          if (items) {
            const res = await pool(items, 3, async (item) => {
              const r = await runOne(render(step.prompt!, { ...scope, item }));
              steps += r.steps.length;
              return `## ${item}\n${r.text}`;
            });
            output = res.join("\n\n");
          } else {
            const r = await runOne(render(step.prompt!, scope));
            steps = r.steps.length;
            output = r.text;
          }
          outputs[step.id] = { output };
          trace.push({ id: step.id, kind: "prompt", ...(items ? { items: items.length } : {}) });
          await row({
            ...rec,
            status: "done",
            ms: Math.round(performance.now() - t0),
            result: output.slice(0, 4000),
            summary: `${label}: ${items ? `${items.length} items` : "done"}${steps ? ` · ${steps} tool call${steps === 1 ? "" : "s"}` : ""} (${rm.model.displayName ?? rm.ref})`,
          });
        }
      }
    } catch (err) {
      return fail((err as Error).message);
    }
    store.setNodeParams(assistantNode.id, { ...this.params(defs.map((d) => d.name)), workflow: { name: wf.name, inputs, steps: trace } });
    const last = outputs[wf.steps.at(-1)!.id]?.output ?? "";
    const text = await writer.feed(last);
    if (text) await send({ type: "text_delta", text });
    const rest = await writer.finish();
    if (rest) await send({ type: "text_delta", text: rest });
    const stopReason: StopReason = signal.aborted ? "aborted" : "end";
    await send({ type: "done", stopReason });
    return { parts: writer.parts, usage: undefined, stopReason, error: undefined, providerState: undefined, sources: null, thinking: "" };
  }

  /**
   * What this turn can read by handle: the library (if the chat uses it), the project's pinned documents
   * not sent whole, and big attachments. Null when there's nothing to read, or in eager mode without the library.
   */
  private retrievalScope(attachments: AttachmentRef[]): RetrievalScope | null {
    const { context, library, projectDocs, uploads } = this.ctx;
    const { mode, budget } = context.retrieval(this.conversation);
    const pid = this.conversation.projectId ?? null;
    const pinned = pid ? projectDocs.forContext(pid, null).pinned : [];
    const libraryOn = !!this.args.library;
    if (mode === "eager" && !libraryOn) return null;
    // the chat's library folders (M31): the documents it lists and reads are those, as for its searches
    const folders = chatFolders(this.ctx, this.conversation);
    const inScope = libraryOn ? new Set(library.docList(folders).map((f) => f.id)) : new Set<number>();
    const source = docSource({
      library: libraryOn
        ? { docList: () => library.docList(folders), fileText: (id) => (inScope.has(id) ? library.fileText(id) : null), roots: () => library.roots() }
        : null,
      projectDocs: mode === "eager" ? [] : pinned.map((d) => ({ file: d.file, title: d.title, text: d.text })),
      attachments: mode === "eager" ? [] : attachments,
      attachmentText: (sha) => uploads.text(sha),
      scratch: { docs: () => this.ctx.scratch.docs(this.conversation.id), text: (id) => this.ctx.scratch.text(this.conversation.id, id) },
    });
    // lazy and hybrid always get the tools (fetched pages and notes go to the scratch store)
    return source.list().length || mode !== "eager" ? { mode, source, budget: { used: 0, limit: budget } } : null;
  }

  /** The context (DESIGN.md §3.1), compacting first when it would overflow (§3.5). */
  private async prepareContext(): Promise<{
    assemble: (sourcesBlock?: string, graphOffset?: number) => Assembled;
    summary: MessageNode | null;
    inlineLimit: number;
  }> {
    const { context, providers } = this.ctx;
    const { rm } = this.args;
    let summary = context.summaryOn(this.conversation, this.path);
    const provider = providers.get(rm.providerId);
    const win = await context.windowInfo(rm.model, provider);
    const fileOpts = context.fileOptions(rm.model, win.window, this.conversation.projectId, context.retrieval(this.conversation).mode);
    const assemble = (sourcesBlock?: string, graphOffset?: number) => assembleContext({ ...fileOpts, ...this.contextArgs, summary, sourcesBlock, graphOffset });
    const pre = assemble();
    const m = await context.measure(pre, rm.model, provider, { signal: this.signal, agent: this.agentMode });
    if (win.autoCompactAt && m.total > win.autoCompactAt && compactablePrefix(pre.history, providers.config.compaction.keepTurns).length) {
      await this.send({ type: "compaction", status: "running" });
      try {
        const node = await runCompaction(this.ctx, this.conversation, this.path, { auto: true, chatModelRef: rm.ref }, this.signal);
        if (node) summary = node;
        await this.send({ type: "compaction", status: "done", node: node ?? undefined });
      } catch (err) {
        await this.send({ type: "compaction", status: "error", error: this.signal.aborted ? "stopped" : (err as Error).message });
      }
    }
    return { assemble, summary, inlineLimit: fileOpts.inlineLimit ?? 8000 };
  }

  /**
   * Provider state of the answer this turn continues (same model only), e.g. a Claude Code session to
   * fork. A session from before a compaction still holds the full history, so it isn't resumed; a Codex
   * thread can't fork, so it is resumed only while that answer is still its latest turn.
   */
  private resumeState(summary: MessageNode | null): Record<string, unknown> | undefined {
    const prev = this.path.at(-2);
    const state =
      prev?.role === "assistant" && prev.modelRef === this.args.rm.ref && prev.providerState && !(summary && prev.createdAt < summary.createdAt)
        ? prev.providerState
        : undefined;
    if (state && typeof state.threadId === "string" && this.ctx.store.threadAdvanced(state.threadId, Number(state.turns ?? 0))) return undefined;
    return state;
  }

  /** Save the context estimate (and its parts, for the growth chart, DESIGN.md §3.6) before sending. */
  private async recordEstimate(assembled: Assembled, summary: MessageNode | null) {
    const { store, context, providers } = this.ctx;
    const { rm } = this.args;
    const heuristic = heuristicTotal(assembled);
    const m = await context.measure(assembled, rm.model, providers.get(rm.providerId), { signal: this.signal, agent: this.agentMode }).catch(() => null);
    store.setContextEstimate(this.assistantNode.id, heuristic, m?.total ?? heuristic);
    const segments: Partial<Record<string, number>> = {};
    for (const seg of assembled.segments) segments[seg.kind] = (segments[seg.kind] ?? 0) + Math.round(seg.tokens * (m?.scale ?? 1));
    if (m?.overhead) segments.provider = m.overhead;
    const prev = previousSample(assembled, rm.ref);
    // only when the session is actually resumed does it carry the previous answer's thinking
    const resumed = !!this.resumeState(summary) && keepsThinking(this.providerType);
    return { heuristic, segments, prev: prev && resumed ? { ...prev, heuristic: prev.heuristic - prev.thinking } : prev };
  }

  /** Deep research (DESIGN.md §8) runs as a background job; this stream only shows its progress. */
  private async research(assembled: Assembled): Promise<void> {
    const { ctx, args, conversation } = this;
    const { rm } = args;
    const runner = ctx.research();
    if (!runner) {
      const error = "Deep research is turned off (Settings → Services, Features).";
      await this.send({ type: "done", stopReason: "error", error });
      const finished = ctx.store.finishNode(this.assistantNode.id, { content: [], stopReason: "error", error });
      await this.send({ type: "final", node: finished, conversation: ctx.store.getConversation(conversation.id) ?? conversation });
      return;
    }
    const modelNative = !!rm.model.capabilities.nativeWebSearch;
    const ourSearch = activeSearchProvider(ctx.search());
    // with the library on, research works without web search too: it then reads only the library
    const library = !!args.library;
    const mode = args.webSearch === "native" && modelNative ? "native" : ourSearch ? "myllama" : modelNative ? "native" : library ? "myllama" : null;
    const web = mode === "native" || !!ourSearch;
    if (!mode) {
      const error =
        "Deep research needs web search or the library: set up a provider in Settings → Search, pick a model with its own search, or turn on Library.";
      await this.send({ type: "done", stopReason: "error", error });
      const finished = ctx.store.finishNode(this.assistantNode.id, { content: [], stopReason: "error", error });
      await this.send({ type: "final", node: finished, conversation: ctx.store.getConversation(conversation.id) ?? conversation });
      return;
    }
    const prompts = this.contextArgs.prompts;
    // the report follows your own prompts, not the canvas or skills instructions
    const system =
      [prompts.global, prompts.project ? [prompts.project.agents, ...prompts.project.modules.map((m) => m.text)].join("\n\n") : null, prompts.chatSystem]
        .filter((x): x is string => !!x?.trim())
        .join("\n\n") || null;
    runner.start({
      conversation,
      nodeId: this.assistantNode.id,
      model: rm,
      input: {
        question: nodeText(args.userNode),
        context: assembled.messages.filter((m) => m.role !== "system").slice(0, -1),
        system,
        mode,
        effort: args.effort,
        budget: { ...ctx.researchBudget(), ...args.researchBudget },
        reviewPlan: ctx.researchReviewPlan(),
        clarify: args.researchClarify ?? ctx.researchClarify(),
        sourcesLabel: [
          library ? "Library" : null,
          !web ? null : mode === "native" ? (NATIVE_SEARCH_LABEL[this.providerType ?? ""] ?? "web search") : `research via ${ourSearch}`,
        ]
          .filter(Boolean)
          .join(" + "),
        library,
        web,
        privacy: this.pseudo?.parts,
        ...(args.researchGraph ? { graph: args.researchGraph } : {}),
      },
    });
    const sub = runner.subscribe(this.assistantNode.id, (e) => void this.send(e));
    if (sub) {
      await Promise.race([sub.done, new Promise<void>((r) => this.signal.addEventListener("abort", () => r(), { once: true }))]);
      sub.unsubscribe();
    }
  }

  /** The model's rounds (DESIGN.md §10): it calls tools or asks for skills, we answer, it carries on. */
  /** The model's rounds (chat/roundLoop.ts). */
  private rounds(t: RoundsInput): Promise<RoundsResult> {
    return new RoundLoop(
      {
        ctx: this.ctx,
        conversation: this.conversation,
        assistantNode: this.assistantNode,
        pathIds: this.path.map((n) => n.id),
        rm: this.args.rm,
        effort: this.args.effort,
        providerType: this.providerType,
        agentMode: this.agentMode,
        skillsByTool: this.skillsByTool,
        pseudo: this.pseudo,
        retrieval: this.retrieval,
        libraryScope: this.libScope,
        workspace: this.workspace,
        inbox: this.inbox,
        userText: nodeText(this.args.userNode),
        send: this.send,
        signal: this.signal,
      },
      t,
    ).run();
  }
}

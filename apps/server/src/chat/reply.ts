// One assistant reply, streamed over SSE (DESIGN.md §4): the context (compacting first if it would
// overflow), deep research as a background job, searching first, then the model's rounds with tool
// calls and skill requests, and finally the answer saved with its parts and usage.
import { streamSSE } from "hono/streaming";
import type { Context } from "hono";
import {
  NATIVE_SEARCH_LABEL,
  activePath,
  nodeText,
  type ChatMessage,
  type ChatRequest,
  type ContentPart,
  type Conversation,
  type Effort,
  type MessageNode,
  type ReplyParams,
  type ServerChatEvent,
  type ChatEvent,
  type AttachmentRef,
  type StopReason,
  type ToolCall,
  type Usage,
  type WebSearchMode,
} from "@myllama/core";
import { CanvasWriter } from "../canvasWriter.ts";
import { runCompaction } from "../compactRoutes.ts";
import {
  assembleContext,
  attachmentsOf,
  calibrationKey,
  compactablePrefix,
  heuristicTotal,
  keepsThinking,
  previousSample,
  skillCommand,
  type Assembled,
  type AssembleArgs,
} from "../context.ts";
import { documentChanged } from "../documentRoutes.ts";
import { pseudonymizedChat, type NameMap } from "../pseudonyms.ts";
import { activeSearchProvider } from "../search.ts";
import { mayBeSkillRequest } from "../skills.ts";
import { addUsage, usageEvent } from "../usage.ts";
import { AGENT_MAX_ROUNDS, AGENT_PROVIDERS, MAX_TOOL_ROUNDS, type ChatCtx, type ResolvedModel } from "./models.ts";
import { WORKSPACE_TOOLS } from "../workspace.ts";
import { overBudget } from "../guardrails.ts";
import { costOf } from "../pricing.ts";
import { presearch, type SourcesPart } from "./presearch.ts";
import { answerSkillRequest } from "./skillRequests.ts";
import { openInbox, steerNote, type SteerInbox } from "./steering.ts";
import { AgentRows, runToolCall, toolsForTurn, type ToolTurn } from "./toolRunner.ts";
import { docSource, RETRIEVAL_TOOLS, type RetrievalScope } from "../retrieval.ts";
import { runSubchat } from "./subchat.ts";

export interface ReplyArgs {
  conversation: Conversation;
  userNode: MessageNode;
  rm: ResolvedModel;
  effort?: Effort;
  webSearch: WebSearchMode;
  research?: boolean;
  /** send the user node first (a new message, not a retry) */
  emitUser: boolean;
  tools?: string[];
  library?: boolean;
}

/** Create an assistant node under `userNode`, make it the active leaf, and stream the reply into it. */
export function streamReply(c: Context, ctx: ChatCtx, args: ReplyArgs): Response {
  const turn = new ReplyTurn(ctx, args);
  return streamSSE(c, async (stream) => {
    const abort = new AbortController();
    stream.onAbort(() => abort.abort());
    await turn.run(abort.signal, async (e) => {
      if (stream.aborted) return;
      try {
        await stream.writeSSE({ data: JSON.stringify(e) });
      } catch {
        abort.abort();
      }
    });
  });
}

class ReplyTurn {
  private readonly conversation: Conversation;
  private readonly assistantNode: MessageNode;
  private readonly path: MessageNode[];
  private readonly providerType: string | undefined;
  /** names → placeholders for this chat and provider (on, non-local, names listed) */
  private readonly pseudo: NameMap | null;
  /** documents to read by handle this turn, and its reading budget (M21) */
  private retrieval: RetrievalScope | null = null;

  /** agent mode with myllama's own workspace tools (M22): the chat's folder, for models that run our tool loop */
  private get workspace(): { cwd: string } | null {
    const agent = this.args.conversation.agent;
    return agent && !AGENT_PROVIDERS.has(this.providerType ?? "") && this.args.rm.model.capabilities.tools ? { cwd: agent.cwd } : null;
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
    const prompts = context.promptParts(this.conversation, null, rm.ref, { skillsByTool: this.skillsByTool });
    const turnDocs = context.turnDocs(this.conversation, this.path, nodeText(userNode));
    this.contextArgs = { prompts, path: this.path, modelRef: rm.ref, turnDocs };
    // `/skill name …`: the skill goes in front of the message (context.ts); count the use once
    const asked = skillCommand(nodeText(userNode));
    const askedSkill = asked && args.emitUser ? ctx.skills.get(asked.name, this.conversation.projectId) : undefined;
    if (askedSkill?.enabled) store.skillUsed(askedSkill.name);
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

    const { assemble, summary } = await this.prepareContext();
    if (this.args.research) return this.research(assemble());

    // "native": the model searches with its provider's own tool while answering (if it can);
    // otherwise myllama searches first, so every provider (tool-calling or not) can use the results
    const { rm } = this.args;
    const native = this.args.webSearch === "native" && !!rm.model.capabilities.nativeWebSearch;
    const attachments = this.path.flatMap((n) => attachmentsOf(n));
    // retrieval by handles (M21): with documents to read from, models that call tools get list/outline/read
    const retrieval = this.retrievalScope(attachments);
    const toolDefs = toolsForTurn(
      this.ctx,
      rm,
      [
        ...(this.args.tools ?? []),
        ...(this.args.library ? ["library_search"] : []),
        ...(retrieval ? RETRIEVAL_TOOLS : []),
        // sub-chats for models that run our tool loop (agents have their own sub-agents)
        ...(retrieval && !AGENT_PROVIDERS.has(this.providerType ?? "") ? ["delegate"] : []),
        // agent mode for models that call tools (M22): the chat's folder is their workspace
        ...(this.workspace ? WORKSPACE_TOOLS : []),
      ],
      attachments.length > 0,
      native,
      this.conversation.projectId ?? null,
    );
    this.retrieval = retrieval;
    store.setNodeParams(this.assistantNode.id, this.params(toolDefs.map((t) => t.name)));
    const pre = await presearch({
      message: nodeText(this.args.userNode),
      // models that call tools search the library themselves
      library: this.args.library && !toolDefs.some((t) => t.name === "library_search") ? this.ctx.library : null,
      web: this.args.webSearch && !native ? this.ctx.search() : null,
      pseudo: this.pseudo,
      send,
      signal,
    });
    const assembled = assemble(pre.blocks.length ? pre.blocks.join("\n\n") : undefined);
    const sent = await this.recordEstimate(assembled, summary);
    // the model has now seen these versions of the open documents
    for (const d of this.contextArgs.turnDocs ?? []) if (d.kind === "open" && d.id && d.versionId) this.ctx.documents.setModelSeen(d.id, d.versionId);

    const answer = await this.rounds({ messages: assembled.messages, toolDefs, attachments, native, sources: pre.sources, sent, resume: this.resumeState(summary) });
    const content: ContentPart[] = [];
    if (answer.sources) content.push(answer.sources);
    if (answer.thinking) content.push({ type: "thinking", text: answer.thinking });
    content.push(...answer.parts);
    // what this answer read by handle (the trace shows each step; the total goes with its details)
    if (this.retrieval) store.setNodeParams(this.assistantNode.id, this.params(toolDefs.map((t) => t.name)));
    // rules on the finished answer: notes shown with it
    const text = answer.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");
    for (const firing of await this.ctx.hooks.afterAnswer({ conversation: this.conversation, nodeId: this.assistantNode.id, text })) content.push({ type: "rule", firing });
    const finished = store.finishNode(this.assistantNode.id, { content, usage: answer.usage, stopReason: answer.stopReason, error: answer.error, providerState: answer.providerState });
    await send({ type: "final", node: finished, conversation: store.getConversation(this.conversation.id) ?? this.conversation });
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
    const source = docSource({
      library: libraryOn ? library : null,
      projectDocs: mode === "eager" ? [] : pinned.map((d) => ({ file: d.file, title: d.title, text: d.text })),
      attachments: mode === "eager" ? [] : attachments,
      attachmentText: (sha) => uploads.text(sha),
      scratch: { docs: () => this.ctx.scratch.docs(this.conversation.id), text: (id) => this.ctx.scratch.text(this.conversation.id, id) },
    });
    // lazy and hybrid always get the tools (fetched pages and notes go to the scratch store)
    return source.list().length || mode !== "eager" ? { mode, source, budget: { used: 0, limit: budget } } : null;
  }

  /** The context (DESIGN.md §6.1), compacting first when it would overflow (§6.5). */
  private async prepareContext(): Promise<{ assemble: (sourcesBlock?: string) => Assembled; summary: MessageNode | null }> {
    const { context, providers } = this.ctx;
    const { rm } = this.args;
    let summary = context.summaryOn(this.conversation, this.path);
    const provider = providers.get(rm.providerId);
    const win = await context.windowInfo(rm.model, provider);
    const fileOpts = context.fileOptions(rm.model, win.window, this.conversation.projectId, context.retrieval(this.conversation).mode);
    const assemble = (sourcesBlock?: string) => assembleContext({ ...fileOpts, ...this.contextArgs, summary, sourcesBlock });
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
    return { assemble, summary };
  }

  /**
   * Provider state of the answer this turn continues (same model only), e.g. a Claude Code session to
   * fork. A session from before a compaction still holds the full history, so it isn't resumed; a Codex
   * thread can't fork, so it is resumed only while that answer is still its latest turn.
   */
  private resumeState(summary: MessageNode | null): Record<string, unknown> | undefined {
    const prev = this.path.at(-2);
    const state = prev?.role === "assistant" && prev.modelRef === this.args.rm.ref && prev.providerState && !(summary && prev.createdAt < summary.createdAt) ? prev.providerState : undefined;
    if (state && typeof state.threadId === "string" && this.ctx.store.threadAdvanced(state.threadId, Number(state.turns ?? 0))) return undefined;
    return state;
  }

  /** Save the context estimate (and its parts, for the growth chart, DESIGN.md §6.6) before sending. */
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

  /** Deep research (DESIGN.md §5.3) runs as a background job; this stream only shows its progress. */
  private async research(assembled: Assembled): Promise<void> {
    const { ctx, args, conversation } = this;
    const { rm } = args;
    const modelNative = !!rm.model.capabilities.nativeWebSearch;
    const ourSearch = activeSearchProvider(ctx.search());
    const mode = args.webSearch === "native" && modelNative ? "native" : ourSearch ? "myllama" : modelNative ? "native" : null;
    if (!mode) {
      const error = "Deep research needs web search: set up a provider in Settings → Search, or pick a model with its own search.";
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
    ctx.research.start({
      conversation,
      nodeId: this.assistantNode.id,
      model: rm,
      input: {
        question: nodeText(args.userNode),
        context: assembled.messages.filter((m) => m.role !== "system").slice(0, -1),
        system,
        mode,
        effort: args.effort,
        budget: ctx.researchBudget(),
        reviewPlan: ctx.researchReviewPlan(),
        sourcesLabel: mode === "native" ? (NATIVE_SEARCH_LABEL[this.providerType ?? ""] ?? "web search") : `research via ${ourSearch}`,
        privacy: this.pseudo?.parts,
      },
    });
    const sub = ctx.research.subscribe(this.assistantNode.id, (e) => void this.send(e));
    if (sub) {
      await Promise.race([sub.done, new Promise<void>((r) => this.signal.addEventListener("abort", () => r(), { once: true }))]);
      sub.unsubscribe();
    }
  }

  /** The model's rounds (DESIGN.md §5.5): it calls tools or asks for skills, we answer, it carries on. */
  private async rounds(t: {
    messages: ChatMessage[];
    toolDefs: ToolTurn["toolDefs"];
    attachments: ToolTurn["attachments"];
    native: boolean;
    sources: SourcesPart | null;
    sent: { heuristic: number; segments: Partial<Record<string, number>>; prev: ReturnType<typeof previousSample> };
    resume: Record<string, unknown> | undefined;
  }) {
    const { ctx, args, conversation, assistantNode, pseudo, send, signal } = this;
    const { store, providers } = ctx;
    const { rm } = args;
    const override = providers.override(rm.ref);
    // Anthropic requires max_tokens; others use their own default unless overridden
    const maxOutputTokens = override?.maxOutputTokens ?? (this.providerType === "anthropic" ? providers.config.maxOutputTokens : undefined);
    const nativeLabel = NATIVE_SEARCH_LABEL[this.providerType ?? ""] ?? "web search";
    const writer = new CanvasWriter({
      documents: ctx.documents,
      conversationId: conversation.id,
      nodeId: assistantNode.id,
      modelRef: rm.ref,
      pathIds: new Set([...this.path.map((n) => n.id), assistantNode.id]),
      send,
      onCreate: (id) => {
        const cur = store.getConversation(conversation.id);
        if (cur && !cur.openDocuments?.includes(id)) store.updateConversation(conversation.id, { openDocuments: [...(cur.openDocuments ?? []), id] }, { touch: false });
      },
      onChange: (id, versionId, content) => documentChanged(ctx, id, versionId, content),
    });
    const relay = async (text: string) => {
      if (text) await send({ type: "text_delta", text });
    };
    let sources = t.sources;
    const toolSources = sources?.results ?? [];
    const tools: ToolTurn = {
      ctx,
      conversation,
      toolDefs: t.toolDefs,
      writer,
      send,
      signal,
      pseudo,
      attachments: t.attachments,
      sources: toolSources,
      retrieval: this.retrieval ?? undefined,
      workspace: this.workspace ?? undefined,
    };
    // agents work in more rounds than a chat answer (M22)
    const maxRounds = this.workspace ? AGENT_MAX_ROUNDS : MAX_TOOL_ROUNDS;
    const started = Date.now();
    const pricing = providers.pricing(rm.ref);
    // agent providers (Claude Code, Codex) run their own loop: our tools go to them as host tools,
    // and in agent mode their own tool calls show as rows and risky ones are approved here
    const agentProvider = AGENT_PROVIDERS.has(this.providerType ?? "");
    const hostTools = agentProvider && t.toolDefs.length ? { defs: t.toolDefs, run: (call: ToolCall) => runToolCall(tools, call) } : undefined;
    const agentRows = new AgentRows(tools);
    const agent = agentProvider && conversation.agent ? agentRows.request(conversation.agent) : undefined;
    // pseudonymization: the request goes out with placeholders, the answer comes back with the real values
    const masked = pseudo ? pseudonymizedChat((r, s) => rm.provider.chat(r, s), pseudo) : (r: ChatRequest, s: AbortSignal) => rm.provider.chat(r, s);
    // rules see the request with real values (before masking); each rule shows once per answer
    const fired = new Set<string>();
    const hooks = ctx.hooks;
    const modelChat = async function* (req: ChatRequest, sig: AbortSignal): AsyncGenerator<ChatEvent> {
      const v = await hooks.beforeSend({ conversation, providerId: rm.providerId, messages: req.messages });
      for (const f of v.firings) {
        const key = `${f.source}/${f.rule}`;
        if (fired.has(key)) continue;
        fired.add(key);
        writer.parts.push({ type: "rule", firing: f });
      }
      if (v.block) {
        yield { type: "done", stopReason: "error", error: `Not sent: ${v.block}` };
        return;
      }
      yield* masked({ ...req, messages: v.messages }, sig);
    };
    // sub-chats (M21): a helper with its own context, the same model and masking, the tools that run
    // without asking (no approvals inside a helper), and a reading budget of its own
    const SUB_TOOLS = new Set([...RETRIEVAL_TOOLS, "library_search", "web_search", "web_fetch", "calculator", "read_attachment", "list_files", "read_file", "search_files"]);
    tools.delegate = async (task, sig) => {
      const subDefs = t.toolDefs.filter((d) => SUB_TOOLS.has(d.name) && (providers.config.toolPolicies[d.name] ?? "auto") === "auto");
      const sub: ToolTurn = {
        ...tools,
        toolDefs: subDefs,
        writer: { parts: [] } as unknown as ToolTurn["writer"],
        send: async () => undefined,
        delegate: undefined,
        retrieval: this.retrieval ? { ...this.retrieval, budget: { used: 0, limit: this.retrieval.budget.limit } } : undefined,
      };
      return runSubchat({
        chat: modelChat,
        request: { model: rm.modelId, effort: args.effort, keepAlive: override?.keepAlive, options: { numCtx: override?.numCtx, temperature: override?.temperature, maxOutputTokens } },
        task,
        toolDefs: subDefs,
        runTool: async (call) => {
          const out = await runToolCall(sub, call);
          const row = sub.writer.parts.findLast((p) => p.type === "tool_call" && p.call.id === call.id);
          return { ...out, summary: row?.type === "tool_call" ? row.call.summary : undefined };
        },
        signal: sig,
        onUsage: (u) => store.insertUsage(usageEvent({ ...usageBase, kind: "tool_loop" }, u)),
      });
    };
    const billing = providers.billingOf(rm.providerId);
    const usageBase = { conversationId: conversation.id, nodeId: assistantNode.id, provider: rm.providerId, modelRef: rm.ref, billing, contextWindow: rm.model.contextWindow };

    // steering: messages sent while this runs go in as one note (masked like the rest), and show in the answer
    let breakBeforeText = false;
    const takeSteer = (): string | null => {
      const texts = this.inbox?.take() ?? [];
      if (!texts.length) return null;
      for (const text of texts) {
        writer.parts.push({ type: "steer", text });
        void send({ type: "steered", text });
      }
      breakBeforeText = true;
      // documents this answer already wrote: change them rather than writing them again
      const docs = new Map(writer.parts.flatMap((p) => (p.type === "document" ? [[p.ref.documentId, p.ref] as const] : [])));
      const docNote = [...docs.values()].map((r) => `"${r.title}" (<edit document="${r.documentId}" base="${r.version}">)`).join(", ");
      const note = steerNote(texts) + (docNote ? `\n\nYou already wrote these documents in this answer; change them with an edit instead of writing them again: ${docNote}.` : "");
      return pseudo ? pseudo.pseudonymize(note) : note;
    };
    const steer = { take: () => [takeSteer()].filter((n): n is string => !!n) };
    let continueFrom: Record<string, unknown> | undefined;

    let thinking = "";
    let usage: Usage | undefined;
    let stopReason: StopReason = "error";
    let error: string | undefined;
    let providerState: Record<string, unknown> | undefined;
    let loopMessages = t.messages;
    let finalRound = false;
    // models without tools ask for a skill by replying LOAD_SKILL: name (DESIGN.md §6.4)
    const skillByText = !this.skillsByTool && ctx.skills.enabled(conversation.projectId).length > 0;
    const answeredSkills = new Set<string>();
    try {
      for (let round = 0; ; round++) {
        const calls: ToolCall[] = [];
        let raw: unknown;
        let roundText = "";
        let held = skillByText && !finalRound; // the round's start, until it can't be LOAD_SKILL
        let roundUsage: Usage | undefined;
        let roundStop: StopReason = "error";
        let roundError: string | undefined;
        const req: ChatRequest = {
          model: rm.modelId,
          messages: loopMessages,
          effort: args.effort,
          nativeWebSearch: t.native || undefined,
          tools: t.toolDefs.length && !hostTools ? t.toolDefs : undefined,
          hostTools,
          agent,
          toolChoice: finalRound ? "none" : undefined,
          keepAlive: override?.keepAlive,
          options: { numCtx: override?.numCtx, temperature: override?.temperature, maxOutputTokens },
          resume: round === 0 ? t.resume : continueFrom,
          steer,
        };
        continueFrom = undefined;
        for await (let ev of modelChat(req, signal)) {
          switch (ev.type) {
            case "provider_state":
              providerState = ev.state; // server-side only
              break;
            case "tool_call":
              calls.push(ev.call);
              break;
            case "turn_raw":
              raw = ev.raw;
              break;
            case "agent_tool":
              await send({ type: "tool", call: { ...agentRows.row(ev.call) } });
              break;
            case "search": {
              // native search progress: merge into one sources part and relay in the same shape as ours
              sources ??= { type: "sources", query: "", provider: nativeLabel, results: toolSources };
              if (ev.query) sources.query = sources.query ? `${sources.query}; ${ev.query}` : ev.query;
              for (const r of ev.results ?? []) if (!sources.results.some((x) => x.url === r.url)) sources.results.push(r);
              await send({ type: "search", status: ev.status, query: ev.query ?? sources.query, provider: nativeLabel, ...(ev.status === "done" ? { results: sources.results } : {}) });
              break;
            }
            case "text_delta":
              if (breakBeforeText && ev.text) {
                // what follows a steering message starts a new paragraph
                breakBeforeText = false;
                ev = { ...ev, text: `\n\n${ev.text}` };
              }
              roundText += ev.text;
              if (held) {
                if (mayBeSkillRequest(roundText)) break;
                held = false;
                await relay(await writer.feed(roundText));
                break;
              }
              // chat text passes through; <document>/<edit> blocks go to the canvas
              await relay(await writer.feed(ev.text));
              break;
            case "thinking_delta":
              thinking += ev.text;
              await send(ev);
              break;
            case "usage":
              roundUsage = ev.usage;
              break;
            case "done":
              roundStop = ev.stopReason;
              roundError = ev.error;
              break;
          }
        }
        if (roundUsage) {
          store.insertUsage(usageEvent({ ...usageBase, kind: round === 0 ? "chat" : "tool_loop", segments: round === 0 ? t.sent.segments : undefined }, roundUsage, { contextUsedAtSend: roundUsage.inputTokens }));
          // calibrate on the context of the first model call (an agent's usage sums all its calls)
          const reported = roundUsage.contextTokens === null ? 0 : (roundUsage.contextTokens ?? roundUsage.inputTokens);
          if (round === 0 && !roundUsage.estimated && reported > 0)
            store.recordCalibration(calibrationKey(rm.ref, this.agentMode), { heuristic: t.sent.heuristic, reported, prev: t.sent.prev });
          usage = addUsage(usage, roundUsage);
          await send({ type: "usage", usage });
        }
        stopReason = roundStop;
        error = roundError;
        // a LOAD_SKILL / READ_SKILL_FILE reply: send what was asked for and let the model carry on
        if (held) {
          const skill = !signal.aborted && !roundError ? answerSkillRequest(roundText, ctx.skills, conversation.projectId, round, answeredSkills) : null;
          if (skill) {
            writer.parts.push({ type: "tool_call", call: skill.record });
            await send({ type: "tool", call: { ...skill.record } });
            if (skill.loaded) store.skillUsed(skill.loaded);
            loopMessages = [...loopMessages, { role: "assistant", content: roundText.trim() }, { role: "user", content: skill.reply }];
            if (round + 1 >= maxRounds) finalRound = true;
            continue;
          }
          held = false;
          await relay(await writer.feed(roundText));
        }
        if (!(roundStop === "tool_use" && calls.length > 0 && !signal.aborted && !finalRound)) {
          // a steering message that came in while the model finished: the answer goes on with it
          const late = !signal.aborted && !roundError && round + 1 < maxRounds + 4 ? takeSteer() : null;
          if (late) {
            loopMessages = [...loopMessages, { role: "assistant", content: roundText }, { role: "user", content: late }];
            continueFrom = providerState; // agents continue their own session
            finalRound = false;
            continue;
          }
          if (roundStop === "tool_use") stopReason = "end"; // calls in the final round are ignored
          await relay(await writer.finish());
          await send({ type: "done", stopReason, ...(error ? { error } : {}) });
          break;
        }

        // run the calls (in order), each one approved by its policy
        const results: ChatMessage[] = [];
        for (const call of calls) {
          const out = await runToolCall(tools, call);
          results.push({ role: "tool", toolCallId: call.id, toolName: call.name, content: out.content });
        }
        // web_search results become this answer's sources (for citation chips)
        if (toolSources.length) {
          sources ??= { type: "sources", query: "", provider: "", results: toolSources };
          const used = new Set(writer.parts.flatMap((p) => (p.type === "tool_call" ? [p.call.name] : [])));
          const lib = used.has("library_search");
          const web = used.has("web_search") || used.has("web_fetch");
          sources.provider = lib && web ? "Library + web search" : lib ? "Library" : sources.provider || "web search (tool)";
          const queries = calls.filter((c) => c.name === "web_search" || c.name === "library_search").map((c) => String(c.arguments.query ?? ""));
          if (queries.length) sources.query = [sources.query, ...queries].filter(Boolean).join("; ");
          await send({ type: "search", status: "done", query: sources.query, provider: sources.provider, results: toolSources });
        }
        // steering between rounds rides along with the last tool result (every API accepts that)
        const between = takeSteer();
        if (between && results.length) results[results.length - 1] = { ...results.at(-1)!, content: `${results.at(-1)!.content}\n\n${between}` };
        loopMessages = [...loopMessages, { role: "assistant", content: roundText, toolCalls: calls, raw }, ...results];
        // guardrails: the answer's budget (tokens, time, money); past it, one last turn to wrap up (M22)
        const over = !finalRound && usage ? overBudget(providers.config.guardrails, { tokens: usage.inputTokens + usage.outputTokens, ms: Date.now() - started, usd: pricing ? costOf(pricing, usage) : 0 }) : null;
        if (over) {
          finalRound = true;
          writer.parts.push({ type: "rule", firing: { rule: "Budget", source: "config.yaml guardrails", event: "before_tool", action: "block", detail: `Stopped working: ${over}`, conversationId: conversation.id, at: new Date().toISOString() } });
          loopMessages = [...loopMessages, { role: "user", content: `Stop here: the budget for this answer is used up (${over}). Answer now from what you have, without calling tools, and say what's left to do.` }];
        }
        // out of rounds: one more turn that has to answer from what it found
        else if (round + 1 >= maxRounds) {
          finalRound = true;
          loopMessages = [
            ...loopMessages,
            { role: "user", content: "You have used all the tool calls available for this answer. Answer now from the results above, without calling tools; say what you couldn't find." },
          ];
        }
      }
    } catch (err) {
      stopReason = signal.aborted ? "aborted" : "error";
      error = signal.aborted ? undefined : (err as Error).message;
    }
    if (signal.aborted && stopReason !== "end") stopReason = "aborted";
    await relay(await writer.finish()).catch(() => undefined); // stopped mid-document: keep what was written
    // a call still marked running was interrupted
    for (const p of writer.parts) if (p.type === "tool_call" && p.call.status === "running") p.call.status = "error";
    return { parts: writer.parts, sources, thinking, usage, stopReason, error, providerState };
  }
}

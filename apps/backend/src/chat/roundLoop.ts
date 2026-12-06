// The model's rounds for one answer (DESIGN.md §2, §10): call the model, relay what it streams, run
// the tool calls it asks for, and go again until it answers, runs out of rounds or budget, or is stopped.
// Around that loop: rules on every request (M18), masking, sub-chats (M21), steering, skill requests
// for models without tools, goals and guardrails (M22). Split out of ReplyTurn so each step is small.
import {
  NATIVE_SEARCH_LABEL,
  type ChatEvent,
  type ChatMessage,
  type ChatRequest,
  type Conversation,
  type Effort,
  type MessageNode,
  type ServerChatEvent,
  type StopReason,
  type ToolCall,
  type Usage,
  type WebSource,
} from "@myllama/core";
import { CanvasWriter } from "@myllama/documents/canvasWriter";
import { calibrationKey, type previousSample } from "../context.ts";
import { documentChanged } from "../routes/documentRoutes.ts";
import { keyAsker } from "./keyRequest.ts";
import { sampler } from "./sampling.ts";
import { goalNote, overBudget, parseGoal } from "@myllama/agents/guardrails";
import { costOf } from "@myllama/stats/pricing";
import { pseudonymizedChat, type NameMap } from "@myllama/privacy/pseudonyms";
import { RETRIEVAL_TOOLS, type RetrievalScope } from "@myllama/tools/retrieval";
import { mayBeSkillRequest } from "../skills.ts";
import { addUsage, usageEvent, type UsageBase } from "@myllama/stats/usage";
import { AGENT_MAX_ROUNDS, AGENT_PROVIDERS, MAX_TOOL_ROUNDS, type ChatCtx, type ResolvedModel } from "./models.ts";
import type { SourcesPart } from "./presearch.ts";
import { cutNote, ReplyGuard, ThinkTagFilter, type CutReason } from "./replyGuard.ts";
import { answerSkillRequest } from "./skillRequests.ts";
import { steerNote, type SteerInbox } from "./steering.ts";
import { runSubchat } from "./subchat.ts";
import { AgentRows, runToolCall, type ToolTurn } from "./toolRunner.ts";

/** What the rounds start from (built by ReplyTurn). */
export interface RoundsInput {
  messages: ChatMessage[];
  toolDefs: ToolTurn["toolDefs"];
  attachments: ToolTurn["attachments"];
  native: boolean;
  sources: SourcesPart | null;
  sent: { heuristic: number; segments: Partial<Record<string, number>>; prev: ReturnType<typeof previousSample> };
  resume: Record<string, unknown> | undefined;
}

/** The answer's turn: who, where, with which model, and how to talk back. */
export interface RoundsTurn {
  ctx: ChatCtx;
  conversation: Conversation;
  assistantNode: MessageNode;
  /** the path the answer continues (for canvas versions) */
  pathIds: string[];
  rm: ResolvedModel;
  effort?: Effort;
  providerType: string | undefined;
  agentMode: boolean;
  skillsByTool: boolean;
  pseudo: NameMap | null;
  retrieval: RetrievalScope | null;
  /** what library_search may return (M31) */
  libraryScope: { library: boolean; folders: string[]; scopes: string[] } | null;
  workspace: { cwd: string } | null;
  inbox: SteerInbox | null;
  /** the user's message, for `/goal` */
  userText: string;
  send: (e: ServerChatEvent) => Promise<void>;
  signal: AbortSignal;
}

export interface RoundsResult {
  parts: CanvasWriter["parts"];
  sources: SourcesPart | null;
  thinking: string;
  usage: Usage | undefined;
  stopReason: StopReason;
  error: string | undefined;
  providerState: Record<string, unknown> | undefined;
}

/** One model call's outcome. */
interface Round {
  calls: ToolCall[];
  raw: unknown;
  text: string;
  /** the round's text is held back while it may still be a LOAD_SKILL request */
  held: boolean;
  /** literal <think>/</think> taken out of the text */
  tags: ThinkTagFilter;
  /** text held back while it only repeats what an earlier round said before its tool calls (see echoes) */
  echo: string | null;
  usage: Usage | undefined;
  stop: StopReason;
  error: string | undefined;
}

/** an echo shorter than this (in characters) may just be how both rounds begin, so it is kept */
const ECHO_MIN = 40;
const squashSpace = (s: string) => s.replace(/\s+/g, " ").trim();

/** Tools a sub-chat may use: the ones that read, never the ones that write or ask. */
const SUB_TOOLS = new Set([
  ...RETRIEVAL_TOOLS,
  "library_search",
  "web_search",
  "web_fetch",
  "calculator",
  "read_attachment",
  "list_files",
  "read_file",
  "search_files",
]);

export class RoundLoop {
  private readonly writer: CanvasWriter;
  private readonly tools: ToolTurn;
  private readonly toolSources: SourcesPart["results"];
  private sources: SourcesPart | null;
  private readonly modelChat: (req: ChatRequest, sig: AbortSignal) => AsyncGenerator<ChatEvent>;
  private readonly agentRows: AgentRows;
  private readonly hostTools: ChatRequest["hostTools"];
  private readonly agent: ChatRequest["agent"];
  private readonly steer = { take: () => [this.takeSteer()].filter((n): n is string => !!n) };
  private readonly request: Pick<ChatRequest, "model" | "effort" | "keepAlive" | "options">;
  private readonly usageBase: Omit<UsageBase, "kind">;
  private readonly maxRounds: number;
  private readonly guard: ChatCtx["providers"]["config"]["guardrails"];
  private readonly started = Date.now();
  private readonly skillByText: boolean;
  private readonly answeredSkills = new Set<string>();
  private readonly fired = new Set<string>();
  private readonly replyGuard: ReplyGuard;
  /** the answer was cut off: it kept repeating itself or ran too long */
  private cut: CutReason | null = null;

  private messages: ChatMessage[];
  private finalRound = false;
  private continueFrom: Record<string, unknown> | undefined;
  private breakBeforeText = false;
  /** what each round that called tools said before its calls: a later round that only says it again is dropped */
  private readonly saidBefore: string[] = [];
  private thinking = "";
  private usage: Usage | undefined;
  private stopReason: StopReason = "error";
  private error: string | undefined;
  private providerState: Record<string, unknown> | undefined;

  constructor(
    private readonly turn: RoundsTurn,
    private readonly t: RoundsInput,
  ) {
    const { ctx, conversation, assistantNode, rm, send } = turn;
    const { store, providers } = ctx;
    const override = providers.override(rm.ref);
    // Anthropic requires max_tokens; others use their own default unless overridden
    const maxOutputTokens = override?.maxOutputTokens ?? (turn.providerType === "anthropic" ? providers.config.maxOutputTokens : undefined);
    this.request = {
      model: rm.modelId,
      effort: turn.effort,
      keepAlive: override?.keepAlive,
      options: { numCtx: override?.numCtx, temperature: override?.temperature, maxOutputTokens },
    };
    this.writer = new CanvasWriter({
      documents: ctx.documents,
      conversationId: conversation.id,
      nodeId: assistantNode.id,
      modelRef: rm.ref,
      pathIds: new Set([...turn.pathIds, assistantNode.id]),
      send,
      onCreate: (id) => {
        const cur = store.getConversation(conversation.id);
        if (cur && !cur.openDocuments?.includes(id))
          store.updateConversation(conversation.id, { openDocuments: [...(cur.openDocuments ?? []), id] }, { touch: false });
      },
      onChange: (id, versionId, content) => documentChanged(ctx, id, versionId, content),
      // canvas.auto: ask (M33): new documents are offered in the answer
      offer: providers.config.canvasAsk,
    });
    this.sources = t.sources;
    this.toolSources = this.sources?.results ?? [];
    this.tools = {
      ctx,
      conversation,
      toolDefs: t.toolDefs,
      writer: this.writer,
      send,
      signal: turn.signal,
      pseudo: turn.pseudo,
      attachments: t.attachments,
      sources: this.toolSources,
      retrieval: turn.retrieval ?? undefined,
      libraryScope: turn.libraryScope ?? undefined,
      workspace: turn.workspace ?? undefined,
      // an MCP tool's server may ask this chat's model for an answer (M32)
      sample: sampler({ conversationId: conversation.id, rm: turn.rm, pseudo: turn.pseudo, calls: ctx.calls, writer: this.writer, send, signal: turn.signal }),
      // a tool may ask you for a service's key, which goes to the Keychain (M46)
      askSecret: keyAsker({ writer: this.writer, send, signal: turn.signal }),
      // what the model has seen: web_fetch reads the pages named here without asking (M28)
      seen: () => seenText(this.messages, this.toolSources),
    };
    // agents and goals work in more rounds than a chat answer (M22); a goal can bring its own budget
    const goal = parseGoal(turn.userText);
    this.maxRounds = turn.workspace || goal ? AGENT_MAX_ROUNDS : MAX_TOOL_ROUNDS;
    this.guard = goal ? { ...providers.config.guardrails, budget: { ...providers.config.guardrails.budget, ...goal.budget } } : providers.config.guardrails;
    // a goal (`/goal …`): the model is told to keep working with the tools until it's reached
    this.messages = goal ? [...t.messages, { role: "user", content: goalNote(goal.goal, goal.budget) }] : t.messages;
    // agent providers (Claude Code, Codex) run their own loop: our tools go to them as host tools,
    // and in agent mode their own tool calls show as rows and risky ones are approved here
    const agentProvider = AGENT_PROVIDERS.has(turn.providerType ?? "");
    this.hostTools = agentProvider && t.toolDefs.length ? { defs: t.toolDefs, run: (call: ToolCall) => runToolCall(this.tools, call) } : undefined;
    this.agentRows = new AgentRows(this.tools);
    // with our workspace tools offered, the agent's own file tools are off: what it reads is masked (M30)
    this.agent =
      agentProvider && conversation.agent ? { ...this.agentRows.request(conversation.agent), ...(turn.workspace ? { ownTools: false } : {}) } : undefined;
    this.modelChat = this.ruledChat();
    this.usageBase = {
      conversationId: conversation.id,
      nodeId: assistantNode.id,
      provider: rm.providerId,
      modelRef: rm.ref,
      billing: providers.billingOf(rm.providerId),
      contextWindow: rm.model.contextWindow,
    };
    this.tools.delegate = (task, sig) => this.delegate(task, sig);
    // models without tools ask for a skill by replying LOAD_SKILL: name (DESIGN.md §3.4)
    this.skillByText = !turn.skillsByTool && ctx.skills.enabled(conversation.projectId).length > 0;
    this.replyGuard = new ReplyGuard(providers.config.maxReplyChars);
  }

  /**
   * The model's chat with rules first (they see real values; each shows once per answer; a block ends
   * the answer) and masking after (the request goes out with placeholders, the answer comes back real).
   */
  private ruledChat(): (req: ChatRequest, sig: AbortSignal) => AsyncGenerator<ChatEvent> {
    const { ctx, conversation, rm, pseudo } = this.turn;
    const masked = pseudo ? pseudonymizedChat((r, s) => rm.provider.chat(r, s), pseudo) : (r: ChatRequest, s: AbortSignal) => rm.provider.chat(r, s);
    const self = this;
    return async function* (req, sig) {
      const v = await ctx.hooks.beforeSend({ conversation, providerId: rm.providerId, messages: req.messages });
      for (const f of v.firings) {
        const key = `${f.source}/${f.rule}`;
        if (self.fired.has(key)) continue;
        self.fired.add(key);
        self.writer.parts.push({ type: "rule", firing: f });
      }
      if (v.block) return yield { type: "done", stopReason: "error", error: `Not sent: ${v.block}` };
      yield* masked({ ...req, messages: v.messages }, sig);
    };
  }

  /**
   * A sub-chat (M21): a helper with its own context, the same model and masking, the tools that run
   * without asking (no approvals inside a helper), and a reading budget of its own.
   */
  private delegate(task: Parameters<NonNullable<ToolTurn["delegate"]>>[0], sig: AbortSignal) {
    const { ctx } = this.turn;
    const subDefs = this.t.toolDefs.filter((d) => SUB_TOOLS.has(d.name) && (ctx.providers.config.toolPolicies[d.name] ?? "auto") === "auto");
    const retrieval = this.turn.retrieval;
    const sub: ToolTurn = {
      ...this.tools,
      toolDefs: subDefs,
      writer: { parts: [] } as unknown as ToolTurn["writer"],
      send: async () => undefined,
      delegate: undefined,
      interactive: false,
      seen: () => `${this.tools.seen!()}\n${task}`,
      retrieval: retrieval ? { ...retrieval, budget: { used: 0, limit: retrieval.budget.limit } } : undefined,
    };
    return runSubchat({
      chat: this.modelChat,
      request: this.request,
      task,
      toolDefs: subDefs,
      runTool: async (call) => {
        const out = await runToolCall(sub, call);
        const row = sub.writer.parts.findLast((p) => p.type === "tool_call" && p.call.id === call.id);
        return { ...out, summary: row?.type === "tool_call" ? row.call.summary : undefined };
      },
      signal: sig,
      onUsage: (u) => ctx.store.insertUsage(usageEvent({ ...this.usageBase, kind: "tool_loop" }, u)),
    });
  }

  /** Steering messages sent while this runs, as one note (masked like the rest); they show in the answer. */
  private takeSteer(): string | null {
    const texts = this.turn.inbox?.take() ?? [];
    if (!texts.length) return null;
    for (const text of texts) {
      this.writer.parts.push({ type: "steer", text });
      void this.turn.send({ type: "steered", text });
    }
    this.breakBeforeText = true;
    // documents this answer already wrote: change them rather than writing them again
    const docs = new Map(this.writer.parts.flatMap((p) => (p.type === "document" ? [[p.ref.documentId, p.ref] as const] : [])));
    const docNote = [...docs.values()].map((r) => `"${r.title}" (<edit document="${r.documentId}" base="${r.version}">)`).join(", ");
    const note =
      steerNote(texts) +
      (docNote ? `\n\nYou already wrote these documents in this answer; change them with an edit instead of writing them again: ${docNote}.` : "");
    return this.turn.pseudo ? this.turn.pseudo.pseudonymize(note) : note;
  }

  private async relay(text: string): Promise<void> {
    if (text) await this.turn.send({ type: "text_delta", text });
  }

  async run(): Promise<RoundsResult> {
    const { signal } = this.turn;
    try {
      for (let round = 0; ; round++) {
        const r = await this.callModel(round);
        await this.endEcho(r);
        await this.recordUsage(round, r.usage);
        this.stopReason = r.stop;
        this.error = r.error;
        if (r.held && !this.cut && (await this.answerSkill(round, r))) continue;
        if (r.held) await this.relay(await this.writer.feed(r.text));
        const wantsTools = r.stop === "tool_use" && r.calls.length > 0 && !signal.aborted && !this.finalRound;
        if (!wantsTools) {
          if (!this.cut && this.lateSteer(round, r)) continue;
          if (r.stop === "tool_use") this.stopReason = "end"; // calls in the final round are ignored
          await this.relay(await this.writer.finish());
          await this.turn.send({ type: "done", stopReason: this.stopReason, ...(this.error ? { error: this.error } : {}) });
          break;
        }
        const results = await this.runCalls(r.calls);
        // text after the tool calls starts a new paragraph, not glued to this round's last sentence
        if (r.text.trim()) {
          this.breakBeforeText = true;
          this.saidBefore.push(squashSpace(r.text));
        }
        // steering between rounds rides along with the last tool result (every API accepts that)
        const between = this.takeSteer();
        if (between && results.length) results[results.length - 1] = { ...results.at(-1)!, content: `${results.at(-1)!.content}\n\n${between}` };
        this.messages = [...this.messages, { role: "assistant", content: r.text, toolCalls: r.calls, raw: r.raw }, ...results];
        this.checkLimits(round);
      }
    } catch (err) {
      this.stopReason = signal.aborted ? "aborted" : "error";
      this.error = signal.aborted ? undefined : (err as Error).message;
    }
    if (signal.aborted && this.stopReason !== "end") this.stopReason = "aborted";
    await this.relay(await this.writer.finish()).catch(() => undefined); // stopped mid-document: keep what was written
    // a call still marked running was interrupted
    for (const p of this.writer.parts) if (p.type === "tool_call" && p.call.status === "running") p.call.status = "error";
    return {
      parts: this.writer.parts,
      sources: this.sources,
      thinking: this.thinking,
      usage: this.usage,
      stopReason: this.stopReason,
      error: this.error,
      providerState: this.providerState,
    };
  }

  /**
   * One model call: its stream relayed (text to the chat or the canvas, thinking, searches, agent rows).
   * A reply that keeps repeating itself or runs past the length cap is cut off here, with a note.
   */
  private async callModel(round: number): Promise<Round> {
    const r: Round = {
      calls: [],
      raw: undefined,
      text: "",
      held: this.skillByText && !this.finalRound,
      tags: new ThinkTagFilter(),
      echo: this.saidBefore.length ? "" : null,
      usage: undefined,
      stop: "error",
      error: undefined,
    };
    const req: ChatRequest = {
      ...this.request,
      messages: this.messages,
      nativeWebSearch: this.t.native || undefined,
      tools: this.t.toolDefs.length && !this.hostTools ? this.t.toolDefs : undefined,
      hostTools: this.hostTools,
      agent: this.agent,
      toolChoice: this.finalRound ? "none" : undefined,
      resume: round === 0 ? this.t.resume : this.continueFrom,
      steer: this.steer,
    };
    this.continueFrom = undefined;
    // its own signal, so a cut-off stops the model too (Ollama keeps generating until the request ends)
    const call = new AbortController();
    for await (const ev of this.modelChat(req, AbortSignal.any([this.turn.signal, call.signal]))) {
      await this.onEvent(ev, r);
      if (this.cut) {
        call.abort();
        break;
      }
    }
    if (this.cut) return this.cutOff(r);
    await this.visibleText(r.tags.flush(), r);
    return r;
  }

  /** The round ends where it was cut off: no tool calls, a note on the answer. */
  private cutOff(r: Round): Round {
    const firing = {
      rule: "Runaway reply",
      source: "myllama",
      event: "after_answer",
      action: "block",
      detail: cutNote(this.cut!, this.turn.ctx.providers.config.maxReplyChars),
      conversationId: this.turn.conversation.id,
      at: new Date().toISOString(),
    } as const;
    this.writer.parts.push({ type: "rule", firing });
    return { ...r, calls: [], stop: this.cut === "length" ? "max_tokens" : "end", error: undefined };
  }

  private async onEvent(ev: ChatEvent, r: Round): Promise<void> {
    switch (ev.type) {
      case "provider_state":
        this.providerState = ev.state; // server-side only
        return;
      case "tool_call":
        r.calls.push(ev.call);
        return;
      case "turn_raw":
        r.raw = ev.raw;
        return;
      case "agent_tool":
        return this.turn.send({ type: "tool", call: { ...this.agentRows.row(ev.call) } });
      case "search":
        return this.onSearch(ev);
      case "text_delta":
        return this.onText(ev.text, r);
      case "thinking_delta":
        this.thinking += ev.text;
        this.cut ??= this.replyGuard.add(ev.text, "thinking");
        return this.turn.send(ev);
      case "usage":
        r.usage = ev.usage;
        return;
      case "done":
        r.stop = ev.stopReason;
        r.error = ev.error;
        return;
    }
  }

  /** Native search progress: merged into one sources part and relayed in the same shape as ours. */
  private async onSearch(ev: Extract<ChatEvent, { type: "search" }>): Promise<void> {
    const label = NATIVE_SEARCH_LABEL[this.turn.providerType ?? ""] ?? "web search";
    const sources = (this.sources ??= { type: "sources", query: "", provider: label, results: this.toolSources });
    if (ev.query) sources.query = sources.query ? `${sources.query}; ${ev.query}` : ev.query;
    for (const x of ev.results ?? []) if (!sources.results.some((y) => y.url === x.url)) sources.results.push(x);
    await this.turn.send({
      type: "search",
      status: ev.status,
      query: ev.query ?? sources.query,
      provider: label,
      ...(ev.status === "done" ? { results: sources.results } : {}),
    });
  }

  private onText(text: string, r: Round): Promise<void> {
    return this.visibleText(r.tags.feed(text), r);
  }

  /**
   * Text after a tool round that starts by saying again what an earlier round said (some local models
   * write their whole answer, call a tool, then write it once more): held back while it matches, and
   * let through from where it says something new.
   */
  private echoes(text: string, r: Round): string | null {
    if (r.echo === null) return text;
    r.echo += text;
    const said = squashSpace(r.echo);
    if (!said || this.saidBefore.some((b) => b.startsWith(said))) return null;
    const out = r.echo;
    r.echo = null;
    return out;
  }

  /** A round over: text still held as an echo said nothing new, so it is dropped unless it is too short to tell. */
  private async endEcho(r: Round): Promise<void> {
    const held = r.echo;
    r.echo = null;
    if (held && squashSpace(held).length < ECHO_MIN) await this.visibleText(held, r);
  }

  /** Text without <think> tags: counted by the guard, then relayed (or held back). */
  private async visibleText(text: string, r: Round): Promise<void> {
    if (!text) return;
    this.cut ??= this.replyGuard.add(text, "text");
    const fresh = r.held ? text : this.echoes(text, r);
    if (fresh === null) return;
    text = fresh;
    if (this.breakBeforeText) {
      // what follows a steering message or a tool round starts a new paragraph
      this.breakBeforeText = false;
      text = `\n\n${text}`;
    }
    r.text += text;
    if (r.held) {
      if (mayBeSkillRequest(r.text)) return;
      r.held = false;
      return this.relay(await this.writer.feed(r.text));
    }
    // chat text passes through; <document>/<edit> blocks go to the canvas
    await this.relay(await this.writer.feed(text));
  }

  /** The round's usage recorded; the first model call also calibrates the context meter. */
  private async recordUsage(round: number, u: Usage | undefined): Promise<void> {
    if (!u) return;
    const { store } = this.turn.ctx;
    store.insertUsage(
      usageEvent({ ...this.usageBase, kind: round === 0 ? "chat" : "tool_loop", segments: round === 0 ? this.t.sent.segments : undefined }, u, {
        contextUsedAtSend: u.inputTokens,
      }),
    );
    // calibrate on the context of the first model call (an agent's usage sums all its calls)
    const reported = u.contextTokens === null ? 0 : (u.contextTokens ?? u.inputTokens);
    if (round === 0 && !u.estimated && reported > 0)
      store.recordCalibration(calibrationKey(this.turn.rm.ref, this.turn.agentMode), { heuristic: this.t.sent.heuristic, reported, prev: this.t.sent.prev });
    this.usage = addUsage(this.usage, u);
    await this.turn.send({ type: "usage", usage: this.usage });
  }

  /** A LOAD_SKILL / READ_SKILL_FILE reply: send what was asked for and let the model carry on. */
  private async answerSkill(round: number, r: Round): Promise<boolean> {
    const { ctx, conversation, signal } = this.turn;
    const skill = !signal.aborted && !r.error ? answerSkillRequest(r.text, ctx.skills, conversation.projectId, round, this.answeredSkills) : null;
    if (!skill) return false;
    this.writer.parts.push({ type: "tool_call", call: skill.record });
    await this.turn.send({ type: "tool", call: { ...skill.record } });
    if (skill.loaded) ctx.store.skillUsed(skill.loaded);
    this.messages = [...this.messages, { role: "assistant", content: r.text.trim() }, { role: "user", content: skill.reply }];
    if (round + 1 >= this.maxRounds) this.finalRound = true;
    return true;
  }

  /** A steering message that came in while the model finished: the answer goes on with it. */
  private lateSteer(round: number, r: Round): boolean {
    const late = !this.turn.signal.aborted && !r.error && round + 1 < this.maxRounds + 4 ? this.takeSteer() : null;
    if (!late) return false;
    this.messages = [...this.messages, { role: "assistant", content: r.text }, { role: "user", content: late }];
    this.continueFrom = this.providerState; // agents continue their own session
    this.finalRound = false;
    return true;
  }

  /** Run the calls in order, each approved by its policy; search results become the answer's sources. */
  private async runCalls(calls: ToolCall[]): Promise<ChatMessage[]> {
    const results: ChatMessage[] = [];
    for (const call of calls) {
      const out = await runToolCall(this.tools, call);
      results.push({ role: "tool", toolCallId: call.id, toolName: call.name, content: out.content });
    }
    if (this.toolSources.length) await this.toolSourcesFound(calls);
    return results;
  }

  /** web_search / library_search / graph tool results become this answer's sources (for citation chips). */
  private async toolSourcesFound(calls: ToolCall[]): Promise<void> {
    const sources = (this.sources ??= { type: "sources", query: "", provider: "", results: this.toolSources });
    const used = new Set(this.writer.parts.flatMap((p) => (p.type === "tool_call" ? [p.call.name] : [])));
    // the knowledge graph's tools (M15) cite library files too
    const lib = used.has("library_search") || used.has("graph_search") || used.has("graph_neighbors");
    const web = used.has("web_search") || used.has("web_fetch");
    const base = lib && web ? "Library + web search" : lib ? "Library" : sources.provider || "web search (tool)";
    // keep saying the knowledge graph part (M42) gave sources too
    sources.provider = /knowledge graph/i.test(sources.provider ?? "") && !/knowledge graph/i.test(base) ? `${base} + knowledge graph` : base;
    const queries = calls
      .filter((c) => c.name === "web_search" || c.name === "library_search" || c.name === "graph_search")
      .map((c) => String(c.arguments.query ?? ""));
    if (queries.length) sources.query = [sources.query, ...queries].filter(Boolean).join("; ");
    await this.turn.send({ type: "search", status: "done", query: sources.query, provider: sources.provider, results: this.toolSources });
  }

  /** Past the answer's budget (M22) or out of rounds: one last turn that answers from what it has. */
  private checkLimits(round: number): void {
    const { providers } = this.turn.ctx;
    const pricing = providers.pricing(this.turn.rm.ref);
    const u = this.usage;
    const over =
      !this.finalRound && u
        ? overBudget(this.guard, { tokens: u.inputTokens + u.outputTokens, ms: Date.now() - this.started, usd: pricing ? costOf(pricing, u) : 0 })
        : null;
    if (over) {
      this.finalRound = true;
      this.writer.parts.push({
        type: "rule",
        firing: {
          rule: "Budget",
          source: "config.yaml guardrails",
          event: "before_tool",
          action: "block",
          detail: `Stopped working: ${over}`,
          conversationId: this.turn.conversation.id,
          at: new Date().toISOString(),
        },
      });
      this.messages = [
        ...this.messages,
        {
          role: "user",
          content: `Stop here: the budget for this answer is used up (${over}). Answer now from what you have, without calling tools, and say what's left to do.`,
        },
      ];
    } else if (round + 1 >= this.maxRounds) {
      this.finalRound = true;
      this.messages = [
        ...this.messages,
        {
          role: "user",
          content:
            "You have used all the tool calls available for this answer. Answer now from the results above, without calling tools; say what you couldn't find.",
        },
      ];
    }
  }
}

/** The text of a chat's messages and sources, to find the URLs it named. */
function seenText(messages: ChatMessage[], sources: WebSource[]): string {
  const parts: string[] = [];
  for (const m of messages) parts.push(typeof m.content === "string" ? m.content : JSON.stringify(m.content));
  for (const s of sources) parts.push(s.url);
  return parts.join("\n");
}

// The hook bus (ARCH.md §2): the points where features step into a chat turn, in one place.
// Masking answers `privacy`, memory adds to `context` and `offer_tools`; rules and guardrails (M18,
// M22) will use `before_tool` and the others. Hooks run in priority order (lower first), then in the
// order features registered them.
import type { ChatMessage, ChatSearchExtra, ContentPart, Conversation, RuleFiring, ToolCall, ToolDef, WebSource } from "@myllama/core";
import type { BuiltIn } from "@myllama/tools/tools";
import type { NameMap, PrivacyConv, PrivacyParts } from "@myllama/privacy/pseudonyms";

export interface ContextScope {
  projectId: string | null;
  conversationId: string | null;
  /** this turn's user text (the draft in the meter), for features that pick what to add by it */
  query?: string | null;
  /** the meter's preview of the next send, not a send: nothing should count as read */
  preview?: boolean;
  /** the chat's Library switch is on (it searches the library this turn) */
  library?: boolean;
  /** the turn's model runs online (facts marked local stay out, M45) */
  online?: boolean;
}

/** Facts a feature adds for the model to cite (an integration's events, another project's graph, M45). */
export interface FactsPart {
  /** what they are, as the heading the model sees ("Calendar") */
  title: string;
  /** one line per fact, citing its source as [[g1]], [[g2]]… numbered within this part */
  text: string;
  items: Array<{ label: string; tokens: number; file?: string }>;
  sources: WebSource[];
  /** what it is about, for the answer's details */
  entities?: string[];
  /** never sent to an online model (the integration's privacy rule): left out, and said so */
  local?: boolean;
}

/** What a feature adds to the prompt (the context service places each part where it belongs). */
export interface ContextContribution {
  memory?: { text: string; items: Array<{ label: string; tokens: number; file: string }> } | null;
  /** chosen for this turn (agent memory): placed after the stable prefix, so prompt caching survives */
  recalled?: { text: string; items: Array<{ label: string; tokens: number; file?: string }> } | null;
  /** document types a feature adds to the canvas, described for the model (appended to the canvas instructions) */
  canvasTypes?: string | null;
  /** what the knowledge graph knows about the things this turn's message names; placed with the sources */
  graph?: {
    text: string;
    items: Array<{ label: string; tokens: number; file?: string }>;
    /** where the entities were found, cited in the text as [[g1]], [[g2]]… (numbered after the turn's other sources) */
    sources?: WebSource[];
    /** the entities, for the answer's details */
    entities?: string[];
  } | null;
  /** more facts to cite, from integrations and read projects (M45): added after the graph part, numbered on */
  facts?: FactsPart[];
  /** parts kept from an online model by their privacy rule (named in the answer's report) */
  withheld?: string[];
  /** instructions for this project's chats (the assistant's strict answers, M45), placed with the system prompt */
  instructions?: string | null;
}

export interface HookMap {
  /** before a request goes to a provider: the map that hides names and identifiers from it (first answer wins) */
  privacy: (s: { conv: PrivacyConv; providerId: string }) => NameMap | null;
  /** the same for a job that stored which parts it hides (deep research) */
  privacy_parts: (s: { parts: PrivacyParts; conversationId: string | null }) => NameMap | null;
  /** while the context is assembled: parts of the prompt */
  context: (s: ContextScope) => ContextContribution | null;
  /** other names for what a library search asks about (the knowledge graph's aliases): added to the search */
  expand_query: (s: { query: string }) => string[];
  /**
   * which built-in tools a turn offers (add or remove names); `text` is the user's message and `web`
   * whether web search is on (API learning, M46)
   */
  offer_tools: (s: { projectId: string | null; want: Set<string>; text?: string; web?: boolean }) => void;
  /** before a request goes to the model: block it, or change its messages */
  before_send: (s: { conversation: Conversation; providerId: string; messages: ChatMessage[] }) => Promise<SendVerdict | void> | SendVerdict | void;
  /** before a tool runs: block it with a reason the model sees, make it ask first, or change its arguments */
  before_tool: (s: { conversation: Conversation; call: ToolCall }) => Promise<ToolVerdict | void> | ToolVerdict | void;
  /** after a tool ran: change or replace what the model gets back */
  after_tool: (s: { conversation: Conversation; call: ToolCall; content: string; isError?: boolean }) => Promise<ResultVerdict | void> | ResultVerdict | void;
  /** an answer is done, before it's saved: notes to add to it */
  /** after an answer, before it is saved: notes (rules) and parts to add to it (the assistant's report, M45); `parts` is the answer so far, sources included */
  after_answer: (s: { conversation: Conversation; nodeId: string; text: string; parts?: ContentPart[] }) => Promise<AfterAnswer | void> | AfterAnswer | void;
  /** tools a feature offers that change while running (API tools): their definitions for the selection */
  extra_tools: (s: { want: Set<string> }) => ToolDef[];
  /** …and the tool behind one of those names */
  tool_impl: (s: { name: string }) => BuiltIn | undefined;
  /** chat search: hits a feature finds for the FTS query outside the messages (the notes extension's highlights) */
  chat_search: (s: { match: string }) => ChatSearchExtra[];
  /** before older turns are summarized */
  before_compact: (s: { conversationId: string }) => Promise<void> | void;
  /** a chat was deleted (or hidden, when branches still use its messages): what only it supported can go */
  conversation_deleted: (s: { conversationId: string; projectId: string | null }) => Promise<void> | void;
}

export type HookName = keyof HookMap;

/** What a before_send hook decided (firings are shown in the answer). */
export interface SendVerdict {
  block?: string;
  messages?: ChatMessage[];
  firings?: RuleFiring[];
}
/** What an after_answer hook adds to the answer. */
export interface AfterAnswer {
  firings?: RuleFiring[];
  parts?: ContentPart[];
}
export interface ToolVerdict {
  block?: string;
  /** ask before running, even if the tool runs without asking */
  ask?: string;
  /** with ask: a second yes that stops the asking ("Always for this API"), and what it does then */
  always?: { label: string; allow: () => void };
  arguments?: Record<string, unknown>;
  firings?: RuleFiring[];
}
export interface ResultVerdict {
  content?: string;
  isError?: boolean;
  firings?: RuleFiring[];
}

interface Entry<K extends HookName> {
  fn: HookMap[K];
  feature: string;
  priority: number;
}

export class HookBus {
  private hooks: { [K in HookName]?: Array<Entry<K>> } = {};
  /** features turned off while running: their hooks stay registered but don't run */
  private off = new Set<string>();

  setOff(features: Iterable<string>): void {
    this.off = new Set(features);
  }

  on<K extends HookName>(name: K, fn: HookMap[K], opts: { feature?: string; priority?: number } = {}): () => void {
    const list = (this.hooks[name] ??= []) as Array<Entry<K>>;
    const e: Entry<K> = { fn, feature: opts.feature ?? "core", priority: opts.priority ?? 100 };
    // stable: equal priorities keep the order they were added in
    const at = list.findIndex((x) => x.priority > e.priority);
    if (at < 0) list.push(e);
    else list.splice(at, 0, e);
    return () => {
      const i = list.indexOf(e);
      if (i >= 0) list.splice(i, 1);
    };
  }

  private list<K extends HookName>(name: K): Array<Entry<K>> {
    const all = (this.hooks[name] ?? []) as Array<Entry<K>>;
    return this.off.size ? all.filter((e) => !this.off.has(e.feature)) : all;
  }

  /** The first non-null answer (privacy). */
  first<K extends "privacy" | "privacy_parts">(name: K, arg: Parameters<HookMap[K]>[0]): NameMap | null {
    for (const e of this.list(name)) {
      const r = (e.fn as (a: typeof arg) => NameMap | null)(arg);
      if (r) return r;
    }
    return null;
  }

  /** Every answer, merged in order (context); canvas types from several features are joined. */
  collect(name: "context", arg: ContextScope): ContextContribution {
    const out: ContextContribution = {};
    for (const e of this.list(name)) {
      const r = e.fn(arg) ?? {};
      const types = [out.canvasTypes, r.canvasTypes].filter(Boolean).join("\n\n") || null;
      // facts and instructions add up across features; the rest is one feature's each
      const facts = [...(out.facts ?? []), ...(r.facts ?? [])];
      const withheld = [...(out.withheld ?? []), ...(r.withheld ?? [])];
      const instructions = [out.instructions, r.instructions].filter(Boolean).join("\n\n") || null;
      Object.assign(out, r, { canvasTypes: types, facts, withheld, instructions });
    }
    return out;
  }

  /** Other names for a library search, from every feature that knows some, without repeats. */
  expandQuery(query: string): string[] {
    const out = new Set<string>();
    for (const e of this.list("expand_query")) {
      try {
        for (const t of e.fn({ query }) ?? []) if (t.trim()) out.add(t.trim());
      } catch {
        /* a broken expander leaves the search as it was */
      }
    }
    return [...out].slice(0, 12);
  }

  /** Chat search hits from every feature (a failing one adds nothing). */
  chatSearch(match: string): ChatSearchExtra[] {
    return this.list("chat_search").flatMap((e) => {
      try {
        return e.fn({ match }) ?? [];
      } catch {
        return [];
      }
    });
  }

  /** Tool definitions features add for this selection. */
  extraTools(want: Set<string>): ToolDef[] {
    return this.list("extra_tools").flatMap((e) => e.fn({ want }));
  }

  /** The tool a feature has under this name. */
  toolImpl(name: string): BuiltIn | undefined {
    for (const e of this.list("tool_impl")) {
      const t = e.fn({ name });
      if (t) return t;
    }
    return undefined;
  }

  /** Run each in order, for its effect (offer_tools). */
  each(name: "offer_tools", arg: Parameters<HookMap["offer_tools"]>[0]): void {
    for (const e of this.list(name)) e.fn(arg);
  }

  /** before_send: each hook sees the messages the one before it left; the first block stops. A failing hook doesn't stop the turn. */
  async beforeSend(arg: Parameters<HookMap["before_send"]>[0]): Promise<Required<Pick<SendVerdict, "messages" | "firings">> & { block?: string }> {
    let messages = arg.messages;
    const firings: RuleFiring[] = [];
    for (const e of this.list("before_send")) {
      try {
        const r = await e.fn({ ...arg, messages });
        if (!r) continue;
        firings.push(...(r.firings ?? []));
        if (r.block) return { block: r.block, messages, firings };
        if (r.messages) messages = r.messages;
      } catch (err) {
        console.warn(`[hooks] before_send (${e.feature}): ${(err as Error).message}`);
      }
    }
    return { messages, firings };
  }

  /** before_tool: arguments pass from hook to hook; the first block stops; any "ask" makes the call ask. */
  async gate(
    name: "before_tool",
    arg: Parameters<HookMap["before_tool"]>[0],
  ): Promise<{ block?: string; ask?: string; always?: ToolVerdict["always"]; arguments: Record<string, unknown>; firings: RuleFiring[]; feature?: string }> {
    let args = arg.call.arguments;
    let ask: string | undefined;
    let always: ToolVerdict["always"];
    const firings: RuleFiring[] = [];
    for (const e of this.list(name)) {
      try {
        const r = await e.fn({ ...arg, call: { ...arg.call, arguments: args } });
        if (!r) continue;
        firings.push(...(r.firings ?? []));
        if (r.block) return { block: r.block, arguments: args, firings, feature: e.feature };
        if (r.ask && !ask) {
          ask = r.ask;
          always = r.always;
        }
        if (r.arguments) args = r.arguments;
      } catch (err) {
        console.warn(`[hooks] before_tool (${e.feature}): ${(err as Error).message}`);
      }
    }
    return { ask, always, arguments: args, firings };
  }

  /** after_tool: the result passes from hook to hook. */
  async afterTool(arg: Parameters<HookMap["after_tool"]>[0]): Promise<{ content: string; isError?: boolean; firings: RuleFiring[] }> {
    let { content, isError } = arg;
    const firings: RuleFiring[] = [];
    for (const e of this.list("after_tool")) {
      try {
        const r = await e.fn({ ...arg, content, isError });
        if (!r) continue;
        firings.push(...(r.firings ?? []));
        if (r.content !== undefined) content = r.content;
        if (r.isError !== undefined) isError = r.isError;
      } catch (err) {
        console.warn(`[hooks] after_tool (${e.feature}): ${(err as Error).message}`);
      }
    }
    return { content, isError, firings };
  }

  /** after_answer: notes and parts from every hook. */
  async afterAnswer(arg: Parameters<HookMap["after_answer"]>[0]): Promise<{ firings: RuleFiring[]; parts: ContentPart[] }> {
    const out: { firings: RuleFiring[]; parts: ContentPart[] } = { firings: [], parts: [] };
    for (const e of this.list("after_answer")) {
      try {
        const r = await e.fn(arg);
        out.firings.push(...(r?.firings ?? []));
        out.parts.push(...(r?.parts ?? []));
      } catch (err) {
        console.warn(`[hooks] after_answer (${e.feature}): ${(err as Error).message}`);
      }
    }
    return out;
  }

  /** Run each in order, awaiting, for its effect (before_compact, conversation_deleted). Failures are logged, not thrown. */
  async emit<N extends "before_compact" | "conversation_deleted">(name: N, arg: Parameters<HookMap[N]>[0]): Promise<void> {
    for (const e of this.list(name)) {
      try {
        await (e.fn as (a: Parameters<HookMap[N]>[0]) => Promise<void> | void)(arg);
      } catch (err) {
        console.warn(`[hooks] ${name} (${e.feature}): ${(err as Error).message}`);
      }
    }
  }

  /** Who hooks into what (for the Services/Features view). */
  describe(): Array<{ hook: HookName; features: string[] }> {
    return (Object.keys(this.hooks) as HookName[]).map((hook) => ({ hook, features: this.list(hook).map((e) => e.feature) })).filter((h) => h.features.length);
  }
}

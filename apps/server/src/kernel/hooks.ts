// The hook bus (DESIGN.md §10.2): the points where features step into a chat turn, in one place.
// Masking answers `privacy`, memory adds to `context` and `offer_tools`; rules and guardrails (M18,
// M22) will use `before_tool` and the others. Hooks run in priority order (lower first), then in the
// order features registered them.
import type { Conversation, ToolCall } from "@myllama/core";
import type { NameMap, PrivacyConv, PrivacyParts } from "../pseudonyms.ts";

export interface ContextScope {
  projectId: string | null;
  conversationId: string | null;
}

/** What a feature adds to the prompt (the context service places each part where it belongs). */
export interface ContextContribution {
  memory?: { text: string; items: Array<{ label: string; tokens: number; file: string }> } | null;
}

export interface HookMap {
  /** before a request goes to a provider: the map that hides names and identifiers from it (first answer wins) */
  privacy: (s: { conv: PrivacyConv; providerId: string }) => NameMap | null;
  /** the same for a job that stored which parts it hides (deep research) */
  privacy_parts: (s: { parts: PrivacyParts; conversationId: string | null }) => NameMap | null;
  /** while the context is assembled: parts of the prompt */
  context: (s: ContextScope) => ContextContribution | null;
  /** which built-in tools a turn offers (add or remove names) */
  offer_tools: (s: { projectId: string | null; want: Set<string> }) => void;
  /** before a tool runs: block it with a reason the model sees */
  before_tool: (s: { conversation: Conversation; call: ToolCall }) => Promise<{ block: string } | void> | { block: string } | void;
  /** after a tool ran */
  after_tool: (s: { conversation: Conversation; call: ToolCall; content: string; isError?: boolean }) => Promise<void> | void;
  /** an answer is finished (saved) */
  after_answer: (s: { conversation: Conversation; nodeId: string }) => Promise<void> | void;
  /** before older turns are summarized */
  before_compact: (s: { conversationId: string }) => Promise<void> | void;
}

export type HookName = keyof HookMap;

interface Entry<K extends HookName> {
  fn: HookMap[K];
  feature: string;
  priority: number;
}

export class HookBus {
  private hooks: { [K in HookName]?: Array<Entry<K>> } = {};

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
    return (this.hooks[name] ?? []) as Array<Entry<K>>;
  }

  /** The first non-null answer (privacy). */
  first<K extends "privacy" | "privacy_parts">(name: K, arg: Parameters<HookMap[K]>[0]): NameMap | null {
    for (const e of this.list(name)) {
      const r = (e.fn as (a: typeof arg) => NameMap | null)(arg);
      if (r) return r;
    }
    return null;
  }

  /** Every answer, merged in order (context). */
  collect(name: "context", arg: ContextScope): ContextContribution {
    const out: ContextContribution = {};
    for (const e of this.list(name)) Object.assign(out, e.fn(arg) ?? {});
    return out;
  }

  /** Run each in order, for its effect (offer_tools). */
  each(name: "offer_tools", arg: Parameters<HookMap["offer_tools"]>[0]): void {
    for (const e of this.list(name)) e.fn(arg);
  }

  /** Run each in order, awaiting; the first block stops the call (before_tool). A failing hook doesn't stop the turn. */
  async gate(name: "before_tool", arg: Parameters<HookMap["before_tool"]>[0]): Promise<{ block: string; feature: string } | null> {
    for (const e of this.list(name)) {
      try {
        const r = await e.fn(arg);
        if (r && typeof r.block === "string") return { block: r.block, feature: e.feature };
      } catch (err) {
        console.warn(`[hooks] before_tool (${e.feature}): ${(err as Error).message}`);
      }
    }
    return null;
  }

  /** Run each in order, awaiting, for its effect (after_tool, after_answer, before_compact). Failures are logged, not thrown. */
  async emit<K extends "after_tool" | "after_answer" | "before_compact">(name: K, arg: Parameters<HookMap[K]>[0]): Promise<void> {
    for (const e of this.list(name)) {
      try {
        await (e.fn as (a: typeof arg) => Promise<void> | void)(arg);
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

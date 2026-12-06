import { describe, expect, it } from "vitest";
import type { BudgetStatus, ChatEvent, ChatRequest, UsageEvent } from "@myllama/core";
import { BudgetBlocked, ModelFailed } from "@myllama/extension-api/server";
import type { HookBus } from "@myllama/kernel/hooks";
import { MemoryRegistry } from "@myllama/privacy/masking";
import { NameMap } from "@myllama/privacy/pseudonyms";
import { budgetBlock, modelCalls } from "./modelCalls.ts";
import type { Providers } from "./providers.ts";

/** A provider that answers each request with `reply` and reports usage; what it was sent is kept. */
function setup(o: { billing?: "api" | "local" | "subscription"; reply?: ChatEvent[]; budgets?: BudgetStatus[]; names?: NameMap | null } = {}) {
  const sent: ChatRequest[] = [];
  const usage: Array<Omit<UsageEvent, "id" | "ts">> = [];
  const asked: unknown[] = [];
  const reply = o.reply ?? [
    { type: "text_delta", text: "Hello Anna" },
    { type: "usage", usage: { inputTokens: 10, outputTokens: 2 } },
    { type: "done", stopReason: "end" },
  ];
  const provider = {
    chat: async function* (r: ChatRequest): AsyncGenerator<ChatEvent> {
      sent.push(r);
      yield* reply as ChatEvent[];
    },
  };
  const providers = {
    get: () => provider,
    model: async (ref: string) => ({ ref, provider: "p", model: "m", capabilities: { chat: true }, contextWindow: 8000 }),
    billingOf: () => o.billing ?? "api",
    override: () => ({ numCtx: 4096, temperature: 0.7 }),
    typeOf: () => "openai",
    config: { maxOutputTokens: 1000 },
  } as unknown as Providers;
  const hooks = {
    first: (_n: string, a: { conv: unknown }) => {
      asked.push(a.conv);
      return o.names ?? null;
    },
  } as unknown as HookBus;
  const calls = modelCalls({ providers, store: { insertUsage: (e) => usage.push(e) }, hooks, budgets: () => o.budgets ?? [] });
  return { calls, sent, usage, asked };
}

const spent = (b: Partial<BudgetStatus>): BudgetStatus =>
  ({ scope: "total", period: "day", limitUsd: 5, spentUsd: 6, exceeded: true, id: undefined, ...b }) as BudgetStatus;

describe("model calls", () => {
  it("fill in the model's options and record the usage with the chat (its project is looked up when counted)", async () => {
    const { calls, sent, usage } = setup();
    const text = await calls.ask("p:m", [{ role: "user", content: "Hi" }], {
      kind: "template",
      conversation: { id: "c1", projectId: "deal" },
      nodeId: "n1",
      temperature: 0,
    });
    expect(text).toBe("Hello Anna");
    expect(sent[0]).toMatchObject({ model: "m", options: { numCtx: 4096, temperature: 0, maxOutputTokens: undefined } });
    expect(usage).toEqual([
      expect.objectContaining({
        kind: "template",
        provider: "p",
        modelRef: "p:m",
        conversationId: "c1",
        nodeId: "n1",
        projectId: null,
        inputTokens: 10,
        billing: "api",
      }),
    ]);
  });

  it("record a call outside a chat with its project", async () => {
    const { calls, usage } = setup();
    await calls.ask("p:m", [], { kind: "template", projectId: "deal" });
    expect(usage[0]).toMatchObject({ conversationId: null, projectId: "deal" });
  });

  it("take a model the reply already resolved, and what its first call sent", async () => {
    const { calls, sent, usage } = setup();
    const provider = {
      chat: async function* (): AsyncGenerator<ChatEvent> {
        yield { type: "usage", usage: { inputTokens: 5, outputTokens: 1 } };
        yield { type: "done", stopReason: "end" };
      },
    };
    const rm = { ref: "q:x", providerId: "q", modelId: "x", provider, model: { contextWindow: 4000 } } as never;
    for await (const _ of calls.stream(rm, { messages: [] }, { kind: "chat", conversation: { id: "c1" }, segments: { system: 3 } as never, budget: false })) {
      // drain
    }
    expect(sent).toEqual([]);
    expect(usage[0]).toMatchObject({ kind: "chat", provider: "q", modelRef: "q:x", contextWindow: 4000, segments: { system: 3 } });
  });

  it("mask an online model's text as the chat or project says, and never a local one's", async () => {
    const names = new NameMap(
      [{ name: "Anna", aliases: [], kind: "person", placeholder: "PERSON_1" }],
      { rules: [], registry: new MemoryRegistry() },
      { names: true, mask: false },
    );
    const online = setup({
      names,
      reply: [
        { type: "text_delta", text: "Hello [PERSON_1]" },
        { type: "done", stopReason: "end" },
      ],
    });
    const text = await online.calls.ask("p:m", [{ role: "user", content: "Write to Anna" }], { kind: "research", projectId: "deal" });
    expect(online.asked).toEqual([{ projectId: "deal" }]);
    expect(JSON.stringify(online.sent[0]!.messages)).not.toContain("Anna");
    expect(text).toBe("Hello Anna");

    const local = setup({ billing: "local", names });
    await local.calls.ask("p:m", [{ role: "user", content: "Hi" }], { kind: "memory" });
    expect(local.asked).toEqual([]);

    // the caller's own map wins (null: the real text)
    const own = setup({ names });
    await own.calls.ask("p:m", [{ role: "user", content: "Hi" }], { kind: "memory", privacy: null });
    expect(own.asked).toEqual([]);
  });

  it("stop at a used-up budget for API models unless told not to", async () => {
    const budgets = [spent({ scope: "project", id: "deal" })];
    const { calls, sent } = setup({ budgets });
    await expect(calls.ask("p:m", [], { kind: "template", projectId: "deal" })).rejects.toBeInstanceOf(BudgetBlocked);
    expect(sent).toHaveLength(0);
    // another project's budget doesn't apply; a call that is part of a chat only warns
    await calls.ask("p:m", [], { kind: "template", projectId: "other" });
    await calls.ask("p:m", [], { kind: "compaction", projectId: "deal", budget: false });
    expect(sent).toHaveLength(2);
    // subscriptions and local models cost nothing per call
    await setup({ billing: "subscription", budgets }).calls.ask("p:m", [], { kind: "template", projectId: "deal" });
  });

  it("fail when the model fails or declines without text", async () => {
    const declined = setup({ reply: [{ type: "done", stopReason: "refusal" }] });
    await expect(declined.calls.ask("p:m", [], { kind: "editor" })).rejects.toBeInstanceOf(ModelFailed);
    const partial = setup({
      reply: [
        { type: "text_delta", text: "Part" },
        { type: "done", stopReason: "error", error: "cut off" },
      ],
    });
    expect(await partial.calls.ask("p:m", [], { kind: "editor" })).toBe("Part");
  });

  it("name the budget that blocks", () => {
    expect(budgetBlock([spent({ scope: "provider", id: "anthropic", period: "month", limitUsd: 20 })], "anthropic", null)).toBe(
      "the monthly anthropic budget ($20) is used up",
    );
    expect(budgetBlock([spent({ scope: "provider", id: "anthropic" })], "openai", null)).toBeNull();
    expect(budgetBlock([spent({ exceeded: false })], "openai", null)).toBeNull();
  });
});

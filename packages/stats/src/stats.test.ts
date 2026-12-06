import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { UsageEvent } from "@myllama/core";
import { Store } from "@myllama/store/db";
import { builtInPricing, costOf } from "./pricing.ts";
import { Stats, toCsv } from "./stats.ts";

describe("pricing", () => {
  it("prices Claude models by id, with cache rates and long-prompt tiers", () => {
    const opus = builtInPricing("anthropic", "claude-opus-5-5")!;
    // 1M plain input at $4, 100k cache reads at $0.20, 100k output at $20
    expect(costOf(opus, { inputTokens: 1_100_000, cacheReadTokens: 100_000, outputTokens: 100_000 })).toBeCloseTo(4 + 0.02 + 2, 6);
    const haiku = builtInPricing("anthropic", "claude-haiku-5-5-20261001")!;
    expect(costOf(haiku, { inputTokens: 50_000, outputTokens: 1000 })).toBeCloseTo(0.005 + 0.0005, 6);
    expect(costOf(haiku, { inputTokens: 200_000, outputTokens: 1000 })).toBeCloseTo(0.1 + 0.0025, 6); // above 100K
    // defaults: reads 10%, writes 125% of input
    expect(
      costOf({ inputPerMTok: 10, outputPerMTok: 0, source: "models.yaml" }, { inputTokens: 300, cacheReadTokens: 100, cacheWriteTokens: 100, outputTokens: 0 }),
    ).toBeCloseTo((100 * 10 + 100 * 1 + 100 * 12.5) / 1e6, 9);
    expect(builtInPricing("openai", "gpt-x")).toBeNull();
    expect(builtInPricing("anthropic", "claude-unknown")).toBeNull();
  });
});

describe("Stats", () => {
  const setup = () => {
    const store = new Store(join(mkdtempSync(join(tmpdir(), "myllama-stats-")), "t.db"));
    store.pricer = (e) => (e.modelRef === "anthropic:claude-opus-5-5" ? costOf(builtInPricing("anthropic", "claude-opus-5-5")!, e) : null);
    const conv = store.createConversation("c", { projectId: "trip" });
    const ev = (o: Partial<Omit<UsageEvent, "id" | "ts">>) =>
      store.insertUsage({
        provider: "anthropic",
        modelRef: "anthropic:claude-opus-5-5",
        kind: "chat",
        billing: "api",
        inputTokens: 1000,
        outputTokens: 100,
        estimated: false,
        conversationId: conv.id,
        ...o,
      });
    return { store, stats: new Stats(store.db), conv, ev };
  };

  it("totals, groups and prices calls; snapshots the price into each row", () => {
    const { stats, ev, store } = setup();
    ev({ nodeId: "a1", cacheReadTokens: 500 });
    ev({ nodeId: "a1", kind: "citation_check" });
    ev({ provider: "ollama", modelRef: "ollama:m", billing: "local", nodeId: "a2", outputTokensPerSec: 50, ttftMs: 200, contextUsedAtSend: 1000 });
    ev({ provider: "ollama", modelRef: "ollama:m", billing: "local", nodeId: "a3", outputTokensPerSec: 30, ttftMs: 400, contextUsedAtSend: 9000 });
    ev({ provider: "openai", modelRef: "openai:x", nodeId: "a4" }); // no price known
    const o = stats.overview({});
    expect(o.totals.calls).toBe(5);
    expect(o.totals.unpricedCalls).toBe(1);
    // 500 plain + 500 cached input + 100 output, then 1000 input + 100 output, at $4 / $0.20 / $20
    expect(o.totals.costUsd).toBeCloseTo((500 * 4 + 500 * 0.2 + 100 * 20 + 1000 * 4 + 100 * 20) / 1e6, 6);
    expect(o.byProvider.map((p) => p.provider)).toContain("ollama");
    expect(o.topProjects).toEqual([{ projectId: "trip", tokens: 5500, costUsd: expect.any(Number), calls: 5 }]);
    const local = o.localPerf.find((l) => l.modelRef === "ollama:m")!;
    expect(local.medianTps).toBe(40);
    expect(local.buckets.find((b) => b.label === "8k–32k")!.medianTtftMs).toBe(400);
    expect(stats.overview({ kind: "citation_check" }).totals.calls).toBe(1);
    expect(stats.overview({ project: "trip", billing: "local" }).totals.calls).toBe(2);
    // per answer: every call behind it
    const c = stats.conversation(store.listConversations()[0]!.id, ["u1", "a1"], ["u1", "a1", "a2", "a3", "a4"], []);
    expect(c.path.calls).toBe(2);
    expect(c.all.calls).toBe(5);
    expect(c.perNode.a1).toMatchObject({ calls: 2, kinds: { chat: 1, citation_check: 1 } });
    expect(toCsv(stats.events({})).split("\n")[0]).toContain("inputTokens");
  });

  it("checks budgets for today and this month", () => {
    const { stats, ev } = setup();
    ev({ outputTokens: 100_000 }); // $2 output + $0.004 input
    const [day, month, other] = stats.budgets([
      { scope: "total", period: "day", limitUsd: 1 },
      { scope: "provider", id: "anthropic", period: "month", limitUsd: 10 },
      { scope: "project", id: "elsewhere", period: "day", limitUsd: 1 },
    ]);
    expect(day!.exceeded).toBe(true);
    expect(month!.spentUsd).toBeCloseTo(2.004, 6);
    expect(month!.exceeded).toBe(false);
    expect(other!.spentUsd).toBe(0);
  });
});

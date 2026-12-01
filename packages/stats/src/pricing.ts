// Prices per million tokens (DESIGN.md §11.6). Built-in list prices for Claude API models (Nov 2026);
// any model can be priced or re-priced in models.yaml (`overrides.<ref>.pricing`). Costs are computed
// when a call is recorded and stored with it, so later price changes don't rewrite history.
// Subscription and local calls have no per-token cost.
import type { UsageEvent } from "@myllama/core";

export interface Pricing {
  inputPerMTok: number;
  outputPerMTok: number;
  /** cache hits; default 10% of input */
  cacheReadPerMTok?: number;
  /** cache writes (5-minute TTL); default 125% of input */
  cacheWritePerMTok?: number;
  /** a higher tier for long prompts (e.g. Haiku 5.5 above 100K input tokens) */
  above?: { inputTokens: number; inputPerMTok: number; outputPerMTok: number };
  /** where the price came from */
  source: "built-in" | "models.yaml";
}

type Row = [RegExp, Omit<Pricing, "source">];

/** Anthropic list prices (claude.com/pricing, Nov 2026). Matched against the model id. */
const CLAUDE: Row[] = [
  [/^claude-(fable|mythos)-5-2/, { inputPerMTok: 8, outputPerMTok: 40, cacheReadPerMTok: 0.2, cacheWritePerMTok: 10 }],
  [/^claude-(fable|mythos)-5-1/, { inputPerMTok: 10, outputPerMTok: 50, cacheReadPerMTok: 0.25, cacheWritePerMTok: 12.5 }],
  [/^claude-(fable|mythos)-5(?!-\d)/, { inputPerMTok: 10, outputPerMTok: 50, cacheReadPerMTok: 1, cacheWritePerMTok: 12.5 }],
  [/^claude-opus-5-5/, { inputPerMTok: 4, outputPerMTok: 20, cacheReadPerMTok: 0.2, cacheWritePerMTok: 5 }],
  [/^claude-opus-5(?!-\d)/, { inputPerMTok: 5, outputPerMTok: 25 }],
  [/^claude-opus-4-[5-8]/, { inputPerMTok: 5, outputPerMTok: 25 }],
  [/^claude-sonnet-5-5/, { inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: 0.1, cacheWritePerMTok: 2.5 }],
  [/^claude-sonnet-5(?!-\d)/, { inputPerMTok: 2, outputPerMTok: 10 }],
  [/^claude-sonnet-4-[56]/, { inputPerMTok: 3, outputPerMTok: 15 }],
  [
    /^claude-haiku-5-5/,
    {
      inputPerMTok: 0.1,
      outputPerMTok: 0.5,
      cacheReadPerMTok: 0.01,
      cacheWritePerMTok: 0.125,
      above: { inputTokens: 100_000, inputPerMTok: 0.5, outputPerMTok: 2.5 },
    },
  ],
  [/^claude-haiku-4-5/, { inputPerMTok: 1, outputPerMTok: 5 }],
];

export function builtInPricing(providerType: string | undefined, modelId: string): Pricing | null {
  if (providerType !== "anthropic") return null;
  for (const [re, p] of CLAUDE) if (re.test(modelId)) return { ...p, source: "built-in" };
  return null;
}

/** USD for one call. `inputTokens` includes cache reads and writes (as every adapter reports it). */
export function costOf(p: Pricing, u: Pick<UsageEvent, "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens">): number {
  const long = p.above && u.inputTokens > p.above.inputTokens;
  const inRate = long ? p.above!.inputPerMTok : p.inputPerMTok;
  const outRate = long ? p.above!.outputPerMTok : p.outputPerMTok;
  const read = u.cacheReadTokens ?? 0;
  const write = u.cacheWriteTokens ?? 0;
  const plain = Math.max(0, u.inputTokens - read - write);
  const readRate = p.cacheReadPerMTok !== undefined && !long ? p.cacheReadPerMTok : inRate * 0.1;
  const writeRate = p.cacheWritePerMTok !== undefined && !long ? p.cacheWritePerMTok : inRate * 1.25;
  const usd = (plain * inRate + read * readRate + write * writeRate + u.outputTokens * outRate) / 1e6;
  return Math.round(usd * 1e6) / 1e6;
}

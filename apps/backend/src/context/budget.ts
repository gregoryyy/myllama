// Token budgeting for the context meter (DESIGN.md §3.2): the model's window and the room kept for
// the answer, the measured size of the next send (an exact count, else calibrated from what the
// provider reported, else the heuristic), and its price against the budgets.
import { type ChatMessage, type ContextView, estimateTokens, type ModelInfo, nodeText, type Provider, type TokenMethod } from "@myllama/core";
import { costOf } from "@myllama/stats/pricing";
import type { Stats } from "@myllama/stats/stats";
import type { Store } from "@myllama/store/db";
import type { AppConfig } from "../config.ts";
import type { Providers } from "../providers.ts";
import type { Assembled } from "./assemble.ts";

/** Providers whose next turn resumes a session that keeps earlier thinking (so it counts as input). */
export function keepsThinking(providerType: string | undefined): boolean {
  return providerType === "claude-code" || providerType === "codex" || providerType === "vibe";
}

/** Calibration per model, and apart for agent mode (Claude Code's or Codex's whole tool set). */
export function calibrationKey(modelRef: string, agent: boolean): string {
  return agent ? `${modelRef}#agent` : modelRef;
}

/**
 * Split a measured total into myllama's segments (scaled within plausible tokenizer differences) and
 * what the provider adds on top that myllama doesn't see (its own prompt and tools, templates).
 */
export function splitOverhead(total: number, heuristic: number): { scale: number; overhead: number } {
  if (heuristic <= 0) return { scale: 1, overhead: Math.max(0, total) };
  const scale = Math.min(1.25, Math.max(0.8, total / heuristic));
  return { scale, overhead: Math.max(0, Math.round(total - heuristic * scale)) };
}

export function overheadLabel(providerType: string | undefined): string {
  return providerType === "claude-code"
    ? "Claude Code's own prompt and tools"
    : providerType === "codex"
      ? "Codex's own prompt and tools"
      : providerType === "vibe"
        ? "Vibe's own prompt and tools"
        : "Added by the provider (templates, tools)";
}

/** Total heuristic tokens of an assembled context. */
export function heuristicTotal(a: Assembled): number {
  return a.segments.reduce((n, s) => n + s.tokens, 0);
}

/**
 * The latest answer by this model on the verbatim history whose context we estimated and the provider
 * counted: the anchor for incremental counts.
 */
export function previousSample(a: Assembled, modelRef: string): { heuristic: number; reported: number; createdAt: string; thinking: number } | null {
  for (let i = a.history.length - 1; i >= 0; i--) {
    const n = a.history[i]!;
    if (n.role !== "assistant" || n.modelRef !== modelRef || !n.usage || n.usage.estimated || !n.contextEstimate || !(n.usage.inputTokens > 0)) continue;
    // an answer of several model calls whose first context isn't known can't anchor
    if (n.usage.contextTokens === null) continue;
    // (a compaction since then is fine: the removed part is subtracted at the model's ratio)
    return {
      heuristic: n.contextEstimate,
      reported: n.usage.contextTokens ?? n.usage.inputTokens,
      createdAt: n.createdAt,
      thinking: estimateTokens(nodeText(n, "thinking")),
    };
  }
  return null;
}

// ---------- measuring ----------

interface CountCacheEntry {
  at: number;
  tokens: number;
}

const countCache = new Map<string, CountCacheEntry>();

function cacheKey(modelRef: string, messages: ChatMessage[]): string {
  // cheap fingerprint: lengths + edges of every message (full JSON hashing per keystroke would be wasteful)
  return `${modelRef}|${messages.map((m) => `${m.role}:${m.content.length}:${m.content.slice(0, 64)}:${m.content.slice(-64)}`).join("|")}`;
}

export interface WindowInfo {
  window: number | null;
  source: ContextView["windowSource"];
  reserve: number;
  autoCompactAt: number | null;
}

export async function windowInfo(
  deps: { providers: Providers; config: () => AppConfig },
  model: ModelInfo,
  provider: Provider | undefined,
): Promise<WindowInfo> {
  const { providers } = deps;
  const cfg = deps.config();
  const o = providers.override(model.ref);
  let window: number | null = model.contextWindow ?? null;
  let source: WindowInfo["source"] = window ? "model" : null;
  if (o?.numCtx || o?.contextWindow) source = "override";
  else if (provider?.runtimeContextWindow) {
    const rt = await provider.runtimeContextWindow(model.model).catch(() => undefined);
    if (rt) {
      window = rt;
      source = "runtime";
    }
  }
  const type = providers.typeOf(model.provider);
  let reserve: number;
  if (o?.maxOutputTokens) reserve = o.maxOutputTokens;
  else if (type === "anthropic") reserve = Math.min(cfg.maxOutputTokens, model.maxOutput ?? cfg.maxOutputTokens);
  // others don't reserve output space up front; keep room for a typical long answer
  else reserve = Math.min(model.maxOutput ?? 8192, type === "ollama" ? 4096 : 8192);
  if (window) reserve = Math.min(reserve, Math.floor(window * (type === "anthropic" ? 0.4 : 0.25)));
  const autoCompactAt = window && cfg.compaction.auto ? Math.floor((window - reserve) * cfg.compaction.threshold) : null;
  return { window, source, reserve, autoCompactAt };
}

/**
 * Correct heuristic counts: exact provider count where available (Anthropic count_tokens), else the
 * ratio between what the provider reported and what we estimated for the last answer from this model
 * on this path (or for this model anywhere), else the plain heuristic.
 */
export async function measure(
  deps: { store: Store; providers: Providers },
  assembled: Assembled,
  model: ModelInfo,
  provider: Provider | undefined,
  opts: { exact?: boolean; signal?: AbortSignal; agent?: boolean } = {},
): Promise<{ total: number; method: TokenMethod; scale: number; overhead: number }> {
  const draft = assembled.segments.find((s) => s.kind === "draft");
  const heuristic = assembled.segments.reduce((s, x) => s + x.tokens, 0);
  const withoutDraft = draft ? assembled.messages.slice(0, -1) : assembled.messages;
  const baseHeuristic = heuristic - (draft?.tokens ?? 0);

  if (opts.exact !== false && provider?.countTokens && withoutDraft.length && withoutDraft.some((m) => m.role !== "system")) {
    const key = cacheKey(model.ref, withoutDraft);
    let exact = countCache.get(key);
    if (!exact || Date.now() - exact.at > 10 * 60_000) {
      try {
        const tokens = await provider.countTokens({ model: model.model, messages: withoutDraft }, opts.signal);
        exact = { at: Date.now(), tokens };
        countCache.set(key, exact);
        if (countCache.size > 200) countCache.delete(countCache.keys().next().value!);
      } catch {
        exact = undefined;
      }
    }
    if (exact) {
      const scale = baseHeuristic > 0 ? exact.tokens / baseHeuristic : 1;
      return { total: exact.tokens + Math.round((draft?.tokens ?? 0) * scale), method: "count_tokens", scale, overhead: 0 };
    }
  }

  // incremental: what the provider counted for the last send on this path, plus the growth since
  const cal = deps.store.calibration(calibrationKey(model.ref, !!opts.agent));
  const ratio = cal?.ratio ?? 1;
  const prev = previousSample(assembled, model.ref);
  // a resumed Claude Code session also holds the previous answer's thinking, which we don't send
  const extra = prev && keepsThinking(deps.providers.typeOf(model.provider)) ? prev.thinking : 0;
  let total: number | null = null;
  if (prev && heuristic >= prev.heuristic * 0.5) total = Math.round(prev.reported + (heuristic - prev.heuristic + extra) * ratio);
  // without an anchor, the learned ratio (which absorbs per-turn overhead) is kept to plausible tokenizer differences
  else if (cal) total = Math.round(heuristic * Math.min(1.2, Math.max(0.85, ratio)) + cal.offset);
  if (total === null || total <= 0) return { total: heuristic, method: "heuristic", scale: 1, overhead: 0 };
  return { total, method: "calibrated", ...splitOverhead(total, heuristic) };
}

/** Rough price of the next send and the budgets it would go over (API models only). */
export function costAndBudgets(
  deps: { providers: Providers; stats?: Stats; config: () => AppConfig },
  model: ModelInfo,
  input: number,
  reserve: number,
  projectId: string | null,
): Pick<ContextView, "estimatedCostUsd" | "budgetWarnings"> {
  const { providers, stats } = deps;
  if (providers.billingOf(model.provider) !== "api") return { estimatedCostUsd: null, budgetWarnings: [] };
  const price = providers.pricing(model.ref);
  // a typical answer rather than the full reserve
  const cost = price ? costOf(price, { inputTokens: input, outputTokens: Math.min(reserve, 1500) }) : null;
  const budgets = deps.config().budgets;
  if (!stats || !budgets.length) return { estimatedCostUsd: cost, budgetWarnings: [] };
  const warnings = stats
    .budgets(budgets)
    .filter(
      (b) =>
        (b.scope === "total" || (b.scope === "provider" && b.id === model.provider) || (b.scope === "project" && b.id === projectId)) &&
        b.spentUsd + (cost ?? 0) > b.limitUsd,
    );
  return { estimatedCostUsd: cost, budgetWarnings: warnings };
}

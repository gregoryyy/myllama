// Banners above the composer: Ollama problems, budget warnings for the next send, and action errors.
import type { ContextView } from "@myllama/core";
import { navigate } from "../../router.ts";

export function ChatNotice({
  ollamaError,
  context,
  actionError,
  info,
}: {
  ollamaError?: string;
  context: ContextView | undefined;
  actionError: string | null;
  /** a short confirmation (e.g. what /remember saved) */
  info?: string | null;
}) {
  return (
    <>
      {ollamaError && (
        <div className="mb-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          {ollamaError}
        </div>
      )}
      {!!context?.budgetWarnings?.length && (
        <div className="mb-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          {context.budgetWarnings
            .map(
              (b) =>
                `This send (about $${(context!.estimatedCostUsd ?? 0).toFixed(3)}) would go over your ${b.period === "day" ? "daily" : "monthly"} ${b.scope === "total" ? "" : `${b.id} `}budget of $${b.limitUsd.toFixed(2)} ($${b.spentUsd.toFixed(2)} spent).`,
            )
            .join(" ")}{" "}
          <a href="/stats" onClick={(e) => (e.preventDefault(), navigate("/stats"))} className="underline">
            Budgets
          </a>
        </div>
      )}
      {info && !actionError && (
        <div className="mb-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
          {info}
        </div>
      )}
      {actionError && (
        <div className="mb-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          {actionError}
        </div>
      )}
    </>
    );
}

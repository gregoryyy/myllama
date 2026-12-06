// How an answer was made: the model's settings, tokens, time and cost, under the answer.
import { formatUsd } from "@myllama/ui/util";
import type { ConversationStats, ModelInfo, ReplyParams, StopReason, Usage } from "@myllama/core";
import { useRef, useState, type ReactNode } from "react";
import { formatMs, formatTokens, modelLabel, providerLabel } from "../../util.ts";
import { useDismiss } from "../../hooks/useDismiss.ts";

const CALL_KIND: Record<string, string> = {
  chat: "answer",
  research: "research",
  citation_check: "citation check",
  compaction: "compaction",
  tool_loop: "tool call",
  sampling: "MCP sampling call",
};

function usageDetails(u: Usage, calls?: ConversationStats["perNode"][string]): string {
  const lines = [
    `Input: ${u.inputTokens.toLocaleString()} tokens${u.estimated ? " (estimated)" : ""}`,
    u.cacheReadTokens ? `  read from cache: ${u.cacheReadTokens.toLocaleString()}` : "",
    u.cacheWriteTokens ? `  written to cache: ${u.cacheWriteTokens.toLocaleString()}` : "",
    `Output: ${u.outputTokens.toLocaleString()} tokens`,
    u.reasoningTokens ? `  of which reasoning: ${u.reasoningTokens.toLocaleString()}` : "",
    u.outputTokensPerSec ? `Speed: ${u.outputTokensPerSec} tokens/s` : "",
    u.ttftMs !== undefined ? `First token after ${formatMs(u.ttftMs)}` : "",
    u.durationMs !== undefined ? `Total time ${formatMs(u.durationMs)}` : "",
  ];
  if (calls) {
    const kinds = Object.entries(calls.kinds)
      .map(([k, n]) => `${n} ${CALL_KIND[k] ?? k}${n === 1 ? "" : "s"}`)
      .join(", ");
    lines.push(
      "",
      `All calls for this answer: ${kinds}`,
      `  ${calls.inputTokens.toLocaleString()} in · ${calls.outputTokens.toLocaleString()} out${calls.costUsd ? ` · ${formatUsd(calls.costUsd)}` : ""}${calls.priced ? "" : " (some calls have no price)"}`,
    );
  }
  return lines.filter((l) => l !== "").join("\n");
}

const WEB_LABEL = (w: ReplyParams["webSearch"], provider?: string) =>
  w === "native" ? `the provider's own search${provider ? ` (${providerLabel(provider)})` : ""}` : w ? "myllama's web search" : "off";

/** What an answer was made with, as label/value rows. */
export function paramRows(modelRef: string | undefined, params: ReplyParams | undefined, models?: ModelInfo[]): Array<[string, string]> {
  const rows: Array<[string, string]> = [];
  if (modelRef) {
    const i = modelRef.indexOf(":");
    const provider = modelRef.slice(0, i);
    rows.push(["Model", models?.find((m) => m.ref === modelRef)?.displayName ?? modelRef.slice(i + 1)]);
    rows.push(["Provider", `${providerLabel(provider)}${params?.providerType && params.providerType !== provider ? ` (${params.providerType})` : ""}`]);
  }
  if (!params) return rows;
  rows.push(["Effort", params.effort ?? "model default"]);
  if (params.temperature !== undefined) rows.push(["Temperature", String(params.temperature)]);
  if (params.contextWindow) rows.push(["Context window", `${formatTokens(params.contextWindow)} tokens`]);
  if (params.maxOutputTokens) rows.push(["Max output", `${formatTokens(params.maxOutputTokens)} tokens`]);
  rows.push(["Web search", WEB_LABEL(params.webSearch, params.providerType)]);
  rows.push(["Library", params.library ? "on" : "off"]);
  if (params.graph?.length) rows.push(["Knowledge graph", params.graph.join(", ")]);
  if (params.research) rows.push(["Deep research", "on"]);
  const tools = (params.tools ?? []).filter((t) => t !== "library_search");
  if (params.tools) rows.push(["Tools", tools.length ? tools.map((t) => (t.startsWith("mcp__") ? t.replace(/^mcp__/, "MCP ") : t)).join(", ") : "none"]);
  if (params.agent) rows.push(["Agent mode", `${params.agent.cwd} (${params.agent.approvals === "edits" ? "edits allowed" : "asks first"})`]);
  if (params.privacy) rows.push(["Masked", [params.privacy.names && "names", params.privacy.mask && "identifiers"].filter(Boolean).join(", ")]);
  return rows;
}

/** The answer's stats line; clicking it shows how the answer was made and what it used. */
export function ReplyDetails(p: {
  modelRef?: string;
  params?: ReplyParams;
  usage?: Usage;
  calls?: ConversationStats["perNode"][string];
  models?: ModelInfo[];
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  // open below when there's no room above (an answer near the top of the window)
  const [below, setBelow] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false));
  const rows = paramRows(p.modelRef, p.params, p.models);
  return (
    <div ref={ref} className="relative ml-1 min-w-0">
      <button
        type="button"
        onClick={() => {
          setBelow((ref.current?.getBoundingClientRect().top ?? 1000) < 420);
          setOpen((o) => !o);
        }}
        aria-expanded={open}
        title="How this answer was made"
        className="block max-w-full truncate rounded px-1 text-left text-xs text-neutral-500 hover:bg-neutral-100 hover:text-neutral-700 dark:hover:bg-neutral-800 dark:hover:text-neutral-300"
      >
        {p.children}
      </button>
      {open && (
        <div
          className={`absolute ${below ? "top-7" : "bottom-7"} left-0 z-30 w-[22rem] max-w-[calc(100vw-2rem)] rounded-xl border border-neutral-200 bg-white p-3 text-xs shadow-lg dark:border-neutral-700 dark:bg-neutral-900`}
        >
          <div className="mb-1.5 font-medium text-neutral-700 dark:text-neutral-200">How this answer was made</div>
          <dl className="grid grid-cols-[7.5rem_1fr] gap-x-2 gap-y-1">
            {rows.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-neutral-500">{k}</dt>
                <dd className="min-w-0 break-words text-neutral-800 dark:text-neutral-200">{v}</dd>
              </div>
            ))}
          </dl>
          {!p.params && <p className="mt-1.5 text-neutral-500">Settings weren't recorded for answers from before this was added.</p>}
          {p.usage && (
            <pre className="mt-2 whitespace-pre-wrap border-t border-neutral-100 pt-2 font-sans text-neutral-600 dark:border-neutral-800 dark:text-neutral-400">
              {usageDetails(p.usage, p.calls)}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

export function stats(modelRef: string | undefined, usage: Usage | undefined, stopReason: StopReason | undefined): string {
  const parts: string[] = [];
  if (modelRef) {
    const provider = modelRef.slice(0, modelRef.indexOf(":"));
    // name the provider unless it's local Ollama, so the same model via two providers is distinguishable
    parts.push(provider && provider !== "ollama" ? `${providerLabel(provider)} · ${modelLabel(modelRef)}` : modelLabel(modelRef));
  }
  if (usage) {
    const approx = usage.estimated ? "≈" : "";
    parts.push(`${approx}${formatTokens(usage.inputTokens)} in · ${approx}${formatTokens(usage.outputTokens)} out`);
    if (usage.reasoningTokens) parts.push(`${formatTokens(usage.reasoningTokens)} reasoning`);
    if (usage.cacheReadTokens) parts.push(`${formatTokens(usage.cacheReadTokens)} cached`);
    if (usage.outputTokensPerSec) parts.push(`${usage.outputTokensPerSec} tok/s`);
    if (usage.ttftMs !== undefined) parts.push(`TTFT ${formatMs(usage.ttftMs)}`);
  }
  if (stopReason === "max_tokens") parts.push("stopped: length limit");
  if (stopReason === "aborted") parts.push("stopped");
  return parts.join(" · ");
}

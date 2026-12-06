// Context meter (DESIGN.md §3.2): a ring in the composer (share of the window the next send will use,
// amber near the auto-compact threshold, red when it won't fit) and a panel with the breakdown per
// segment, the exact request ("View context") and "Compact now".
import { formatTokens, type ChatMessage, type ContextSegment, type ContextView, type ConversationStats } from "@myllama/core";
import { ConversationStatsView } from "./ConversationStatsView.tsx";
import { useEffect, useRef, useState } from "react";
import { modelLabel } from "../../util.ts";
import { IconChevronRight } from "../ui/icons.tsx";
import { useDismiss } from "../../hooks/useDismiss.ts";

const SEGMENT_COLOR: Record<ContextSegment["kind"], string> = {
  global: "#6366f1",
  project: "#8b5cf6",
  module: "#a855f7",
  project_docs: "#c084fc",
  canvas: "#64748b",
  skills: "#78716c",
  memory: "#d97706",
  handles: "#7dd3fc",
  documents: "#0ea5e9",
  chat_system: "#ec4899",
  note: "#94a3b8",
  summary: "#14b8a6",
  sources: "#f59e0b",
  history: "#3b82f6",
  draft: "#22c55e",
  provider: "#a8a29e",
};

const METHOD_NOTE: Record<ContextView["method"], string> = {
  count_tokens: "exact count from the provider",
  calibrated: "estimate, corrected by the usage the provider reported",
  heuristic: "rough estimate (≈4 characters per token) until the first answer reports real usage",
};

function level(v: ContextView): "ok" | "near" | "over" {
  if (!v.fits) return "over";
  if (v.autoCompactAt && v.total >= v.autoCompactAt * 0.9) return "near";
  if (v.window && v.total + v.outputReserve >= v.window * 0.9) return "near";
  return "ok";
}

const LEVEL_STROKE = { ok: "currentColor", near: "#f59e0b", over: "#dc2626" } as const;

export function ContextRing({ view, onClick, open }: { view: ContextView | undefined; onClick: () => void; open: boolean }) {
  if (!view) return null;
  const lv = level(view);
  const pct = view.window ? Math.min(1, view.total / view.window) : 0;
  const r = 7;
  const c = 2 * Math.PI * r;
  const top = [...view.segments].sort((a, b) => b.tokens - a.tokens).slice(0, 3);
  const approx = view.method === "count_tokens" ? "" : "≈";
  const title = [
    view.window
      ? `${approx}${formatTokens(view.total)} of ${formatTokens(view.window)} tokens (${Math.round(pct * 100)}%)`
      : `${approx}${formatTokens(view.total)} tokens (window unknown)`,
    ...top.map((s) => `${s.label}: ${formatTokens(s.tokens)}`),
    lv === "over" ? "Won't fit: compact or start a new chat" : lv === "near" && view.autoCompactAt ? "Near the auto-compact threshold" : "",
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <button
      type="button"
      data-context-ring
      onClick={onClick}
      title={title}
      aria-label={`Context: ${title.split("\n")[0]}`}
      aria-expanded={open}
      className={`flex items-center gap-1.5 rounded-full px-2 py-1.5 text-xs tabular-nums hover:bg-neutral-100 dark:hover:bg-neutral-800 ${
        lv === "over" ? "text-red-600" : lv === "near" ? "text-amber-600" : "text-neutral-500"
      }`}
    >
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden>
        <circle cx="9" cy="9" r={r} fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2.5" />
        {view.window && (
          <circle
            cx="9"
            cy="9"
            r={r}
            fill="none"
            stroke={LEVEL_STROKE[lv]}
            strokeWidth="2.5"
            strokeDasharray={`${Math.max(pct * c, pct > 0 ? 1.5 : 0)} ${c}`}
            strokeLinecap="round"
            transform="rotate(-90 9 9)"
          />
        )}
      </svg>
      {view.window ? `${Math.round(pct * 100)}%` : `${approx}${formatTokens(view.total)}`}
    </button>
  );
}

interface PanelProps {
  view: ContextView;
  onClose: () => void;
  /** null when there is no conversation yet */
  onCompact: ((focus: string) => void) | null;
  compacting: boolean;
  loadMessages: () => Promise<ChatMessage[] | undefined>;
  keepTurns?: number;
  /** this chat's usage (Stats tab) */
  stats?: ConversationStats;
}

export function ContextPanel({ view, onClose, onCompact, compacting, loadMessages, stats }: PanelProps) {
  const [tab, setTab] = useState<"breakdown" | "request" | "stats">("breakdown");
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [messages, setMessages] = useState<ChatMessage[] | null>(null);
  const [focus, setFocus] = useState("");
  const ref = useRef<HTMLDivElement>(null);

  useDismiss(ref, true, onClose, { escape: true, ignoreSelector: "[data-context-ring]" });

  useEffect(() => {
    if (tab === "request" && !messages) void loadMessages().then((m) => setMessages(m ?? []));
  }, [tab, messages, loadMessages]);

  const window = view.window;
  const scale = window ?? Math.max(1, view.total + view.outputReserve);
  const approx = view.method === "count_tokens" ? "" : "≈";
  const segs = view.segments.filter((s) => s.tokens > 0);
  const free = window ? Math.max(0, window - view.total - view.outputReserve) : 0;
  const last = view.lastReported;
  const diff = last?.predicted ? (last.inputTokens - last.predicted) / last.inputTokens : null;

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Context"
      className="absolute bottom-full left-0 right-0 z-30 mb-2 max-h-[min(70vh,36rem)] overflow-y-auto rounded-2xl border border-neutral-200 bg-white p-4 text-sm shadow-xl dark:border-neutral-700 dark:bg-neutral-900"
    >
      <div className="mb-3 flex items-start gap-3">
        <div className="flex-1">
          <div className="font-medium">
            {approx}
            {view.total.toLocaleString()} tokens{window ? ` of ${window.toLocaleString()}` : ""}
            {window ? <span className="ml-1 text-neutral-500">({Math.round((view.total / window) * 100)}%)</span> : null}
          </div>
          <div className="text-xs text-neutral-500">
            Next send to {modelLabel(view.modelRef)} · {METHOD_NOTE[view.method]}
            {view.windowSource === "runtime" ? " · window as loaded in Ollama now" : view.windowSource === "override" ? " · window from models.yaml" : ""}
            {view.estimatedCostUsd
              ? ` · about ${view.estimatedCostUsd < 0.01 ? `$${view.estimatedCostUsd.toFixed(4)}` : `$${view.estimatedCostUsd.toFixed(2)}`} with a typical answer`
              : ""}
          </div>
        </div>
        <div className="flex rounded-lg border border-neutral-200 text-xs dark:border-neutral-700">
          {(stats ? (["breakdown", "request", "stats"] as const) : (["breakdown", "request"] as const)).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={`px-2.5 py-1 ${tab === t ? "bg-neutral-100 dark:bg-neutral-800" : ""} ${t !== "breakdown" ? "border-l border-neutral-200 dark:border-neutral-700" : ""}`}
            >
              {t === "breakdown" ? "Breakdown" : t === "request" ? "View context" : "Stats"}
            </button>
          ))}
        </div>
      </div>

      {tab === "stats" && stats ? (
        <ConversationStatsView stats={stats} window={view.window} />
      ) : tab === "breakdown" ? (
        <>
          {/* stacked bar: segments, answer reserve, free; the line marks auto-compaction */}
          <div className="relative mb-1 flex h-3 overflow-hidden rounded-full bg-neutral-100 dark:bg-neutral-800">
            {segs.map((s, i) => (
              <div
                key={i}
                style={{ width: `${(s.tokens / scale) * 100}%`, background: SEGMENT_COLOR[s.kind] }}
                title={`${s.label}: ${s.tokens.toLocaleString()}`}
              />
            ))}
            {window && (
              <div
                style={{ width: `${(view.outputReserve / scale) * 100}%` }}
                className="bg-[repeating-linear-gradient(45deg,#d4d4d4_0_3px,transparent_3px_6px)] dark:bg-[repeating-linear-gradient(45deg,#525252_0_3px,transparent_3px_6px)]"
                title={`Reserved for the answer: ${view.outputReserve.toLocaleString()}`}
              />
            )}
            {view.autoCompactAt && window && (
              <div
                className="absolute inset-y-0 w-0.5 bg-amber-500"
                style={{ left: `${(view.autoCompactAt / window) * 100}%` }}
                title={`Auto-compacts above ${view.autoCompactAt.toLocaleString()}`}
              />
            )}
          </div>
          <div className="mb-3 flex justify-between text-[11px] text-neutral-500">
            <span>{view.autoCompactAt ? `auto-compacts above ${formatTokens(view.autoCompactAt)}` : "auto-compaction off"}</span>
            <span>{window ? `${formatTokens(free)} free · ${formatTokens(view.outputReserve)} kept for the answer` : "window unknown"}</span>
          </div>
          {!view.fits && (
            <div className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-red-800 dark:bg-red-950/40 dark:text-red-300">
              The next send won't fit: compact the history, drop something, or switch to a model with a larger window.
            </div>
          )}
          <table className="w-full text-left">
            <tbody>
              {segs.map((s, i) => (
                <FragmentRow
                  key={i}
                  seg={s}
                  pct={window ? s.tokens / window : null}
                  open={expanded.has(i)}
                  onToggle={() =>
                    setExpanded((x) => {
                      const n = new Set(x);
                      if (n.has(i)) n.delete(i);
                      else n.add(i);
                      return n;
                    })
                  }
                />
              ))}
            </tbody>
          </table>
          {last && (
            <div className="mt-3 text-xs text-neutral-500">
              Last answer{last.modelRef && last.modelRef !== view.modelRef ? ` (${modelLabel(last.modelRef)})` : ""}: provider reported{" "}
              {last.inputTokens.toLocaleString()} input tokens
              {last.predicted
                ? `; the meter showed ${last.predicted.toLocaleString()} (${Math.abs(diff! * 100).toFixed(1)}% ${diff! >= 0 ? "under" : "over"})`
                : ""}
              .
            </div>
          )}
          {view.compaction && (
            <div className="mt-2 text-xs text-neutral-500">
              Compacted {new Date(view.compaction.createdAt).toLocaleString()}: {view.compaction.info.messages} messages ≈
              {formatTokens(view.compaction.info.tokensBefore)} → ≈{formatTokens(view.compaction.info.tokensAfter)} tokens.
            </div>
          )}
          {onCompact && (
            <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-neutral-200 pt-3 dark:border-neutral-800">
              <input
                value={focus}
                onChange={(e) => setFocus(e.target.value)}
                placeholder="Focus for the summary (optional)"
                className="min-w-0 flex-1 rounded-lg border border-neutral-200 bg-transparent px-2 py-1 text-sm dark:border-neutral-700"
              />
              <button
                type="button"
                disabled={compacting || view.compactableMessages === 0}
                onClick={() => onCompact(focus)}
                title={
                  view.compactableMessages === 0
                    ? "Nothing old enough: the most recent turns are always kept verbatim"
                    : `Summarize ${view.compactableMessages} older messages`
                }
                className="rounded-lg bg-neutral-900 px-3 py-1 text-sm text-white disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-900"
              >
                {compacting ? "Compacting…" : view.compactableMessages ? `Compact ${view.compactableMessages} messages` : "Compact now"}
              </button>
            </div>
          )}
        </>
      ) : (
        <div className="space-y-2">
          <p className="text-xs text-neutral-500">The request as assembled for the next send (your draft last). Tools and provider settings are not shown.</p>
          {!messages && <div className="text-neutral-500">Loading…</div>}
          {messages?.map((m, i) => (
            <details key={i} open={m.role === "system" || i === messages.length - 1} className="rounded-lg border border-neutral-200 dark:border-neutral-800">
              <summary className="cursor-pointer px-3 py-1.5 text-xs font-medium uppercase tracking-wide text-neutral-500">
                {m.role} · ≈{formatTokens(Math.ceil(m.content.length / 4))}
              </summary>
              <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words px-3 pb-2 font-mono text-xs leading-5">{m.content}</pre>
            </details>
          ))}
        </div>
      )}
    </div>
  );
}

function FragmentRow({ seg, pct, open, onToggle }: { seg: ContextSegment; pct: number | null; open: boolean; onToggle: () => void }) {
  const items = seg.items ?? [];
  return (
    <>
      <tr className="border-t border-neutral-100 dark:border-neutral-800">
        <td className="py-1.5">
          <button type="button" onClick={onToggle} disabled={items.length < 2} className="flex items-center gap-2 text-left disabled:cursor-default">
            <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: SEGMENT_COLOR[seg.kind] }} />
            {seg.label}
            {items.length > 1 && <IconChevronRight size={12} className={`text-neutral-400 transition-transform ${open ? "rotate-90" : ""}`} />}
          </button>
        </td>
        <td className="py-1.5 text-right tabular-nums">{seg.tokens.toLocaleString()}</td>
        <td className="w-14 py-1.5 text-right tabular-nums text-neutral-500">{pct !== null ? `${(pct * 100).toFixed(pct < 0.1 ? 1 : 0)}%` : ""}</td>
      </tr>
      {open &&
        items.map((it, i) => (
          <tr key={i} className="text-xs text-neutral-500">
            <td className="max-w-0 truncate py-0.5 pl-6" title={it.label}>
              {it.label}
            </td>
            <td className="py-0.5 text-right tabular-nums">{it.tokens.toLocaleString()}</td>
            <td />
          </tr>
        ))}
    </>
  );
}

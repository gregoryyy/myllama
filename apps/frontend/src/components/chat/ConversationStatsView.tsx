// Stats tab of the context panel (DESIGN.md §3.6): this chat's totals (this path, every version,
// branched chats), cache hit rate, calls by kind, and how the context grew turn by turn.
import { formatTokens, type ConversationStats, type StatsTotals } from "@myllama/core";
import { useMemo } from "react";
import { modelLabel } from "../../util.ts";
import { seriesColor, StackedArea, type AreaPoint } from "../ui/charts.tsx";

/** segment kinds grouped into the parts the growth chart shows; order = color slot */
const GROUPS: Array<{ key: string; label: string; kinds: string[] }> = [
  { key: "history", label: "History", kinds: ["history", "draft"] },
  { key: "system", label: "Instructions", kinds: ["global", "project", "module", "chat_system", "note", "canvas", "skills", "memory"] },
  { key: "documents", label: "Documents", kinds: ["documents", "project_docs"] },
  { key: "sources", label: "Web sources", kinds: ["sources"] },
  { key: "summary", label: "Summary", kinds: ["summary"] },
  { key: "provider", label: "Provider's own prompt and tools", kinds: ["provider"] },
];
const GROUP_OF = new Map(GROUPS.flatMap((g) => g.kinds.map((k) => [k, g.key] as const)));

const KIND_LABEL: Record<string, string> = {
  chat: "answers",
  research: "research",
  citation_check: "citation checks",
  compaction: "compactions",
  tool_loop: "tool calls",
  title: "titles",
  suggestion: "next-message suggestions",
  sampling: "MCP sampling",
  editor: "editor commands",
};

function usd(n: number): string {
  return n === 0 ? "–" : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
}

function Row({ label, t, note }: { label: string; t: StatsTotals; note?: string }) {
  return (
    <tr className="border-t border-neutral-100 dark:border-neutral-800">
      <td className="py-1.5">
        {label}
        {note && <span className="ml-1 text-xs text-neutral-500">{note}</span>}
      </td>
      <td className="py-1.5 text-right tabular-nums">{t.calls}</td>
      <td className="py-1.5 text-right tabular-nums">{formatTokens(t.inputTokens)}</td>
      <td className="py-1.5 text-right tabular-nums">{formatTokens(t.outputTokens)}</td>
      <td className="py-1.5 text-right tabular-nums">
        {t.inputTokens && t.cacheReadTokens ? `${Math.round((t.cacheReadTokens / t.inputTokens) * 100)}%` : "–"}
      </td>
      <td className="py-1.5 text-right tabular-nums">
        {usd(t.costUsd)}
        {t.unpricedCalls ? "*" : ""}
      </td>
    </tr>
  );
}

export function ConversationStatsView({ stats, window }: { stats: ConversationStats; window: number | null }) {
  const points = useMemo<AreaPoint[]>(() => {
    let prevModel: string | null = null;
    let prevSummary = 0;
    return stats.growth.map((g, i) => {
      const values: Record<string, number> = {};
      if (g.segments) {
        const est = Object.values(g.segments).reduce((n, v) => n + (v ?? 0), 0);
        // scale the composition to what the provider reported for that call
        const scale = est > 0 ? g.inputTokens / est : 1;
        for (const [k, v] of Object.entries(g.segments)) {
          const group = GROUP_OF.get(k) ?? "system";
          values[group] = (values[group] ?? 0) + Math.round((v ?? 0) * scale);
        }
      } else values.history = g.inputTokens;
      const markers: string[] = [];
      if (prevModel && g.modelRef !== prevModel) markers.push(`→ ${modelLabel(g.modelRef)}`);
      const summary = g.segments?.summary ?? 0;
      if (summary && summary !== prevSummary) markers.push("compacted");
      prevModel = g.modelRef;
      prevSummary = summary;
      return { label: `Answer ${i + 1}`, values, marker: markers.join(" · ") || undefined };
    });
  }, [stats.growth]);
  const colorOf = (k: string) => seriesColor(GROUPS.findIndex((g) => g.key === k));
  const kinds = Object.entries(stats.byKind);

  return (
    <div className="flex flex-col gap-4">
      <table className="w-full text-sm">
        <thead className="text-xs text-neutral-500">
          <tr>
            <th className="py-1 text-left font-medium" />
            <th className="py-1 text-right font-medium">Calls</th>
            <th className="py-1 text-right font-medium">In</th>
            <th className="py-1 text-right font-medium">Out</th>
            <th className="py-1 text-right font-medium">Cached</th>
            <th className="py-1 text-right font-medium">Cost</th>
          </tr>
        </thead>
        <tbody>
          <Row label="This path" t={stats.path} />
          <Row label="Whole chat" t={stats.all} note="incl. retries and edits" />
          {stats.branches && <Row label="Branched chats" t={stats.branches} note={`${stats.branches.chats}`} />}
        </tbody>
      </table>
      {kinds.length > 0 && (
        <div className="text-xs text-neutral-500">
          Calls: {kinds.map(([k, n]) => `${n} ${KIND_LABEL[k] ?? k}`).join(" · ")}
          {stats.all.unpricedCalls ? " · * some API calls have no price (Settings → Models)" : ""}
        </div>
      )}
      <StackedArea
        title="Context per answer"
        points={points}
        keys={GROUPS.map((g) => g.key)}
        colorOf={colorOf}
        keyLabel={(k) => GROUPS.find((g) => g.key === k)?.label ?? k}
        format={formatTokens}
        limit={window ? { value: window, label: `window ${formatTokens(window)}` } : null}
      />
    </div>
  );
}

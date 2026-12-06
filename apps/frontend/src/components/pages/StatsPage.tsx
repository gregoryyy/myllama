// Stats page (DESIGN.md §3.6): tokens and cost over time, by provider/model/project/kind, cache hit
// rates, local model speed, background work, subscriptions, budgets and export. All from the local
// database; nothing leaves the machine.
import { formatTokens, type BudgetConfig, type BudgetStatus, type ProjectSummary, type StatsFilter, type StatsOverview, type StatsTotals } from "@myllama/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import { api } from "../../api.ts";
import { navigate } from "../../router.ts";
import { modelLabel, providerLabel } from "../../util.ts";
import { OTHER, seriesColor, StackedBars, StatTile, type BarRow } from "../ui/charts.tsx";

export function formatUsd(n: number): string {
  if (n === 0) return "$0";
  if (n < 0.01) return `$${n.toFixed(4)}`;
  if (n < 100) return `$${n.toFixed(2)}`;
  return `$${Math.round(n).toLocaleString()}`;
}

/** model name, with the provider when it isn't local Ollama (the same model can come from two providers) */
function modelName(ref: string): string {
  const provider = ref.slice(0, ref.indexOf(":"));
  return provider && provider !== "ollama" ? `${modelLabel(ref)} · ${providerLabel(provider)}` : modelLabel(ref);
}

/** API cost, or "–" when nothing in it has a price */
function cost(t: Pick<StatsTotals, "costUsd" | "unpricedCalls" | "calls">): string {
  if (t.costUsd === 0 && t.unpricedCalls) return "–*";
  return formatUsd(t.costUsd) + (t.unpricedCalls ? " *" : "");
}

function hitRate(t: Pick<StatsTotals, "cacheReadTokens" | "inputTokens">): string {
  return t.inputTokens ? `${Math.round((t.cacheReadTokens / t.inputTokens) * 100)}%` : "–";
}

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const RANGES = [
  { id: "today", label: "Today" },
  { id: "7d", label: "Last 7 days" },
  { id: "30d", label: "Last 30 days" },
  { id: "90d", label: "Last 90 days" },
  { id: "month", label: "This month" },
  { id: "all", label: "All time" },
] as const;
type RangeId = (typeof RANGES)[number]["id"];

function rangeDates(r: RangeId): { from?: string; to?: string } {
  const now = new Date();
  const back = (days: number) => iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1));
  switch (r) {
    case "today":
      return { from: iso(now), to: iso(now) };
    case "7d":
      return { from: back(7), to: iso(now) };
    case "30d":
      return { from: back(30), to: iso(now) };
    case "90d":
      return { from: back(90), to: iso(now) };
    case "month":
      return { from: `${iso(now).slice(0, 7)}-01`, to: iso(now) };
    default:
      return {};
  }
}

/** every day from `from` to `to` (so empty days show as gaps, not as missing columns) */
function days(from: string, to: string): string[] {
  const out: string[] = [];
  const d = new Date(`${from}T00:00:00`);
  const end = new Date(`${to}T00:00:00`);
  while (d <= end && out.length < 400) {
    out.push(iso(d));
    d.setDate(d.getDate() + 1);
  }
  return out;
}

const KIND_LABEL: Record<string, string> = {
  chat: "Chat answers",
  research: "Deep research",
  compaction: "Compaction",
  citation_check: "Citation checks",
  extraction: "Graph extraction",
  api: "Other apps (OpenAI API)",
  title: "Titles",
  editor: "Editor commands",
  embedding: "Embeddings",
  rerank: "Reranking",
  tool_loop: "Tool calls",
  template: "Project templates",
  memory: "Memory suggestions",
  sampling: "MCP sampling",
  suggestion: "Next-message suggestions",
};

const sel = "rounded-lg border border-neutral-200 bg-transparent px-2 py-1 text-sm dark:border-neutral-700";

export function StatsPage() {
  const [range, setRange] = useState<RangeId>("30d");
  const [filter, setFilter] = useState<Omit<StatsFilter, "from" | "to">>({});
  const [metric, setMetric] = useState<"tokens" | "cost">("tokens");
  const [stackBy, setStackBy] = useState<"provider" | "model">("provider");
  const f: StatsFilter = { ...rangeDates(range), ...filter };
  const q = useQuery({ queryKey: ["stats", f, stackBy], queryFn: () => api.statsOverview(f, stackBy), refetchInterval: 30_000 });
  const { data: projects = [] } = useQuery<ProjectSummary[]>({ queryKey: ["projects"], queryFn: api.projects });
  const projectName = (id: string) => projects.find((p) => p.id === id)?.name ?? id;
  const o = q.data;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-6 pb-16 pt-2">
        <div className="flex flex-wrap items-end gap-2">
          <h1 className="mr-4 text-2xl font-semibold tracking-tight">Stats</h1>
          <select className={sel} value={range} onChange={(e) => setRange(e.target.value as RangeId)} aria-label="Date range">
            {RANGES.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </select>
          <FilterSelect
            label="All providers"
            value={filter.provider}
            options={o?.options.providers ?? []}
            render={providerLabel}
            onChange={(v) => setFilter((x) => ({ ...x, provider: v }))}
          />
          <FilterSelect
            label="All models"
            value={filter.model}
            options={o?.options.models ?? []}
            render={modelName}
            onChange={(v) => setFilter((x) => ({ ...x, model: v }))}
          />
          <FilterSelect
            label="All projects"
            value={filter.project}
            options={o?.options.projects ?? []}
            render={projectName}
            onChange={(v) => setFilter((x) => ({ ...x, project: v }))}
          />
          <FilterSelect
            label="All kinds"
            value={filter.kind}
            options={o?.options.kinds ?? []}
            render={(k) => KIND_LABEL[k] ?? k}
            onChange={(v) => setFilter((x) => ({ ...x, kind: v }))}
          />
          <div className="flex-1" />
          <a className="text-sm text-neutral-500 hover:underline" href={api.statsExportUrl(f, "csv")}>
            Export CSV
          </a>
          <a className="text-sm text-neutral-500 hover:underline" href={api.statsExportUrl(f, "json")}>
            JSON
          </a>
        </div>

        {q.isError && <div className="text-sm text-red-600">Couldn't load statistics: {(q.error as Error).message}</div>}
        {o && <Overview o={o} f={f} metric={metric} setMetric={setMetric} stackBy={stackBy} setStackBy={setStackBy} projectName={projectName} />}
        <Budgets projects={projects} providers={o?.options.providers ?? []} />
        <p className="text-xs text-neutral-500">
          Token counts are what each provider reported (≈ marks estimates). Costs use list prices per million tokens at the time of each call: built in for
          Claude API models, or set per model in Settings → Models. Subscription (Claude Code) and local models have no per-token cost. Statistics stay in the
          local database.
        </p>
      </div>
    </div>
  );
}

function FilterSelect({
  label,
  value,
  options,
  render,
  onChange,
}: {
  label: string;
  value?: string;
  options: string[];
  render: (v: string) => string;
  onChange: (v?: string) => void;
}) {
  if (!options.length) return null;
  return (
    <select className={`${sel} max-w-[12rem]`} value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)} aria-label={label}>
      <option value="">{label}</option>
      {options.map((v) => (
        <option key={v} value={v}>
          {render(v)}
        </option>
      ))}
    </select>
  );
}

function Overview({
  o,
  f,
  metric,
  setMetric,
  stackBy,
  setStackBy,
  projectName,
}: {
  o: StatsOverview;
  f: StatsFilter;
  metric: "tokens" | "cost";
  setMetric: (m: "tokens" | "cost") => void;
  stackBy: "provider" | "model";
  setStackBy: (s: "provider" | "model") => void;
  projectName: (id: string) => string;
}) {
  const t = o.totals;
  const api_ = o.byProvider.filter((p) => p.billing === "api");
  const apiInput = api_.reduce((n, p) => n + p.inputTokens, 0);
  const apiCached = api_.reduce((n, p) => n + p.cacheReadTokens, 0);

  // colors follow the entity: slots by all-time use (stable across filters), the rest is "Other"
  const stable = stackBy === "model" ? o.options.models : o.options.providers;
  const slot = (k: string) => (k === OTHER ? 99 : stable.indexOf(k));
  const fold = (k: string) => (slot(k) >= 0 && slot(k) < 7 ? k : OTHER);
  const colorOf = (k: string) => seriesColor(k === OTHER ? 99 : slot(k));
  const keyLabel = (k: string) => (k === OTHER ? OTHER : stackBy === "model" ? modelName(k) : providerLabel(k));

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs only when the listed values change, on purpose
  const { rows, keys } = useMemo(() => {
    const byDay = new Map<string, Record<string, number>>();
    const present = new Set<string>();
    for (const d of o.daily) {
      const k = fold(d.key);
      const v = metric === "cost" ? d.costUsd : d.inputTokens + d.outputTokens;
      if (!v) continue;
      present.add(k);
      const row = byDay.get(d.day) ?? {};
      row[k] = (row[k] ?? 0) + v;
      byDay.set(d.day, row);
    }
    const allDays = o.daily.length ? days(f.from ?? o.daily[0]!.day, f.to ?? o.daily.at(-1)!.day) : [];
    const rows: BarRow[] = allDays.map((d) => ({
      label: new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }),
      short: new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { month: "numeric", day: "numeric" }),
      values: byDay.get(d) ?? {},
    }));
    const keys = [...present].sort((a, b) => slot(a) - slot(b));
    return { rows, keys };
  }, [o, metric, stackBy, f.from, f.to]);

  const background = o.byKind.filter((k) => k.kind !== "chat");
  const subs = o.byModel.filter((m) => m.billing === "subscription");

  return (
    <>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatTile
          label="Tokens"
          value={formatTokens(t.inputTokens + t.outputTokens)}
          note={`${formatTokens(t.inputTokens)} in · ${formatTokens(t.outputTokens)} out`}
        />
        <StatTile
          label="API cost"
          value={formatUsd(t.costUsd)}
          note={t.unpricedCalls ? `${t.unpricedCalls} call${t.unpricedCalls === 1 ? "" : "s"} without a price` : "at list prices"}
        />
        <StatTile label="Calls" value={t.calls.toLocaleString()} note={t.estimatedCalls ? `${t.estimatedCalls} with estimated counts` : undefined} />
        <StatTile
          label="API cache hit rate"
          value={apiInput ? `${Math.round((apiCached / apiInput) * 100)}%` : "–"}
          note={apiInput ? `${formatTokens(apiCached)} of ${formatTokens(apiInput)} input read from cache` : "no API calls"}
        />
      </div>

      <section className="rounded-2xl border border-neutral-200 p-4 dark:border-neutral-800">
        <div className="mb-3 flex flex-wrap gap-2 text-xs">
          <Toggle
            value={metric}
            options={[
              ["tokens", "Tokens"],
              ["cost", "Cost"],
            ]}
            onChange={setMetric}
          />
          <Toggle
            value={stackBy}
            options={[
              ["provider", "By provider"],
              ["model", "By model"],
            ]}
            onChange={setStackBy}
          />
        </div>
        <StackedBars
          title={metric === "cost" ? "API cost per day" : "Tokens per day (in + out)"}
          rows={rows}
          keys={keys}
          colorOf={colorOf}
          keyLabel={keyLabel}
          format={metric === "cost" ? formatUsd : formatTokens}
        />
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <Table
          title="By provider"
          head={["Provider", "Calls", "In", "Out", "Cache hits", "Cost"]}
          rows={o.byProvider.map((p) => [
            <span key="p">
              {providerLabel(p.provider)} <span className="text-xs text-neutral-500">{p.billing}</span>
            </span>,
            p.calls.toLocaleString(),
            formatTokens(p.inputTokens),
            formatTokens(p.outputTokens),
            p.billing === "local" ? "–" : hitRate(p),
            p.billing === "api" ? cost(p) : "–",
          ])}
          note={o.byProvider.some((p) => p.unpricedCalls) ? "* some calls have no price: set one in Settings → Models" : undefined}
        />
        <Table
          title="By model"
          head={["Model", "Calls", "In", "Out", "Cost"]}
          rows={o.byModel
            .slice(0, 12)
            .map((m) => [
              modelName(m.modelRef),
              m.calls.toLocaleString(),
              formatTokens(m.inputTokens),
              formatTokens(m.outputTokens),
              m.billing === "api" ? cost(m) : "–",
            ])}
        />
        <Table
          title="Top chats"
          head={["Chat", "Calls", "Tokens", "Cost"]}
          rows={o.topConversations.map((c) => [
            c.deleted ? (
              <span key="t" className="text-neutral-500">
                {c.title}
              </span>
            ) : (
              <a
                key="t"
                href={`/c/${c.id}`}
                onClick={(e) => {
                  e.preventDefault();
                  navigate(`/c/${c.id}`);
                }}
                className="hover:underline"
              >
                {c.title}
              </a>
            ),
            c.calls.toLocaleString(),
            formatTokens(c.tokens),
            c.costUsd ? formatUsd(c.costUsd) : "–",
          ])}
        />
        <Table
          title="Top projects"
          head={["Project", "Calls", "Tokens", "Cost"]}
          rows={o.topProjects.map((p) => [projectName(p.projectId), p.calls.toLocaleString(), formatTokens(p.tokens), p.costUsd ? formatUsd(p.costUsd) : "–"])}
          empty="No project chats in this range"
        />
      </div>

      <Table
        title="Local models on this machine"
        subtitle="Median output speed and time to first token, overall and by how full the context was"
        head={["Model", "Answers", "tok/s", "First token", "< 2k", "2k–8k", "8k–32k", "32k+"]}
        rows={o.localPerf.map((l) => [
          modelName(l.modelRef),
          l.calls.toLocaleString(),
          l.medianTps ? l.medianTps.toFixed(1) : "–",
          l.medianTtftMs !== null ? formatMs(l.medianTtftMs) : "–",
          ...l.buckets.map((b) =>
            b.calls ? `${b.medianTps ? b.medianTps.toFixed(0) : "–"} tok/s · ${b.medianTtftMs !== null ? formatMs(b.medianTtftMs) : "–"}` : "",
          ),
        ])}
        empty="No local model answers in this range"
      />

      <div className="grid gap-6 lg:grid-cols-2">
        <Table
          title="Background work"
          subtitle="Calls you don't see as answers"
          head={["Kind", "Calls", "Tokens", "Cost"]}
          rows={background.map((k) => [
            KIND_LABEL[k.kind] ?? k.kind,
            k.calls.toLocaleString(),
            formatTokens(k.inputTokens + k.outputTokens),
            k.costUsd ? formatUsd(k.costUsd) : "–",
          ])}
          empty="None in this range"
        />
        <Table
          title="Subscriptions"
          subtitle="Claude Code: turns and tokens (no per-token cost; usage limits aren't reported)"
          head={["Model", "Turns", "In", "Out", "Cache hits"]}
          rows={subs.map((m) => [modelName(m.modelRef), m.calls.toLocaleString(), formatTokens(m.inputTokens), formatTokens(m.outputTokens), hitRate(m)])}
          empty="No subscription use in this range"
        />
      </div>
    </>
  );
}

function formatMs(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function Toggle<T extends string>({ value, options, onChange }: { value: T; options: Array<[T, string]>; onChange: (v: T) => void }) {
  return (
    <div className="flex rounded-lg border border-neutral-200 dark:border-neutral-700">
      {options.map(([v, label], i) => (
        <button
          key={v}
          type="button"
          onClick={() => onChange(v)}
          aria-pressed={value === v}
          className={`px-2.5 py-1 ${value === v ? "bg-neutral-100 font-medium dark:bg-neutral-800" : "text-neutral-500"} ${i ? "border-l border-neutral-200 dark:border-neutral-700" : ""}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function Table({
  title,
  subtitle,
  head,
  rows,
  empty,
  note,
}: {
  title: string;
  subtitle?: string;
  head: string[];
  rows: ReactNode[][];
  empty?: string;
  note?: string;
}) {
  return (
    <section>
      <h2 className="text-sm font-semibold">{title}</h2>
      {subtitle && <p className="text-xs text-neutral-500">{subtitle}</p>}
      <div className="mt-2 overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-xs text-neutral-500">
            <tr>
              {head.map((h, i) => (
                <th key={h} className={`whitespace-nowrap py-1 pr-3 font-medium ${i ? "text-right" : "text-left"}`}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={head.length} className="py-2 text-neutral-500">
                  {empty ?? "Nothing in this range"}
                </td>
              </tr>
            )}
            {rows.map((r, i) => (
              <tr key={i} className="border-t border-neutral-100 dark:border-neutral-800">
                {r.map((c, j) => (
                  <td key={j} className={`py-1.5 pr-3 ${j ? "whitespace-nowrap text-right tabular-nums" : "max-w-[18rem] truncate"}`}>
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {note && <p className="mt-1 text-xs text-neutral-500">{note}</p>}
    </section>
  );
}

function Budgets({ projects, providers }: { projects: ProjectSummary[]; providers: string[] }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["budgets"], queryFn: api.budgets });
  const [draft, setDraft] = useState<BudgetConfig>({ scope: "total", period: "month", limitUsd: 20 });
  const [error, setError] = useState<string | null>(null);
  const list = q.data ?? [];
  const save = async (next: BudgetConfig[]) => {
    setError(null);
    try {
      qc.setQueryData(["budgets"], await api.saveBudgets(next));
      void qc.invalidateQueries({ queryKey: ["context"] });
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const plain = (b: BudgetStatus): BudgetConfig => ({ scope: b.scope, id: b.id, period: b.period, limitUsd: b.limitUsd });
  const scopeName = (b: BudgetConfig) =>
    b.scope === "total" ? "All API use" : b.scope === "provider" ? providerLabel(b.id ?? "") : (projects.find((p) => p.id === b.id)?.name ?? b.id);

  return (
    <section className="rounded-2xl border border-neutral-200 p-4 dark:border-neutral-800">
      <h2 className="text-sm font-semibold">Budgets</h2>
      <p className="mb-3 text-xs text-neutral-500">The composer warns before a send that would go over one. API costs only; saved in config.yaml.</p>
      {list.length === 0 && <p className="mb-3 text-sm text-neutral-500">No budgets.</p>}
      <div className="mb-3 flex flex-col gap-2">
        {list.map((b, i) => {
          const pct = Math.min(1, b.spentUsd / b.limitUsd);
          return (
            <div key={i} className="flex items-center gap-3 text-sm">
              <span className="w-56 truncate">
                {scopeName(b)} · {b.period === "day" ? "today" : "this month"}
              </span>
              <div
                className="h-2 flex-1 overflow-hidden rounded-full bg-neutral-100 dark:bg-neutral-800"
                role="meter"
                aria-valuenow={b.spentUsd}
                aria-valuemax={b.limitUsd}
                aria-label={`${scopeName(b)} budget`}
              >
                <div
                  className={`h-full rounded-full ${b.exceeded ? "bg-red-500" : pct > 0.8 ? "bg-amber-500" : "bg-[var(--series-1)]"}`}
                  style={{ width: `${pct * 100}%` }}
                />
              </div>
              <span className="w-36 text-right tabular-nums">
                {formatUsd(b.spentUsd)} of {formatUsd(b.limitUsd)}
                {b.exceeded ? " · over" : ""}
              </span>
              <button
                type="button"
                className="text-xs text-neutral-500 hover:text-red-600"
                onClick={() => void save(list.filter((_, j) => j !== i).map(plain))}
              >
                Remove
              </button>
            </div>
          );
        })}
      </div>
      <form
        className="flex flex-wrap items-center gap-2 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          void save([...list.map(plain), draft]);
        }}
      >
        <select
          className={sel}
          value={draft.scope}
          onChange={(e) => setDraft({ ...draft, scope: e.target.value as BudgetConfig["scope"], id: undefined })}
          aria-label="Budget scope"
        >
          <option value="total">All API use</option>
          <option value="provider">One provider</option>
          <option value="project">One project</option>
        </select>
        {draft.scope === "provider" && (
          <select className={sel} value={draft.id ?? ""} onChange={(e) => setDraft({ ...draft, id: e.target.value || undefined })} aria-label="Provider">
            <option value="">Provider…</option>
            {[...new Set(["anthropic", "openai", ...providers])].map((p) => (
              <option key={p} value={p}>
                {providerLabel(p)}
              </option>
            ))}
          </select>
        )}
        {draft.scope === "project" && (
          <select className={sel} value={draft.id ?? ""} onChange={(e) => setDraft({ ...draft, id: e.target.value || undefined })} aria-label="Project">
            <option value="">Project…</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        )}
        <select className={sel} value={draft.period} onChange={(e) => setDraft({ ...draft, period: e.target.value as "day" | "month" })} aria-label="Period">
          <option value="day">per day</option>
          <option value="month">per month</option>
        </select>
        <label className="flex items-center gap-1">
          $
          <input
            type="number"
            min={0.01}
            step={0.01}
            value={draft.limitUsd}
            onChange={(e) => setDraft({ ...draft, limitUsd: Number(e.target.value) })}
            className={`${sel} w-24`}
            aria-label="Limit in dollars"
          />
        </label>
        <button
          type="submit"
          disabled={draft.scope !== "total" && !draft.id}
          className="rounded-lg bg-neutral-900 px-3 py-1 text-sm text-white disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-900"
        >
          Add budget
        </button>
        {error && <span className="text-red-600">{error}</span>}
      </form>
    </section>
  );
}

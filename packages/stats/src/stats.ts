// Usage statistics over usage_events (DESIGN.md §3.6). Everything is computed from the local database;
// nothing leaves the machine. Days are local-time days.
import type { DatabaseSync } from "node:sqlite";
import type { BudgetStatus, ConversationStats, StatsFilter, StatsOverview, StatsTotals, UsageEvent } from "@myllama/core";

type Row = Record<string, unknown>;

const TOTALS = `COUNT(*) AS calls,
  COALESCE(SUM(u.input_tokens),0) AS inputTokens,
  COALESCE(SUM(u.output_tokens),0) AS outputTokens,
  COALESCE(SUM(u.reasoning_tokens),0) AS reasoningTokens,
  COALESCE(SUM(u.cache_read_tokens),0) AS cacheReadTokens,
  COALESCE(SUM(u.cache_write_tokens),0) AS cacheWriteTokens,
  COALESCE(SUM(u.cost_usd),0) AS costUsd,
  COALESCE(SUM(u.estimated),0) AS estimatedCalls,
  COALESCE(SUM(CASE WHEN u.billing = 'api' AND u.cost_usd IS NULL THEN 1 ELSE 0 END),0) AS unpricedCalls`;

const FROM = "FROM usage_events u LEFT JOIN conversations c ON c.id = u.conversation_id";
const PROJECT = "COALESCE(u.project_id, c.project_id)";

function totals(r: Row | undefined): StatsTotals {
  const n = (k: string) => Number(r?.[k] ?? 0);
  return {
    calls: n("calls"),
    inputTokens: n("inputTokens"),
    outputTokens: n("outputTokens"),
    reasoningTokens: n("reasoningTokens"),
    cacheReadTokens: n("cacheReadTokens"),
    cacheWriteTokens: n("cacheWriteTokens"),
    costUsd: Math.round(n("costUsd") * 1e6) / 1e6,
    estimatedCalls: n("estimatedCalls"),
    unpricedCalls: n("unpricedCalls"),
  };
}

export function where(f: StatsFilter): { sql: string; params: Array<string | number> } {
  const parts: string[] = [];
  const params: Array<string | number> = [];
  if (f.from) {
    parts.push("date(u.ts, 'localtime') >= ?");
    params.push(f.from);
  }
  if (f.to) {
    parts.push("date(u.ts, 'localtime') <= ?");
    params.push(f.to);
  }
  if (f.provider) {
    parts.push("u.provider = ?");
    params.push(f.provider);
  }
  if (f.model) {
    parts.push("u.model_ref = ?");
    params.push(f.model);
  }
  if (f.project) {
    parts.push(`${PROJECT} = ?`);
    params.push(f.project);
  }
  if (f.kind) {
    parts.push("u.kind = ?");
    params.push(f.kind);
  }
  if (f.billing) {
    parts.push("u.billing = ?");
    params.push(f.billing);
  }
  return { sql: parts.length ? `WHERE ${parts.join(" AND ")}` : "", params };
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

const CONTEXT_BUCKETS: Array<[string, number]> = [
  ["< 2k", 2_000],
  ["2k–8k", 8_000],
  ["8k–32k", 32_000],
  ["32k+", Infinity],
];

/** A spending limit (config.yaml budgets): all API spending, one provider or one project, per day or month. */
export interface Budget {
  scope: "total" | "provider" | "project";
  id?: string;
  period: "day" | "month";
  limitUsd: number;
}

export class Stats {
  constructor(private readonly db: DatabaseSync) {}

  private all(sql: string, params: Array<string | number>): Row[] {
    return this.db.prepare(sql).all(...params) as Row[];
  }

  totals(f: StatsFilter): StatsTotals {
    const w = where(f);
    return totals(this.db.prepare(`SELECT ${TOTALS} ${FROM} ${w.sql}`).get(...w.params) as Row);
  }

  overview(f: StatsFilter, stackBy: "provider" | "model" = "provider"): StatsOverview {
    const w = where(f);
    const key = stackBy === "model" ? "u.model_ref" : "u.provider";
    const daily = this.all(
      `SELECT date(u.ts, 'localtime') AS day, ${key} AS key, COALESCE(SUM(u.input_tokens),0) AS inputTokens, COALESCE(SUM(u.output_tokens),0) AS outputTokens,
              COALESCE(SUM(u.cost_usd),0) AS costUsd, COUNT(*) AS calls
       ${FROM} ${w.sql} GROUP BY day, key ORDER BY day`,
      w.params,
    ).map((r) => ({
      day: r.day as string,
      key: r.key as string,
      inputTokens: Number(r.inputTokens),
      outputTokens: Number(r.outputTokens),
      costUsd: Number(r.costUsd),
      calls: Number(r.calls),
    }));

    const byProvider = this.all(
      `SELECT u.provider AS provider, u.billing AS billing, ${TOTALS} ${FROM} ${w.sql} GROUP BY u.provider, u.billing ORDER BY inputTokens + outputTokens DESC`,
      w.params,
    ).map((r) => ({ provider: r.provider as string, billing: r.billing as UsageEvent["billing"], ...totals(r) }));

    const byModel = this.all(
      `SELECT u.model_ref AS modelRef, u.billing AS billing, ${TOTALS} ${FROM} ${w.sql} GROUP BY u.model_ref ORDER BY inputTokens + outputTokens DESC`,
      w.params,
    ).map((r) => ({ modelRef: r.modelRef as string, billing: r.billing as UsageEvent["billing"], ...totals(r) }));

    const byKind = this.all(`SELECT u.kind AS kind, ${TOTALS} ${FROM} ${w.sql} GROUP BY u.kind ORDER BY inputTokens + outputTokens DESC`, w.params).map(
      (r) => ({
        kind: r.kind as UsageEvent["kind"],
        ...totals(r),
      }),
    );

    const topConversations = this.all(
      `SELECT u.conversation_id AS id, c.title AS title, ${PROJECT} AS projectId, c.deleted_at AS deletedAt,
              COALESCE(SUM(u.input_tokens + u.output_tokens),0) AS tokens, COALESCE(SUM(u.cost_usd),0) AS costUsd, COUNT(*) AS calls
       ${FROM} ${w.sql ? `${w.sql} AND` : "WHERE"} u.conversation_id IS NOT NULL
       GROUP BY u.conversation_id ORDER BY tokens DESC LIMIT 10`,
      w.params,
    ).map((r) => ({
      id: r.id as string,
      title: (r.title as string | null) ?? "(deleted chat)",
      deleted: !!r.deletedAt || !r.title,
      projectId: (r.projectId as string | null) ?? null,
      tokens: Number(r.tokens),
      costUsd: Number(r.costUsd),
      calls: Number(r.calls),
    }));

    const topProjects = this.all(
      `SELECT ${PROJECT} AS projectId, COALESCE(SUM(u.input_tokens + u.output_tokens),0) AS tokens, COALESCE(SUM(u.cost_usd),0) AS costUsd, COUNT(*) AS calls
       ${FROM} ${w.sql ? `${w.sql} AND` : "WHERE"} ${PROJECT} IS NOT NULL GROUP BY projectId ORDER BY tokens DESC LIMIT 10`,
      w.params,
    ).map((r) => ({ projectId: r.projectId as string, tokens: Number(r.tokens), costUsd: Number(r.costUsd), calls: Number(r.calls) }));

    // local models: speed and time to first token, overall and by how full the context was
    const local = this.all(
      `SELECT u.model_ref AS modelRef, u.output_tokens_per_sec AS tps, u.ttft_ms AS ttft, COALESCE(u.context_used_at_send, u.input_tokens) AS ctx
       ${FROM} ${w.sql ? `${w.sql} AND` : "WHERE"} u.billing = 'local' AND u.kind = 'chat'`,
      w.params,
    );
    const byLocal = new Map<string, Row[]>();
    for (const r of local) byLocal.set(r.modelRef as string, [...(byLocal.get(r.modelRef as string) ?? []), r]);
    const localPerf = [...byLocal.entries()]
      .map(([modelRef, rows]) => {
        const tps = rows.map((r) => r.tps as number | null).filter((x): x is number => typeof x === "number" && x > 0);
        const ttft = rows.map((r) => r.ttft as number | null).filter((x): x is number => typeof x === "number" && x >= 0);
        let lo = 0;
        const buckets = CONTEXT_BUCKETS.map(([label, hi]) => {
          const inB = rows.filter((r) => Number(r.ctx) >= lo && Number(r.ctx) < hi);
          lo = hi;
          const bt = inB.map((r) => r.tps as number | null).filter((x): x is number => typeof x === "number" && x > 0);
          const bf = inB.map((r) => r.ttft as number | null).filter((x): x is number => typeof x === "number" && x >= 0);
          return { label, calls: inB.length, medianTps: median(bt), medianTtftMs: median(bf) };
        });
        return { modelRef, calls: rows.length, medianTps: median(tps), medianTtftMs: median(ttft), buckets };
      })
      .sort((a, b) => b.calls - a.calls);

    const options = {
      // ordered by all-time use, independent of the filter, so chart colors stay with their entity
      providers: this.all("SELECT provider AS v FROM usage_events GROUP BY provider ORDER BY SUM(input_tokens + output_tokens) DESC, v", []).map(
        (r) => r.v as string,
      ),
      models: this.all("SELECT model_ref AS v FROM usage_events GROUP BY model_ref ORDER BY SUM(input_tokens + output_tokens) DESC, v", []).map(
        (r) => r.v as string,
      ),
      kinds: this.all("SELECT DISTINCT kind AS v FROM usage_events ORDER BY v", []).map((r) => r.v as string),
      projects: this.all(`SELECT DISTINCT ${PROJECT} AS v ${FROM} WHERE ${PROJECT} IS NOT NULL ORDER BY v`, []).map((r) => r.v as string),
    };

    return { filter: f, stackBy, totals: this.totals(f), daily, byProvider, byModel, byKind, topConversations, topProjects, localPerf, options };
  }

  /**
   * One chat: totals for the visible path, for every version in the chat (retries and edits cost too),
   * and for chats branched from it; per-answer details; context growth over the path.
   */
  conversation(conversationId: string, pathIds: string[], ownNodeIds: string[], branchIds: string[]): ConversationStats {
    const allRows = this.all(
      `SELECT u.node_id AS nodeId, u.kind AS kind, u.model_ref AS modelRef, u.input_tokens AS inputTokens, u.output_tokens AS outputTokens,
              u.reasoning_tokens AS reasoningTokens, u.cache_read_tokens AS cacheReadTokens, u.cache_write_tokens AS cacheWriteTokens,
              u.cost_usd AS costUsd, u.billing AS billing, u.estimated AS estimated, u.ts AS ts, u.context_used_at_send AS ctx,
              u.context_window AS window, u.segments AS segments, u.ttft_ms AS ttftMs, u.output_tokens_per_sec AS tps, u.duration_ms AS durationMs
       FROM usage_events u WHERE u.conversation_id = ? ORDER BY u.ts`,
      [conversationId],
    );
    const sum = (rows: Row[]): StatsTotals =>
      totals({
        calls: rows.length,
        inputTokens: rows.reduce((n, r) => n + Number(r.inputTokens), 0),
        outputTokens: rows.reduce((n, r) => n + Number(r.outputTokens), 0),
        reasoningTokens: rows.reduce((n, r) => n + Number(r.reasoningTokens ?? 0), 0),
        cacheReadTokens: rows.reduce((n, r) => n + Number(r.cacheReadTokens ?? 0), 0),
        cacheWriteTokens: rows.reduce((n, r) => n + Number(r.cacheWriteTokens ?? 0), 0),
        costUsd: rows.reduce((n, r) => n + Number(r.costUsd ?? 0), 0),
        estimatedCalls: rows.filter((r) => r.estimated).length,
        unpricedCalls: rows.filter((r) => r.billing === "api" && r.costUsd === null).length,
      });
    const onPath = new Set(pathIds);
    const own = new Set(ownNodeIds);
    // calls with no node (e.g. compaction) belong to the chat as a whole
    const pathRows = allRows.filter((r) => !r.nodeId || onPath.has(r.nodeId as string));
    const byKind: Record<string, number> = {};
    for (const r of allRows) byKind[r.kind as string] = (byKind[r.kind as string] ?? 0) + 1;

    const perNode: ConversationStats["perNode"] = {};
    for (const r of allRows) {
      const id = r.nodeId as string | null;
      if (!id) continue;
      const cur = (perNode[id] ??= { calls: 0, kinds: {}, inputTokens: 0, outputTokens: 0, costUsd: 0, priced: true });
      cur.calls++;
      cur.kinds[r.kind as string] = (cur.kinds[r.kind as string] ?? 0) + 1;
      cur.inputTokens += Number(r.inputTokens);
      cur.outputTokens += Number(r.outputTokens);
      cur.costUsd += Number(r.costUsd ?? 0);
      if (r.billing === "api" && r.costUsd === null) cur.priced = false;
    }

    const growth = allRows
      .filter((r) => r.kind === "chat" && r.nodeId && onPath.has(r.nodeId as string))
      .map((r) => ({
        nodeId: r.nodeId as string,
        ts: r.ts as string,
        modelRef: r.modelRef as string,
        inputTokens: Number(r.inputTokens),
        contextWindow: (r.window as number | null) ?? null,
        segments: typeof r.segments === "string" ? (JSON.parse(r.segments) as Record<string, number>) : null,
      }))
      .sort((a, b) => pathIds.indexOf(a.nodeId) - pathIds.indexOf(b.nodeId));

    const branches = branchIds.length
      ? totals(
          this.db.prepare(`SELECT ${TOTALS} FROM usage_events u WHERE u.conversation_id IN (${branchIds.map(() => "?").join(",")})`).get(...branchIds) as Row,
        )
      : null;

    return {
      path: sum(pathRows),
      all: sum(allRows.filter((r) => !r.nodeId || own.has(r.nodeId as string) || onPath.has(r.nodeId as string))),
      branches: branches?.calls ? { ...branches, chats: branchIds.length } : null,
      byKind,
      perNode,
      growth,
    };
  }

  budgets(budgets: Budget[], now = new Date()): BudgetStatus[] {
    const pad = (n: number) => String(n).padStart(2, "0");
    const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const month = day.slice(0, 7);
    return budgets.map((b, index) => {
      const f: StatsFilter = { from: b.period === "day" ? day : `${month}-01`, to: day, billing: "api" };
      if (b.scope === "provider") f.provider = b.id;
      if (b.scope === "project") f.project = b.id;
      const spent = this.totals(f).costUsd;
      return { ...b, index, spentUsd: spent, remainingUsd: Math.max(0, b.limitUsd - spent), exceeded: spent >= b.limitUsd };
    });
  }

  events(f: StatsFilter, limit = 100_000): Row[] {
    const w = where(f);
    return this.all(
      `SELECT u.ts, u.provider, u.model_ref AS model, u.kind, u.billing, u.conversation_id AS conversation, c.title AS conversationTitle, ${PROJECT} AS project,
              u.input_tokens AS inputTokens, u.output_tokens AS outputTokens, u.reasoning_tokens AS reasoningTokens, u.cache_read_tokens AS cacheReadTokens,
              u.cache_write_tokens AS cacheWriteTokens, u.cost_usd AS costUsd, u.ttft_ms AS ttftMs, u.duration_ms AS durationMs,
              u.output_tokens_per_sec AS tokensPerSec, u.context_window AS contextWindow, u.context_used_at_send AS contextUsedAtSend, u.estimated
       ${FROM} ${w.sql} ORDER BY u.ts LIMIT ${Math.max(1, Math.min(limit, 1_000_000))}`,
      w.params,
    );
  }
}

export function toCsv(rows: Row[]): string {
  if (!rows.length) return "";
  const cols = Object.keys(rows[0]!);
  const esc = (v: unknown) => {
    if (v === null || v === undefined) return "";
    const s = String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return `${[cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n")}\n`;
}

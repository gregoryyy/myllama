// Small SVG charts for the Stats views, following the dataviz method: categorical hues in a fixed
// order that follows the entity (never its rank), at most 8 series (the rest fold into "Other"),
// thin marks with 2px surface gaps, rounded data ends, recessive grid, a legend for 2+ series,
// a hover tooltip on every chart, and a table view.
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

export const OTHER = "Other";

export function seriesColor(i: number): string {
  return i < 8 ? `var(--series-${i + 1})` : "var(--series-other)";
}

/** Keep the 7 largest keys and fold the rest into "Other" (8 slots in all). Colors follow `order`. */
export function foldKeys(totals: Map<string, number>, max = 8): { keys: string[]; fold: (k: string) => string } {
  const sorted = [...totals.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  if (sorted.length <= max) return { keys: sorted, fold: (k) => k };
  const keep = new Set(sorted.slice(0, max - 1));
  return { keys: [...sorted.slice(0, max - 1), OTHER], fold: (k) => (keep.has(k) ? k : OTHER) };
}

function useWidth(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(640);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, Math.floor(e!.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

export function Legend({ keys, label, colorOf }: { keys: string[]; label?: (k: string) => string; colorOf: (k: string) => string }) {
  if (keys.length < 2) return null;
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-neutral-600 dark:text-neutral-400">
      {keys.map((k) => (
        <span key={k} className="flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: colorOf(k) }} />
          {label ? label(k) : k}
        </span>
      ))}
    </div>
  );
}

function Tooltip({ x, y, width, children }: { x: number; y: number; width: number; children: ReactNode }) {
  const left = Math.min(Math.max(0, x + 12), width - 200);
  return (
    <div
      className="pointer-events-none absolute z-10 w-48 rounded-lg border border-neutral-200 bg-white px-2.5 py-2 text-xs shadow-lg dark:border-neutral-700 dark:bg-neutral-900"
      style={{ left, top: Math.max(0, y - 10) }}
    >
      {children}
    </div>
  );
}

export interface BarRow {
  label: string;
  /** short axis label */
  short?: string;
  values: Record<string, number>;
}

/** Stacked columns (e.g. tokens per day by provider). */
export function StackedBars({
  rows,
  keys,
  colorOf,
  keyLabel,
  format,
  height = 200,
  title,
}: {
  rows: BarRow[];
  keys: string[];
  colorOf: (k: string) => string;
  keyLabel?: (k: string) => string;
  format: (n: number) => string;
  height?: number;
  title: string;
}) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const padL = 48;
  const padB = 22;
  const padT = 8;
  const plotW = width - padL - 4;
  const plotH = height - padB - padT;
  const totals = rows.map((r) => keys.reduce((n, k) => n + (r.values[k] ?? 0), 0));
  const max = niceMax(Math.max(0, ...totals));
  const band = rows.length ? plotW / rows.length : plotW;
  const barW = Math.max(2, Math.min(36, band - 4));
  const y = (v: number) => padT + plotH - (v / max) * plotH;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max);
  const every = Math.max(1, Math.ceil(rows.length / Math.max(1, Math.floor(plotW / 56))));

  return (
    <figure className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <figcaption className="text-sm font-medium">{title}</figcaption>
        <div className="flex-1" />
        <button type="button" onClick={() => setTable((t) => !t)} className="text-xs text-neutral-500 hover:underline">
          {table ? "Chart" : "Table"}
        </button>
      </div>
      <Legend keys={keys} label={keyLabel} colorOf={colorOf} />
      {table ? (
        <div className="max-h-72 overflow-auto">
          <table className="w-full text-xs">
            <thead className="text-neutral-500">
              <tr>
                <th className="py-1 text-left font-medium" />
                {keys.map((k) => (
                  <th key={k} className="py-1 text-right font-medium">
                    {keyLabel ? keyLabel(k) : k}
                  </th>
                ))}
                <th className="py-1 text-right font-medium">Total</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.label} className="border-t border-neutral-100 dark:border-neutral-800">
                  <td className="py-1">{r.label}</td>
                  {keys.map((k) => (
                    <td key={k} className="py-1 text-right tabular-nums">
                      {r.values[k] ? format(r.values[k]!) : ""}
                    </td>
                  ))}
                  <td className="py-1 text-right font-medium tabular-nums">{format(totals[i]!)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        // biome-ignore lint/a11y/noStaticElementInteractions: hover readout; the table view shows the same numbers
        <div ref={ref} className="relative" onMouseLeave={() => setHover(null)}>
          {rows.length === 0 ? (
            <div className="flex items-center justify-center text-sm text-neutral-500" style={{ height }}>
              No usage in this range
            </div>
          ) : (
            <svg width={width} height={height} role="img" aria-label={title}>
              {ticks.map((t) => (
                <g key={t}>
                  <line x1={padL} x2={width} y1={y(t)} y2={y(t)} stroke="var(--chart-grid)" strokeWidth={1} />
                  <text x={padL - 6} y={y(t) + 3} textAnchor="end" fontSize={10} fill="var(--chart-axis)">
                    {format(t)}
                  </text>
                </g>
              ))}
              {rows.map((r, i) => {
                const x = padL + i * band + (band - barW) / 2;
                let acc = 0;
                const present = keys.filter((k) => (r.values[k] ?? 0) > 0);
                return (
                  <g key={r.label} opacity={hover === null || hover === i ? 1 : 0.55}>
                    {present.map((k, j) => {
                      const v = r.values[k]!;
                      const y0 = y(acc);
                      acc += v;
                      const y1 = y(acc);
                      const h = Math.max(0, y0 - y1 - (j < present.length - 1 ? 2 : 0)); // 2px gap between segments
                      const top = j === present.length - 1;
                      const rr = top ? Math.min(4, h, barW / 2) : 0;
                      return (
                        <path
                          key={k}
                          d={`M${x},${y0} V${y0 - h + rr} Q${x},${y0 - h} ${x + rr},${y0 - h} H${x + barW - rr} Q${x + barW},${y0 - h} ${x + barW},${y0 - h + rr} V${y0} Z`}
                          fill={colorOf(k)}
                        />
                      );
                    })}
                    {i % every === 0 && (
                      <text x={x + barW / 2} y={height - 6} textAnchor="middle" fontSize={10} fill="var(--chart-axis)">
                        {r.short ?? r.label}
                      </text>
                    )}
                    {/* biome-ignore lint/a11y/noStaticElementInteractions: hit target for the hover readout, the whole column */}
                    <rect x={padL + i * band} y={padT} width={band} height={plotH} fill="transparent" onMouseEnter={() => setHover(i)} />
                  </g>
                );
              })}
              <line x1={padL} x2={width} y1={y(0)} y2={y(0)} stroke="var(--chart-axis)" strokeWidth={1} />
            </svg>
          )}
          {hover !== null && rows[hover] && (
            <Tooltip x={padL + hover * band + band / 2} y={padT} width={width}>
              <div className="mb-1 font-medium">{rows[hover]!.label}</div>
              {keys
                .filter((k) => rows[hover]!.values[k])
                .map((k) => (
                  <div key={k} className="flex items-center gap-1.5">
                    <span className="inline-block h-2 w-2 rounded-sm" style={{ background: colorOf(k) }} />
                    <span className="min-w-0 flex-1 truncate">{keyLabel ? keyLabel(k) : k}</span>
                    <span className="tabular-nums">{format(rows[hover]!.values[k]!)}</span>
                  </div>
                ))}
              <div className="mt-1 flex justify-between border-t border-neutral-100 pt-1 font-medium dark:border-neutral-800">
                <span>Total</span>
                <span className="tabular-nums">{format(totals[hover]!)}</span>
              </div>
            </Tooltip>
          )}
        </div>
      )}
    </figure>
  );
}

export interface AreaPoint {
  label: string;
  values: Record<string, number>;
  /** vertical marker before this point, e.g. "compacted" or a model switch */
  marker?: string;
}

/** Stacked area over ordered points (e.g. context size per turn by part), with markers and a crosshair. */
export function StackedArea({
  points,
  keys,
  colorOf,
  keyLabel,
  format,
  height = 180,
  title,
  limit,
}: {
  points: AreaPoint[];
  keys: string[];
  colorOf: (k: string) => string;
  keyLabel?: (k: string) => string;
  format: (n: number) => string;
  height?: number;
  title: string;
  /** a reference line (e.g. the context window) */
  limit?: { value: number; label: string } | null;
}) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const padL = 44;
  const padB = 18;
  const padT = 10;
  const plotW = width - padL - 8;
  const plotH = height - padB - padT;
  const totals = points.map((p) => keys.reduce((n, k) => n + (p.values[k] ?? 0), 0));
  const max = niceMax(Math.max(0, ...totals, limit && limit.value < Math.max(...totals, 0) * 3 ? limit.value : 0));
  const x = (i: number) => padL + (points.length <= 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
  const y = (v: number) => padT + plotH - (v / max) * plotH;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs only when the listed values change, on purpose
  const layers = useMemo(() => {
    const out: Array<{ key: string; d: string; line: string }> = [];
    const base = points.map(() => 0);
    for (const k of keys) {
      const top = points.map((p, i) => base[i]! + (p.values[k] ?? 0));
      if (top.every((t, i) => t === base[i])) continue;
      const up = top.map((t, i) => `${x(i)},${y(t)}`);
      const down = base.map((b, i) => `${x(i)},${y(b)}`).reverse();
      out.push({ key: k, d: `M${up.join(" L")} L${down.join(" L")} Z`, line: `M${up.join(" L")}` });
      top.forEach((t, i) => (base[i] = t));
    }
    return out;
  }, [points, keys, width, max]);

  return (
    <figure className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <figcaption className="text-sm font-medium">{title}</figcaption>
        <div className="flex-1" />
        <button type="button" onClick={() => setTable((t) => !t)} className="text-xs text-neutral-500 hover:underline">
          {table ? "Chart" : "Table"}
        </button>
      </div>
      <Legend keys={keys.filter((k) => layers.some((l) => l.key === k))} label={keyLabel} colorOf={colorOf} />
      {table ? (
        <div className="max-h-64 overflow-auto">
          <table className="w-full text-xs">
            <tbody>
              {points.map((p, i) => (
                <tr key={i} className="border-t border-neutral-100 dark:border-neutral-800">
                  <td className="py-1">
                    {p.label}
                    {p.marker ? <span className="ml-1 text-neutral-500">({p.marker})</span> : null}
                  </td>
                  <td className="py-1 text-right font-medium tabular-nums">{format(totals[i]!)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        // biome-ignore lint/a11y/noStaticElementInteractions: hover readout; the table view shows the same numbers
        <div
          ref={ref}
          className="relative"
          onMouseMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const px = e.clientX - r.left;
            if (!points.length) return;
            const i = points.length === 1 ? 0 : Math.round(((px - padL) / plotW) * (points.length - 1));
            setHover(Math.max(0, Math.min(points.length - 1, i)));
          }}
          onMouseLeave={() => setHover(null)}
        >
          {points.length === 0 ? (
            <div className="flex items-center justify-center text-sm text-neutral-500" style={{ height }}>
              No answers with recorded context yet
            </div>
          ) : (
            <svg width={width} height={height} role="img" aria-label={title}>
              {[0, 0.5, 1].map((t) => (
                <g key={t}>
                  <line x1={padL} x2={width - 8} y1={y(t * max)} y2={y(t * max)} stroke="var(--chart-grid)" />
                  <text x={padL - 6} y={y(t * max) + 3} textAnchor="end" fontSize={10} fill="var(--chart-axis)">
                    {format(t * max)}
                  </text>
                </g>
              ))}
              {layers.map((l) => (
                <g key={l.key}>
                  <path d={l.d} fill={colorOf(l.key)} fillOpacity={0.28} />
                  <path d={l.line} fill="none" stroke={colorOf(l.key)} strokeWidth={2} strokeLinejoin="round" />
                </g>
              ))}
              {limit && limit.value <= max && (
                <g>
                  <line x1={padL} x2={width - 8} y1={y(limit.value)} y2={y(limit.value)} stroke="var(--chart-axis)" strokeDasharray="4 3" />
                  <text x={width - 10} y={y(limit.value) - 4} textAnchor="end" fontSize={10} fill="var(--chart-axis)">
                    {limit.label}
                  </text>
                </g>
              )}
              {points.map((p, i) =>
                p.marker ? (
                  <g key={i}>
                    <line x1={x(i)} x2={x(i)} y1={padT} y2={padT + plotH} stroke="var(--chart-axis)" strokeDasharray="2 3" />
                    <text x={x(i) + 3} y={padT + 9} fontSize={9} fill="var(--chart-axis)">
                      {p.marker}
                    </text>
                  </g>
                ) : null,
              )}
              {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={padT} y2={padT + plotH} stroke="var(--chart-axis)" />}
              {hover !== null && <circle cx={x(hover)} cy={y(totals[hover]!)} r={4} fill="var(--chart-surface)" stroke="currentColor" strokeWidth={2} />}
              <text x={padL} y={height - 4} fontSize={10} fill="var(--chart-axis)">
                {points[0]!.label}
              </text>
              {points.length > 1 && (
                <text x={width - 8} y={height - 4} textAnchor="end" fontSize={10} fill="var(--chart-axis)">
                  {points.at(-1)!.label}
                </text>
              )}
            </svg>
          )}
          {hover !== null && points[hover] && (
            <Tooltip x={x(hover)} y={padT} width={width}>
              <div className="mb-1 font-medium">
                {points[hover]!.label}
                {points[hover]!.marker ? <span className="font-normal text-neutral-500"> · {points[hover]!.marker}</span> : null}
              </div>
              {keys
                .filter((k) => points[hover]!.values[k])
                .map((k) => (
                  <div key={k} className="flex items-center gap-1.5">
                    <span className="inline-block h-2 w-2 rounded-sm" style={{ background: colorOf(k) }} />
                    <span className="min-w-0 flex-1 truncate">{keyLabel ? keyLabel(k) : k}</span>
                    <span className="tabular-nums">{format(points[hover]!.values[k]!)}</span>
                  </div>
                ))}
              <div className="mt-1 flex justify-between border-t border-neutral-100 pt-1 font-medium dark:border-neutral-800">
                <span>Total</span>
                <span className="tabular-nums">{format(totals[hover]!)}</span>
              </div>
            </Tooltip>
          )}
        </div>
      )}
    </figure>
  );
}

export function StatTile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-xl border border-neutral-200 px-4 py-3 dark:border-neutral-800">
      <div className="text-xs text-neutral-500">{label}</div>
      <div className="mt-0.5 text-xl font-semibold tabular-nums">{value}</div>
      {note && <div className="mt-0.5 text-xs text-neutral-500">{note}</div>}
    </div>
  );
}

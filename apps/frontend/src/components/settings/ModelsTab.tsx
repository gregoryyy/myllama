// The Models tab: per-model overrides (context window, output, temperature, keep-alive).
import { EFFORTS, type Effort, type ModelInfo, type SettingsOp, type SettingsView } from "@myllama/core";
import { useEffect, useMemo, useState } from "react";
import { api } from "../../api.ts";
import { formatTokens, providerLabel } from "../../util.ts";
import { btn, btnPrimary } from "../ui/ui.tsx";
import { ErrorNote, Section, input, useSettingsAction } from "./settingsKit.tsx";

type OverrideDraft = {
  numCtx: string;
  keepAlive: string;
  contextWindow: string;
  maxOutputTokens: string;
  temperature: string;
  inputPerMTok: string;
  outputPerMTok: string;
  effortLevels: Effort[] | null;
};

function draftFrom(o: Record<string, unknown> | undefined): OverrideDraft {
  const s = (v: unknown) => (v === undefined || v === null ? "" : String(v));
  const pricing = (o?.pricing ?? {}) as Record<string, unknown>;
  return {
    numCtx: s(o?.numCtx),
    keepAlive: s(o?.keepAlive),
    contextWindow: s(o?.contextWindow),
    maxOutputTokens: s(o?.maxOutputTokens),
    temperature: s(o?.temperature),
    inputPerMTok: s(pricing.inputPerMTok),
    outputPerMTok: s(pricing.outputPerMTok),
    effortLevels: Array.isArray(o?.effortLevels) ? (o!.effortLevels as Effort[]) : null,
  };
}

function overrideFrom(d: OverrideDraft, m: ModelInfo): Record<string, unknown> {
  const n = (v: string) => (v.trim() === "" ? undefined : Number(v));
  const out: Record<string, unknown> = {};
  if (m.provider === "ollama") {
    if (n(d.numCtx) !== undefined) out.numCtx = Math.round(n(d.numCtx)!);
    if (d.keepAlive.trim()) out.keepAlive = d.keepAlive.trim();
  } else if (n(d.contextWindow) !== undefined) out.contextWindow = Math.round(n(d.contextWindow)!);
  if (n(d.maxOutputTokens) !== undefined) out.maxOutputTokens = Math.round(n(d.maxOutputTokens)!);
  if (n(d.temperature) !== undefined) out.temperature = n(d.temperature);
  if (d.effortLevels) out.effortLevels = d.effortLevels;
  if (n(d.inputPerMTok) !== undefined || n(d.outputPerMTok) !== undefined)
    out.pricing = { inputPerMTok: n(d.inputPerMTok) ?? 0, outputPerMTok: n(d.outputPerMTok) ?? 0 };
  return out;
}

function ModelRow({ m, override }: { m: ModelInfo; override: Record<string, unknown> | undefined }) {
  const { run, error, busy } = useSettingsAction();
  const [open, setOpen] = useState(false);
  const [d, setD] = useState(() => draftFrom(override));
  useEffect(() => setD(draftFrom(override)), [override]);
  const upd = (k: keyof OverrideDraft, v: string) => setD((x) => ({ ...x, [k]: v }));
  const save = async () => {
    const value = overrideFrom(d, m);
    const op: SettingsOp = Object.keys(value).length ? { path: ["overrides", m.ref], value } : { path: ["overrides", m.ref], delete: true };
    if (await run(() => api.patchSettings("models", [op]))) setOpen(false);
  };
  const levels = m.capabilities.effortLevels;
  const small = "w-full rounded-md border border-neutral-200 bg-white px-2 py-1 text-sm dark:border-neutral-700 dark:bg-neutral-900";
  const numField = (k: keyof OverrideDraft, label: string, placeholder?: string) => (
    <label className="block text-xs text-neutral-500">
      {label}
      <input
        aria-label={`${m.ref} ${label}`}
        className={small}
        type="number"
        value={d[k] as string}
        placeholder={placeholder}
        onChange={(e) => upd(k, e.target.value)}
      />
    </label>
  );

  return (
    <div className="border-b border-neutral-100 py-2 last:border-0 dark:border-neutral-800">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm">
            {m.displayName}
            {override && <span className="ml-2 rounded bg-blue-50 px-1.5 py-0.5 text-xs text-blue-700 dark:bg-blue-950/50 dark:text-blue-300">customized</span>}
          </div>
          <div className="truncate text-xs text-neutral-500">
            {[m.ref, m.contextWindow ? `${formatTokens(m.contextWindow)} ctx` : "context unknown", levels.length ? `effort: ${levels.join("/")}` : null]
              .filter(Boolean)
              .join(" · ")}
          </div>
        </div>
        <button type="button" className={btn} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? "Close" : "Customize"}
        </button>
      </div>
      {open && (
        <div className="mt-3 space-y-3 rounded-lg bg-neutral-50 p-3 dark:bg-neutral-900">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {m.provider === "ollama" ? (
              <>
                {numField("numCtx", "Context (num_ctx)", m.contextWindow ? String(m.contextWindow) : undefined)}
                <label className="block text-xs text-neutral-500">
                  Keep alive
                  <input
                    aria-label={`${m.ref} keep alive`}
                    className={small}
                    value={d.keepAlive}
                    placeholder="5m"
                    onChange={(e) => upd("keepAlive", e.target.value)}
                  />
                </label>
              </>
            ) : (
              numField("contextWindow", "Context window", m.contextWindow ? String(m.contextWindow) : undefined)
            )}
            {numField("maxOutputTokens", "Max output", m.maxOutput ? String(m.maxOutput) : undefined)}
            {m.provider !== "anthropic" && numField("temperature", "Temperature")}
            {numField("inputPerMTok", "$ / 1M in")}
            {numField("outputPerMTok", "$ / 1M out")}
          </div>
          <div>
            <div className="mb-1 text-xs text-neutral-500">Effort levels {d.effortLevels ? "(custom)" : "(detected)"}</div>
            <div className="flex flex-wrap gap-3">
              {EFFORTS.map((e) => {
                const current = d.effortLevels ?? levels;
                return (
                  <label key={e} className="flex items-center gap-1 text-sm">
                    <input
                      type="checkbox"
                      checked={current.includes(e)}
                      onChange={(ev) => {
                        const next = ev.target.checked ? [...current, e] : current.filter((x) => x !== e);
                        setD((x) => ({ ...x, effortLevels: EFFORTS.filter((l) => next.includes(l)) }));
                      }}
                    />
                    {e}
                  </label>
                );
              })}
              {d.effortLevels && (
                <button type="button" className="text-xs underline" onClick={() => setD((x) => ({ ...x, effortLevels: null }))}>
                  use detected
                </button>
              )}
            </div>
          </div>
          {error && <ErrorNote>{error}</ErrorNote>}
          <div className="flex gap-2">
            <button type="button" className={btnPrimary} onClick={save} disabled={busy}>
              Save
            </button>
            {override && (
              <button
                type="button"
                className={btn}
                disabled={busy}
                onClick={() => void run(() => api.patchSettings("models", [{ path: ["overrides", m.ref], delete: true }]))}
              >
                Reset to detected
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function ModelsTab({ view, models }: { view: SettingsView; models: ModelInfo[] }) {
  const [q, setQ] = useState("");
  const chat = useMemo(() => models.filter((m) => m.capabilities.chat && m.ref.toLowerCase().includes(q.toLowerCase())), [models, q]);
  const groups = useMemo(() => {
    const g = new Map<string, ModelInfo[]>();
    for (const m of chat) g.set(m.provider, [...(g.get(m.provider) ?? []), m]);
    return [...g];
  }, [chat]);
  return (
    <div>
      <p className="mb-3 text-sm text-neutral-500">
        Overrides are saved to models.yaml. Use them for a larger Ollama context, a context window or pricing the provider doesn't report, or to change which
        effort levels a model offers.
      </p>
      <input aria-label="Filter models" className={`${input} mb-4`} placeholder="Filter models" value={q} onChange={(e) => setQ(e.target.value)} />
      {groups.length === 0 && <p className="text-sm text-neutral-500">No models. Check the Providers tab.</p>}
      {groups.map(([provider, list]) => (
        <Section key={provider} title={providerLabel(provider)}>
          <div>
            {list.map((m) => (
              <ModelRow key={m.ref} m={m} override={view.modelOverrides[m.ref]} />
            ))}
          </div>
        </Section>
      ))}
    </div>
  );
}

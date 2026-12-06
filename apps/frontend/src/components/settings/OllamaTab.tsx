// Settings → Ollama (DESIGN.md §1.2, M7): everything you'd otherwise do with the ollama CLI.
// Running models with memory use and Unload; Pull with live progress (keeps going if you leave the
// page), also GGUF models from Hugging Face (M25); installed models with Load, Duplicate, Rename,
// Create variant (Modelfile) and Delete.
import { formatTokens, type OllamaInstalled, type OllamaPullJob } from "@myllama/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { api } from "../../api.ts";
import { formatBytes } from "../../util.ts";
import { input } from "../ui/ui.tsx";
import { HuggingFacePull } from "./HuggingFacePull.tsx";

const btn =
  "rounded-md border border-neutral-200 px-2 py-0.5 text-xs hover:bg-neutral-100 disabled:opacity-40 dark:border-neutral-700 dark:hover:bg-neutral-800";

function until(iso?: string): string {
  if (!iso) return "";
  const ms = Date.parse(iso) - Date.now();
  if (!Number.isFinite(ms) || ms > 1e11) return "stays loaded";
  if (ms <= 0) return "unloading";
  const m = Math.round(ms / 60_000);
  return m < 1 ? "unloads in < 1 min" : m < 120 ? `unloads in ${m} min` : `unloads in ${Math.round(m / 60)} h`;
}

type Dialog = { kind: "copy" | "rename"; model: string } | { kind: "variant"; model: string } | null;

export function OllamaTab() {
  const qc = useQueryClient();
  const models = useQuery({ queryKey: ["ollama", "models"], queryFn: api.ollamaModels, refetchInterval: 30_000 });
  const running = useQuery({ queryKey: ["ollama", "ps"], queryFn: api.ollamaRunning, refetchInterval: 5000 });
  const pulls = useQuery({ queryKey: ["ollama", "pulls"], queryFn: api.ollamaPulls });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [pullName, setPullName] = useState("");
  const [dialog, setDialog] = useState<Dialog>(null);
  const [filter, setFilter] = useState("");

  /** Start pulling a model (a library name, or hf.co/<repo>:<quant>); the progress shows below. */
  const pull = (name: string, then?: () => void) =>
    void act("pull", async () => {
      const job = await api.ollamaPull(name);
      qc.setQueryData<OllamaPullJob[]>(["ollama", "pulls"], (l = []) => [job, ...l.filter((j) => j.id !== job.id)]);
      then?.();
    });
  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ["ollama"] });
      void qc.invalidateQueries({ queryKey: ["models"] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const loaded = useMemo(() => new Set((running.data ?? []).map((r) => r.name)), [running.data]);
  const list = (models.data ?? []).filter((m) => !filter || m.name.toLowerCase().includes(filter.toLowerCase()));
  const totalSize = (models.data ?? []).reduce((n, m) => n + m.size, 0);

  if (models.isError) {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
        Can't reach Ollama. Start it with <code>ollama serve</code>, or check its address in Settings → Providers.
        <details className="mt-1 text-xs opacity-80">
          <summary className="cursor-pointer">Details</summary>
          <code className="break-all">{(models.error as Error).message}</code>
        </details>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          {error}
        </div>
      )}

      <section>
        <h2 className="mb-1 font-medium">Running</h2>
        <p className="mb-2 text-xs text-neutral-500">Models loaded in memory now. Ollama unloads them after a while; Unload frees the memory right away.</p>
        {(running.data ?? []).length === 0 && <p className="text-sm text-neutral-500">Nothing loaded.</p>}
        <div className="flex flex-col gap-1">
          {(running.data ?? []).map((r) => (
            <div
              key={r.name}
              className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-neutral-200 px-3 py-2 text-sm dark:border-neutral-800"
            >
              <span className="font-medium">{r.name}</span>
              <span className="text-xs text-neutral-500">
                {formatBytes(r.size)} in memory{r.sizeVram && r.sizeVram < r.size ? ` (${formatBytes(r.sizeVram)} on the GPU)` : ""}
                {r.contextLength ? ` · context ${formatTokens(r.contextLength)}` : ""} · {until(r.expiresAt)}
              </span>
              <div className="flex-1" />
              <button
                type="button"
                className={btn}
                disabled={busy === `unload:${r.name}`}
                onClick={() => void act(`unload:${r.name}`, () => api.ollamaUnload(r.name))}
              >
                {busy === `unload:${r.name}` ? "Unloading…" : "Unload"}
              </button>
            </div>
          ))}
        </div>
      </section>

      <section>
        <h2 className="mb-1 font-medium">Pull a model</h2>
        <p className="mb-2 text-xs text-neutral-500">
          Name and tag as on{" "}
          <a href="https://ollama.com/library" target="_blank" rel="noopener noreferrer" className="underline">
            ollama.com/library
          </a>
          , e.g. <code>qwen3:8b</code>. Pulling an installed model updates it. Downloads keep going if you leave this page.
        </p>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (pullName.trim()) pull(pullName.trim(), () => setPullName(""));
          }}
        >
          <input
            value={pullName}
            onChange={(e) => setPullName(e.target.value)}
            placeholder="model:tag"
            className={`${input} w-72`}
            aria-label="Model to pull"
          />
          <button
            type="submit"
            disabled={!pullName.trim() || busy === "pull"}
            className="rounded-lg bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-900"
          >
            Pull
          </button>
          <a
            href={`https://ollama.com/search${pullName.trim() ? `?q=${encodeURIComponent(pullName.trim().split(":")[0]!)}` : ""}`}
            target="_blank"
            rel="noopener noreferrer"
            className="self-center text-sm text-neutral-500 underline decoration-neutral-300 underline-offset-2 hover:text-neutral-800 dark:decoration-neutral-600 dark:hover:text-neutral-200"
            title="Find models on ollama.com (searches for what you typed)"
          >
            Search Ollama ↗
          </a>
        </form>
        <HuggingFacePull busy={busy === "pull"} onPull={(name) => pull(name)} />
        <div className="mt-2 flex flex-col gap-1.5">
          {(pulls.data ?? []).map((j) => (
            <PullRow key={j.id} job={j} onCancel={() => void act(`cancel:${j.id}`, () => api.ollamaCancelPull(j.id))} />
          ))}
        </div>
      </section>

      <section>
        <div className="mb-2 flex flex-wrap items-baseline gap-3">
          <h2 className="font-medium">Installed</h2>
          <span className="text-xs text-neutral-500">{models.data ? `${models.data.length} models · ${formatBytes(totalSize)}` : "Loading…"}</span>
          <div className="flex-1" />
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter" className={`${input} w-48 py-1`} aria-label="Filter models" />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-xs text-neutral-500">
              <tr className="text-left">
                <th className="py-1 pr-3 font-medium">Model</th>
                <th className="py-1 pr-3 font-medium">Size</th>
                <th className="py-1 pr-3 font-medium">Params · quant</th>
                <th className="py-1 pr-3 font-medium">Can</th>
                <th className="hidden py-1 pr-3 font-medium lg:table-cell">Modified</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((m) => (
                <InstalledRow
                  key={m.name}
                  m={m}
                  loaded={loaded.has(m.name)}
                  busy={busy}
                  onLoad={() => void act(`load:${m.name}`, () => api.ollamaLoad(m.name))}
                  onUnload={() => void act(`unload:${m.name}`, () => api.ollamaUnload(m.name))}
                  onDialog={setDialog}
                  onDelete={() => {
                    if (confirm(`Delete ${m.name} (${formatBytes(m.size)})? Chats that used it keep their answers.`))
                      void act(`delete:${m.name}`, () => api.ollamaDelete(m.name));
                  }}
                />
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {dialog &&
        (dialog.kind === "variant" ? (
          <VariantDialog model={dialog.model} onClose={() => setDialog(null)} onDone={() => void qc.invalidateQueries({ queryKey: ["ollama"] })} />
        ) : (
          <CopyDialog
            kind={dialog.kind}
            model={dialog.model}
            onClose={() => setDialog(null)}
            onSubmit={(dest) => act(`copy:${dialog.model}`, () => api.ollamaCopy(dialog.model, dest, dialog.kind === "rename")).then(() => setDialog(null))}
          />
        ))}
    </div>
  );
}

function PullRow({ job, onCancel }: { job: OllamaPullJob; onCancel: () => void }) {
  const pct = job.total ? Math.min(1, job.completed / job.total) : 0;
  const [speed, setSpeed] = useState<{ at: number; bytes: number; rate: number } | null>(null);
  useEffect(() => {
    setSpeed((s) => {
      const now = Date.now();
      if (!s) return { at: now, bytes: job.completed, rate: 0 };
      const dt = (now - s.at) / 1000;
      if (dt < 1) return s;
      return { at: now, bytes: job.completed, rate: Math.max(0, (job.completed - s.bytes) / dt) * 0.5 + s.rate * 0.5 };
    });
  }, [job.completed]);
  return (
    <div className="rounded-lg border border-neutral-200 px-3 py-2 text-sm dark:border-neutral-800">
      <div className="flex flex-wrap items-center gap-x-3">
        <span className="font-medium">{job.name}</span>
        <span className={`text-xs ${job.status === "error" ? "text-red-600" : "text-neutral-500"}`}>
          {job.status === "running" ? job.phase : job.status === "done" ? "installed" : job.status === "cancelled" ? "cancelled" : `failed: ${job.error}`}
        </span>
        <div className="flex-1" />
        {job.status === "running" && job.total > 0 && (
          <span className="text-xs tabular-nums text-neutral-500">
            {formatBytes(job.completed)} of {formatBytes(job.total)}
            {speed?.rate ? ` · ${formatBytes(speed.rate)}/s` : ""}
          </span>
        )}
        <button type="button" className={btn} onClick={onCancel}>
          {job.status === "running" ? "Cancel" : "Dismiss"}
        </button>
      </div>
      {job.status === "running" && (
        <div
          className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-neutral-100 dark:bg-neutral-800"
          role="progressbar"
          aria-valuenow={Math.round(pct * 100)}
          aria-label={`Pulling ${job.name}`}
        >
          <div
            className={`h-full rounded-full bg-[var(--series-1)] ${job.total ? "" : "animate-pulse"}`}
            style={{ width: job.total ? `${pct * 100}%` : "30%" }}
          />
        </div>
      )}
    </div>
  );
}

function InstalledRow({
  m,
  loaded,
  busy,
  onLoad,
  onUnload,
  onDialog,
  onDelete,
}: {
  m: OllamaInstalled;
  loaded: boolean;
  busy: string | null;
  onLoad: () => void;
  onUnload: () => void;
  onDialog: (d: Dialog) => void;
  onDelete: () => void;
}) {
  return (
    <tr className="border-t border-neutral-100 dark:border-neutral-800">
      <td className="min-w-[10rem] py-1.5 pr-3">
        <span className="break-all font-medium">{m.name}</span>
        {loaded && <span className="ml-2 rounded bg-green-50 px-1.5 text-[11px] text-green-700 dark:bg-green-950/50 dark:text-green-400">loaded</span>}
        {m.family && (
          <span className="block text-xs text-neutral-500">
            {m.family}
            {m.format && m.format !== "gguf" ? ` · ${m.format}` : ""}
          </span>
        )}
      </td>
      <td className="whitespace-nowrap py-1.5 pr-3 tabular-nums">{formatBytes(m.size)}</td>
      <td className="whitespace-nowrap py-1.5 pr-3 text-xs text-neutral-500">{[m.parameterSize, m.quantization].filter(Boolean).join(" · ") || "–"}</td>
      <td className="py-1.5 pr-3 text-xs text-neutral-500">
        {m.capabilities.filter((c) => c !== "completion").join(", ") || (m.capabilities.includes("completion") ? "chat" : "–")}
      </td>
      <td className="hidden whitespace-nowrap py-1.5 pr-3 text-xs text-neutral-500 lg:table-cell">{new Date(m.modifiedAt).toLocaleDateString()}</td>
      <td className="py-1.5">
        <div className="flex flex-wrap justify-end gap-1">
          {loaded ? (
            <button type="button" className={btn} onClick={onUnload} disabled={!!busy}>
              Unload
            </button>
          ) : (
            <button type="button" className={btn} onClick={onLoad} disabled={!!busy} title="Load into memory now, so the first answer starts faster">
              {busy === `load:${m.name}` ? "Loading…" : "Load"}
            </button>
          )}
          <button type="button" className={btn} onClick={() => onDialog({ kind: "copy", model: m.name })} disabled={!!busy}>
            Duplicate
          </button>
          <button type="button" className={btn} onClick={() => onDialog({ kind: "rename", model: m.name })} disabled={!!busy}>
            Rename
          </button>
          <button
            type="button"
            className={btn}
            onClick={() => onDialog({ kind: "variant", model: m.name })}
            disabled={!!busy}
            title="New model from this one with other parameters or a system prompt"
          >
            Variant…
          </button>
          <button type="button" className={`${btn} hover:text-red-600`} onClick={onDelete} disabled={!!busy}>
            {busy === `delete:${m.name}` ? "Deleting…" : "Delete"}
          </button>
        </div>
      </td>
    </tr>
  );
}

function Modal({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        role="dialog"
        aria-label={title}
        className="flex max-h-[90vh] w-full max-w-2xl flex-col gap-3 overflow-auto rounded-2xl bg-white p-5 shadow-2xl dark:bg-neutral-900"
      >
        <h2 className="font-semibold">{title}</h2>
        {children}
      </div>
    </div>
  );
}

function CopyDialog({
  kind,
  model,
  onClose,
  onSubmit,
}: {
  kind: "copy" | "rename";
  model: string;
  onClose: () => void;
  onSubmit: (dest: string) => Promise<void>;
}) {
  const [name, setName] = useState(kind === "copy" ? `${model.split(":")[0]}-copy` : model);
  const [saving, setSaving] = useState(false);
  return (
    <Modal title={kind === "copy" ? `Duplicate ${model}` : `Rename ${model}`} onClose={onClose}>
      <p className="text-sm text-neutral-500">
        {kind === "copy"
          ? "A copy shares the downloaded weights, so it takes almost no extra disk space."
          : "Renaming copies the model and deletes the old name. Chats that used the old name keep their answers."}
      </p>
      <form
        className="flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          setSaving(true);
          await onSubmit(name.trim());
          setSaving(false);
        }}
      >
        <input autoFocus value={name} onChange={(e) => setName(e.target.value)} className={`${input} flex-1`} aria-label="New name" />
        <button type="button" onClick={onClose} className="rounded-lg px-3 py-1.5 text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800">
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving || !name.trim() || name.trim() === model}
          className="rounded-lg bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-900"
        >
          {saving ? "Working…" : kind === "copy" ? "Duplicate" : "Rename"}
        </button>
      </form>
    </Modal>
  );
}

function VariantDialog({ model, onClose, onDone }: { model: string; onClose: () => void; onDone: () => void }) {
  const show = useQuery({ queryKey: ["ollama", "show", model], queryFn: () => api.ollamaShow(model) });
  const [name, setName] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const d = show.data;
  const value = text ?? d?.modelfile ?? "";
  const target = name ?? d?.suggestedName ?? "";
  return (
    <Modal title={`New variant of ${model}`} onClose={onClose}>
      <p className="text-sm text-neutral-500">
        A Modelfile: <code>PARAMETER</code> lines (e.g. <code>num_ctx</code> for a larger context, <code>temperature</code>) and a <code>SYSTEM</code> prompt
        override the base model.
        {d?.contextLength ? ` ${model} was trained for ${formatTokens(d.contextLength)} tokens of context.` : ""} The variant shares the base model's weights.
      </p>
      {show.isLoading && <p className="text-sm text-neutral-500">Loading…</p>}
      <label className="flex items-center gap-2 text-sm">
        Name
        <input value={target} onChange={(e) => setName(e.target.value)} className={`${input} flex-1`} aria-label="Variant name" />
      </label>
      <textarea
        value={value}
        onChange={(e) => setText(e.target.value)}
        spellCheck={false}
        rows={14}
        aria-label="Modelfile"
        className="w-full resize-y rounded-lg border border-neutral-200 bg-neutral-50 p-3 font-mono text-xs leading-5 outline-none focus:border-neutral-400 dark:border-neutral-700 dark:bg-neutral-950"
      />
      {error && <div className="text-sm text-red-600">{error}</div>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className="rounded-lg px-3 py-1.5 text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800">
          Cancel
        </button>
        <button
          type="button"
          disabled={saving || !target.trim() || !value.trim()}
          onClick={async () => {
            setSaving(true);
            setError(null);
            try {
              await api.ollamaCreate(target.trim(), value);
              onDone();
              onClose();
            } catch (err) {
              setError((err as Error).message);
            } finally {
              setSaving(false);
            }
          }}
          className="rounded-lg bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-900"
        >
          {saving ? "Creating…" : "Create"}
        </button>
      </div>
    </Modal>
  );
}

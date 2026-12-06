// Settings → Services (ARCH.md §2): the processes myllama starts, watches or relies on, and the
// features and extensions it's made of. Services myllama starts can be restarted here; optional features
// can be turned off (config.yaml features.disabled): at once, and turned on again after a restart.
import type { FeatureInfo, ServiceInfo } from "@myllama/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../api.ts";
import { btnSm } from "../ui/ui.tsx";
import { ConnectionError } from "@myllama/ui/page";
import { extensionOn } from "../../extensions.ts";

const STATE: Record<ServiceInfo["state"], { label: string; cls: string }> = {
  ready: { label: "Running", cls: "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300" },
  starting: { label: "Starting", cls: "bg-sky-50 text-sky-800 dark:bg-sky-950/50 dark:text-sky-300" },
  stopped: { label: "Stopped", cls: "bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300" },
  unavailable: { label: "Not available", cls: "bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300" },
  off: { label: "Off", cls: "bg-neutral-100 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400" },
};

const KIND: Record<ServiceInfo["kind"], string> = {
  managed: "started by myllama",
  external: "runs on its own",
  command: "run when needed",
};

export function ServicesTab() {
  const qc = useQueryClient();
  const services = useQuery({ queryKey: ["services"], queryFn: api.services, refetchInterval: 5000 });
  const features = useQuery({ queryKey: ["features"], queryFn: api.features });
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const disabled = ((settings.data?.config as { features?: { disabled?: string[] } } | undefined)?.features?.disabled ?? []) as string[];
  const restart = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      qc.setQueryData(["services"], await api.restartService(id));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const toggle = async (f: FeatureInfo, on: boolean) => {
    setError(null);
    const next = on ? disabled.filter((x) => x !== f.id) : [...new Set([...disabled, f.id])];
    try {
      qc.setQueryData(["settings"], await api.patchSettings("config", [{ path: ["features", "disabled"], value: next }]));
      void qc.invalidateQueries({ queryKey: ["features"] });
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-2">
        <h2 className="font-medium">Services</h2>
        <p className="text-sm text-neutral-500">The programs myllama works with on this computer. Those it starts itself can be restarted here.</p>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-neutral-500">
                <th className="pb-1 pr-3 font-normal">Service</th>
                <th className="pb-1 pr-3 font-normal">State</th>
                <th className="pb-1 pr-3 font-normal">Details</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(services.data ?? []).map((s) => (
                <tr key={s.id} className="border-t border-neutral-100 align-top dark:border-neutral-800">
                  <td className="py-2 pr-3">
                    <div className="font-medium">{s.title}</div>
                    <div className="text-xs text-neutral-500">{KIND[s.kind]}</div>
                  </td>
                  <td className="py-2 pr-3">
                    <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs ${STATE[s.state].cls}`}>
                      {s.state === "ready" && s.kind === "command" ? "Ready" : STATE[s.state].label}
                    </span>
                  </td>
                  <td className="py-2 pr-3 text-xs text-neutral-600 dark:text-neutral-400">
                    {s.detail && s.state !== "ready" ? <ConnectionError raw={s.detail} /> : s.detail}
                  </td>
                  <td className="py-2 text-right">
                    {s.canRestart && (
                      <button type="button" className={btnSm} disabled={busy === s.id} onClick={() => void restart(s.id)}>
                        {busy === s.id ? "Restarting…" : "Restart"}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <BrowserAccess />

      <section className="flex flex-col gap-2">
        <h2 className="font-medium">Features</h2>
        <p className="text-sm text-neutral-500">
          What myllama is made of: its core and the extensions in <code>extensions/</code>. Turning one off stops its tools, hooks and endpoints at once (its
          part of the page goes on the next reload); turning one on that didn't start with myllama needs a restart.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-neutral-500">
                <th className="pb-1 pr-3 font-normal">Feature</th>
                <th className="pb-1 pr-3 font-normal">Adds</th>
                <th className="pb-1 font-normal">On</th>
              </tr>
            </thead>
            <tbody>
              {(features.data ?? []).map((f) => {
                const wanted = !disabled.includes(f.id);
                const adds = [
                  f.tools.length ? `tools: ${f.tools.join(", ")}` : "",
                  f.hooks.length ? `hooks: ${f.hooks.join(", ")}` : "",
                  f.services.length ? `services: ${f.services.join(", ")}` : "",
                ].filter(Boolean);
                return (
                  <tr key={f.id} className="border-t border-neutral-100 align-top dark:border-neutral-800">
                    <td className="py-2 pr-3">
                      <div className="font-medium">
                        {f.title}
                        {f.extension && (
                          <span className="ml-1.5 rounded bg-neutral-100 px-1 py-0.5 text-[10px] font-normal text-neutral-500 dark:bg-neutral-800">
                            extension
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-xs text-neutral-500">{f.id}</div>
                      {f.extension?.description && <div className="mt-0.5 max-w-sm text-xs text-neutral-500">{f.extension.description}</div>}
                      {f.error && <div className="mt-0.5 text-xs text-red-600">{f.error}</div>}
                    </td>
                    <td className="py-2 pr-3 text-xs text-neutral-600 dark:text-neutral-400">{adds.join(" · ") || "endpoints"}</td>
                    <td className="py-2">
                      {f.optional ? (
                        <label className="flex items-center gap-1.5 text-xs">
                          <input type="checkbox" checked={wanted} onChange={(e) => void toggle(f, e.target.checked)} aria-label={`${f.title} on`} />
                          {wanted && !f.active && !f.error && <span className="text-amber-700 dark:text-amber-400">restart myllama to turn it on</span>}
                          {f.extension?.web && f.active !== extensionOn(f.id) && (
                            <button type="button" onClick={() => location.reload()} className="text-amber-700 underline dark:text-amber-400">
                              reload the page
                            </button>
                          )}
                        </label>
                      ) : (
                        <span className="text-xs text-neutral-400">always</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

/** The launch token (M26): which browsers may use myllama, and renewing the link. */
function BrowserAccess() {
  const session = useQuery({ queryKey: ["session"], queryFn: api.session });
  const [note, setNote] = useState<string | null>(null);
  if (!session.data?.tokenRequired) return null;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="font-medium">Browsers</h2>
      <p className="text-sm text-neutral-500">
        myllama answers only browsers signed in to it, so other programs on this computer can't use its API. Other apps use the OpenAI-compatible API with a key
        of their own.
      </p>
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="rounded-lg border border-neutral-200 px-3 py-1.5 text-sm hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
          onClick={() =>
            void api.rotateSession().then(
              () => setNote("Done: this browser stays signed in; other browsers have to sign in again."),
              (e: Error) => setNote(e.message),
            )
          }
        >
          Sign other browsers out
        </button>
        {note && <span className="text-xs text-neutral-500">{note}</span>}
      </div>
    </section>
  );
}

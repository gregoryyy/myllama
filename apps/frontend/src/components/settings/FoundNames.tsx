// Names found by detection (ROAD.md §2 M13): in chats that mask names, names that aren't on the
// list are found on this computer (GLiNER or a local model) and masked too. The chat shows what was
// found; Settings → Privacy lists them all and sets how they're found.
import type { FoundName, NameDetectionStatus } from "@myllama/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../api.ts";
import { navigate } from "../../router.ts";
import { btnSm as btn } from "../ui/ui.tsx";

const KIND: Record<FoundName["kind"], string> = { person: "person", org: "organization", place: "place", other: "name" };

export function useNameDetection() {
  return useQuery<NameDetectionStatus>({ queryKey: ["pseudonyms", "detection"], queryFn: api.nameDetection, staleTime: 30_000 });
}

/** Above the composer: names found in this chat since you last looked, masked like listed ones. */
export function FoundNamesNotice({ conversationId }: { conversationId: string | null }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["foundNames", conversationId, "new"],
    queryFn: () => api.foundNames(conversationId, true),
    enabled: !!conversationId,
    staleTime: 10_000,
  });
  const [error, setError] = useState<string | null>(null);
  const list = (q.data ?? []).filter((f) => f.status === "auto");
  if (!conversationId || !list.length) return null;
  const act = async (f: () => Promise<unknown>) => {
    setError(null);
    try {
      await f();
      await qc.invalidateQueries({ queryKey: ["foundNames"] });
      await qc.invalidateQueries({ queryKey: ["pseudonyms"] });
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <div
      role="status"
      className="mb-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200"
    >
      <div className="flex items-start gap-2">
        <span className="flex-1">
          {list.length === 1 ? "A name that isn't on your list was found and masked" : `${list.length} names that aren't on your list were found and masked`}:
          the online model sees placeholders instead.
        </span>
        <button type="button" className="shrink-0 text-xs underline" onClick={() => void act(() => api.reviewFoundNames(conversationId))}>
          OK
        </button>
      </div>
      <ul className="mt-1.5 flex flex-col gap-1">
        {list.map((f) => (
          <li key={f.name} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-medium">{f.name}</span>
            <span className="font-mono text-xs opacity-70">→ [{f.placeholder}]</span>
            <span className="text-xs opacity-70">{KIND[f.kind]}</span>
            <span className="flex-1" />
            <button
              type="button"
              className="text-xs underline"
              title="Keep it masked in every chat, on your list (where you can add other forms)"
              onClick={() => void act(() => api.listFoundName(f.name))}
            >
              Add to list
            </button>
            <button
              type="button"
              className="text-xs underline"
              title="Not a name worth hiding: send it as it is from now on"
              onClick={() => void act(() => api.setFoundName(f.name, "ignored"))}
            >
              Don't mask
            </button>
          </li>
        ))}
      </ul>
      {error && <div className="mt-1 text-xs text-red-600">{error}</div>}
    </div>
  );
}

const SETTING_LABEL: Array<[NameDetectionStatus["setting"], string]> = [
  ["auto", "Automatic: GLiNER if installed, else a local model"],
  ["worker", "GLiNER in the Python worker (installs it, about 1 GB)"],
  ["model", "A local model (Ollama)"],
  ["off", "Off: only names on the list"],
];

/** Settings → Privacy: how names are found, and every name found so far. */
export function FoundNamesSection({ onError }: { onError: (e: string | null) => void }) {
  const qc = useQueryClient();
  const det = useNameDetection();
  const found = useQuery({ queryKey: ["foundNames", "all"], queryFn: () => api.foundNames(null) });
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  const places = ((settings.data?.config as { privacy?: { detectPlaces?: boolean } } | undefined)?.privacy?.detectPlaces ?? false) === true;
  const run = async (f: () => Promise<unknown>) => {
    onError(null);
    try {
      await f();
      await qc.invalidateQueries({ queryKey: ["foundNames"] });
      await qc.invalidateQueries({ queryKey: ["pseudonyms"] });
    } catch (err) {
      onError((err as Error).message);
    }
  };
  const setConfig = (key: string, value: unknown) =>
    run(async () => {
      qc.setQueryData(["settings"], await api.patchSettings("config", [{ path: ["privacy", key], value }]));
    });
  const list = found.data ?? [];
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">Names found in chats</h3>
      <p className="text-sm text-neutral-500">
        In chats that mask names, text going to an online model is first searched for names that aren't on your list, on this computer. Names found get a
        placeholder of their own and are masked in every chat from then on; the chat shows what was found. Detection can miss a name: the list is what's sure to
        be masked.
      </p>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label className="flex items-center gap-2">
          <span>Find names with</span>
          <select
            className={input}
            value={det.data?.setting ?? "auto"}
            onChange={(e) => void setConfig("detectNames", e.target.value)}
            aria-label="Find names with"
          >
            {SETTING_LABEL.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={places} onChange={(e) => void setConfig("detectPlaces", e.target.checked)} />
          also places
        </label>
      </div>
      {det.data && (
        <div className={`text-xs ${det.data.error ? "text-amber-700 dark:text-amber-400" : "text-neutral-500"}`}>
          {det.data.detail}
          {det.data.error ? ` Last problem: ${det.data.error}` : ""}
        </div>
      )}
      {list.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-neutral-500">
                <th className="pb-1 pr-2 font-normal">Name</th>
                <th className="pb-1 pr-2 font-normal">Kind</th>
                <th className="pb-1 pr-2 font-normal">Sent as</th>
                <th className="pb-1 pr-2 font-normal">Found</th>
                <th className="pb-1 pr-2 font-normal">Masked</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((f) => (
                <tr key={f.name} className="border-t border-neutral-100 dark:border-neutral-800">
                  <td className={`py-1.5 pr-2 font-medium ${f.status === "ignored" ? "text-neutral-400 line-through" : ""}`}>{f.name}</td>
                  <td className="py-1.5 pr-2 text-neutral-500">{KIND[f.kind]}</td>
                  <td className="py-1.5 pr-2 font-mono text-xs text-neutral-500">{f.status === "auto" ? `[${f.placeholder}]` : "as it is"}</td>
                  <td className="py-1.5 pr-2 text-xs text-neutral-500">
                    {f.conversationId ? (
                      <a href={`/c/${f.conversationId}`} className="underline" onClick={(e) => (e.preventDefault(), navigate(`/c/${f.conversationId}`))}>
                        {new Date(f.foundAt).toLocaleDateString()}
                      </a>
                    ) : (
                      new Date(f.foundAt).toLocaleDateString()
                    )}
                  </td>
                  <td className="py-1.5 pr-2">
                    <input
                      type="checkbox"
                      checked={f.status === "auto"}
                      aria-label={`Mask ${f.name}`}
                      onChange={(e) => void run(() => api.setFoundName(f.name, e.target.checked ? "auto" : "ignored"))}
                    />
                  </td>
                  <td className="whitespace-nowrap py-1.5 text-right">
                    <button type="button" className={`${btn} mr-1`} onClick={() => void run(() => api.listFoundName(f.name))}>
                      Add to list
                    </button>
                    <button
                      type="button"
                      className="text-xs text-neutral-400 hover:text-red-600"
                      onClick={() => void run(() => api.forgetFoundName(f.name))}
                      title="Forget it (it may be found again)"
                    >
                      Forget
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

const input =
  "rounded-lg border border-neutral-200 bg-white px-2 py-1 text-sm outline-none focus:border-neutral-400 dark:border-neutral-700 dark:bg-neutral-900";

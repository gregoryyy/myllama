// Agent memory (sidebar → Memory graph): what long-term memory holds — the things it knows about with
// their values, the relations between them, the facts, and the log of what was read and written.
// The model writes it with its memory tools, and suggests memories after answers (the inbox on top).
// What faded or was forgotten is in the archive below; the whole store exports as JSON or JSON-LD (M41).
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { IconDownload, IconSearch, IconX } from "@myllama/ui/icons";
import { api } from "./api.ts";
import { Archive } from "./Archive.tsx";
import { Inbox } from "./Inbox.tsx";

const day = (iso: string) => iso.slice(0, 10);
const box = "rounded-xl border border-neutral-200 dark:border-neutral-800";

export function MemoryGraphPage() {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: ["agent-memory"], queryFn: api.overview });
  const [filter, setFilter] = useState("");
  const q = filter.trim().toLowerCase();
  const has = (s: string) => !q || s.toLowerCase().includes(q);
  const forget = async (id: string) => {
    await api.forget(id).catch(() => undefined);
    void qc.invalidateQueries({ queryKey: ["agent-memory"] });
  };
  const forgetButton = (id: string) => (
    <button
      type="button"
      title="Forget"
      aria-label="Forget"
      onClick={() => void forget(id)}
      className="opacity-0 group-hover:opacity-100 text-neutral-400 hover:text-red-600"
    >
      <IconX size={14} />
    </button>
  );
  const entities = data?.entities.filter((e) => has(`${e.name} ${e.type} ${e.aliases.join(" ")} ${e.summary ?? ""}`)) ?? [];
  const edges = data?.edges.filter((x) => has(`${x.srcName} ${x.rel} ${x.dstName}`)) ?? [];
  const items = data?.items.filter((i) => has(`${i.text} ${i.kind}`)) ?? [];

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-4xl flex-col gap-5 px-6 py-6">
        <header>
          <h1 className="text-2xl font-semibold">Memory graph</h1>
          <p className="mt-1 text-sm text-neutral-500">
            Long-term memory: the things it knows about, how they connect, and the facts about them. A message that names one gets it as “Recalled memory”.
            memory.md (Settings → Memory) is sent with every chat besides.
          </p>
        </header>
        <label className="flex items-center gap-2 rounded-lg border border-neutral-200 px-3 py-1.5 text-sm dark:border-neutral-700">
          <IconSearch size={14} className="text-neutral-400" />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter"
            aria-label="Filter memory"
            className="flex-1 bg-transparent outline-none"
          />
        </label>
        {data?.backend === "sqlite" && <Inbox />}
        {isLoading && <p className="text-sm text-neutral-500">Loading…</p>}
        {error && <p className="text-sm text-red-600">{(error as Error).message}</p>}
        {data && !data.entities.length && !data.items.length && (
          <div className="rounded-xl border border-dashed border-neutral-300 px-4 py-8 text-center text-sm text-neutral-500 dark:border-neutral-700">
            Nothing in long-term memory yet. Accepted suggestions land here, and models that call tools add to it with memorize, relate and set_attr.
          </div>
        )}
        {!!entities.length && (
          <section className="flex flex-col gap-2">
            <h2 className="text-sm font-medium text-neutral-500">Things ({entities.length})</h2>
            {entities.map((e) => (
              <div key={e.id} className={`group ${box} px-4 py-2.5 text-sm`}>
                <div className="flex items-center gap-2">
                  <span className="font-medium">{e.name}</span>
                  <span className="rounded bg-neutral-100 px-1.5 text-xs text-neutral-500 dark:bg-neutral-800">{e.type}</span>
                  {e.scope !== "user" && <span className="text-xs text-neutral-400">{e.scope}</span>}
                  <span className="flex-1" />
                  {forgetButton(e.id)}
                </div>
                {e.summary && <p className="mt-0.5 text-neutral-600 dark:text-neutral-400">{e.summary}</p>}
                {!!e.attrs.length && (
                  <p className="mt-1 text-xs text-neutral-500">
                    {e.attrs.map((a) => (
                      <span key={a.key} className="mr-3" title={`since ${day(a.validFrom)}`}>
                        {a.key}: <span className="text-neutral-800 dark:text-neutral-200">{a.value}</span>
                      </span>
                    ))}
                  </p>
                )}
              </div>
            ))}
          </section>
        )}
        {!!edges.length && (
          <section className="flex flex-col gap-1">
            <h2 className="text-sm font-medium text-neutral-500">Relations ({edges.length})</h2>
            <div className={`${box} divide-y divide-neutral-100 text-sm dark:divide-neutral-800`}>
              {edges.map((x) => (
                <div key={x.id} className="group flex items-center gap-2 px-4 py-1.5">
                  <span>{x.srcName}</span>
                  <span className="text-xs text-neutral-500">—{x.rel}→</span>
                  <span>{x.dstName}</span>
                  <span className="flex-1" />
                  <span className="text-xs text-neutral-400">{day(x.validFrom)}</span>
                  {forgetButton(x.id)}
                </div>
              ))}
            </div>
          </section>
        )}
        {!!items.length && (
          <section className="flex flex-col gap-1">
            <h2 className="text-sm font-medium text-neutral-500">Facts ({items.length})</h2>
            <div className={`${box} divide-y divide-neutral-100 text-sm dark:divide-neutral-800`}>
              {items.map((i) => (
                <div key={i.id} className="group flex items-center gap-2 px-4 py-1.5">
                  <span className="w-20 shrink-0 text-xs text-neutral-500">{i.kind}</span>
                  <span className="flex-1">{i.text}</span>
                  <span
                    className="text-xs text-neutral-400"
                    title={`${i.source === "user_said" ? "you said" : i.source.replace("_", " ")}; saved ${day(i.createdAt)}`}
                  >
                    {day(i.validFrom ?? i.createdAt)}
                  </span>
                  {forgetButton(i.id)}
                </div>
              ))}
            </div>
          </section>
        )}
        {data?.backend === "sqlite" && <Archive />}
        {!!data?.log.length && (
          <details className="text-xs text-neutral-500">
            <summary className="cursor-pointer">Log (last {data.log.length})</summary>
            <ul className="mt-2 flex flex-col gap-0.5 font-mono">
              {data.log.map((l, n) => (
                <li key={n}>
                  {l.at.slice(0, 19).replace("T", " ")} {l.op} {l.record_id ?? ""} {l.detail ?? ""}
                </li>
              ))}
            </ul>
          </details>
        )}
        {data && (
          <p className="flex items-center gap-2 text-xs text-neutral-400">
            Backend: {data.backend}
            {data.backend === "sqlite" && (
              <span className="ml-auto flex items-center gap-2">
                <IconDownload size={12} /> Export
                <a href={api.exportUrl("json")} className="hover:underline" title="Everything, archived included, with where each record came from">
                  JSON
                </a>
                <a href={api.exportUrl("jsonld")} className="hover:underline" title="What is current, as linked data (schema.org, PROV)">
                  JSON-LD
                </a>
              </span>
            )}
          </p>
        )}
      </div>
    </div>
  );
}

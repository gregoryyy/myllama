// What memory has archived (M41): faded from disuse, forgotten, or resting on something forgotten.
// Each can be restored; deleting a chat removes what only it supported for good, so that isn't here.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api.ts";

const why = (w: string | null) => (w === "faded" ? "faded" : w?.startsWith("rested on") ? "with what it rested on" : "forgotten");

export function Archive() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["agent-memory", "archived"], queryFn: api.archived });
  const restore = async (id: string) => {
    await api.restore(id).catch(() => undefined);
    void qc.invalidateQueries({ queryKey: ["agent-memory"] });
  };
  const list = data?.archived ?? [];
  if (!list.length) return null;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-sm font-medium text-neutral-500">Archived ({list.length})</summary>
      <p className="mt-1 text-xs text-neutral-500">
        Not recalled any more. Facts fade when they go unused (each use keeps one twice as long); profile facts and preferences don’t.
      </p>
      <div className="mt-2 divide-y divide-neutral-100 rounded-xl border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
        {list.map((a) => (
          <div key={a.id} className="flex items-center gap-2 px-4 py-1.5">
            <span className="w-20 shrink-0 text-xs text-neutral-500">{a.kind}</span>
            <span className="flex-1 text-neutral-600 dark:text-neutral-400">{a.text}</span>
            <span className="text-xs text-neutral-400" title={a.archivedAt ? `archived ${a.archivedAt.slice(0, 10)}` : undefined}>
              {why(a.why)}
            </span>
            <button type="button" onClick={() => void restore(a.id)} className="text-xs text-blue-600 hover:underline dark:text-blue-400">
              Restore
            </button>
          </div>
        ))}
      </div>
    </details>
  );
}

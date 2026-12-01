// The memory inbox (top of the Memory graph page): what the model suggested after answers, waiting for
// you, with contradictions first; recent decisions below, each can be taken back.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { btnSm } from "@myllama/ui/ui";
import { api } from "./api.ts";
import { SuggestionRow } from "./Suggestion.tsx";

const box = "rounded-xl border border-neutral-200 px-4 dark:border-neutral-800";

export function Inbox() {
  const qc = useQueryClient();
  const pending = useQuery({ queryKey: ["agent-memory", "proposals", "pending"], queryFn: () => api.proposals({ status: "pending" }) });
  const recent = useQuery({ queryKey: ["agent-memory", "proposals", "all"], queryFn: () => api.proposals() });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["agent-memory"] });
  const list = [...(pending.data?.proposals ?? [])].sort((a, b) => Number(b.bearing === "contradicts") - Number(a.bearing === "contradicts"));
  const decided = (recent.data?.proposals ?? []).filter((p) => p.status !== "pending").slice(0, 10);
  const x = pending.data?.extraction;
  const plain = list.filter((p) => p.bearing !== "contradicts").length;
  return (
    <section className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-medium text-neutral-500">Suggested ({list.length})</h2>
        {x && (x.running || x.queued > 0) && <span className="text-xs text-neutral-400">reading {x.queued + (x.running ? 1 : 0)} answer(s)…</span>}
        <span className="flex-1" />
        {plain > 1 && (
          <button type="button" className={btnSm} onClick={() => void api.acceptAll().then(refresh)}>
            Accept all {plain}
          </button>
        )}
      </div>
      {x?.lastError && <p className="text-xs text-red-600">Couldn't read the last answer: {x.lastError}</p>}
      {list.length ? (
        <div className={`${box} divide-y divide-neutral-100 dark:divide-neutral-800`}>
          {list.map((p) => (
            <SuggestionRow key={p.id} p={p} onDone={refresh} />
          ))}
        </div>
      ) : (
        <p className="text-sm text-neutral-500">
          Nothing waiting. After each answer a local model suggests what to keep from it; suggestions wait here until you accept them (Settings → Memory).
        </p>
      )}
      {!!decided.length && (
        <details className="mt-1 text-sm">
          <summary className="cursor-pointer text-xs text-neutral-500">Recently decided ({decided.length})</summary>
          <div className={`${box} mt-1 divide-y divide-neutral-100 dark:divide-neutral-800`}>
            {decided.map((p) => (
              <SuggestionRow key={p.id} p={p} onDone={refresh} compact />
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

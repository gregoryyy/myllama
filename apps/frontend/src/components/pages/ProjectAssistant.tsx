// A project's assistant mode and the projects it reads (ROAD.md M45).
import type { ProjectDetail, ProjectPatch, ProjectSummary } from "@myllama/core";
import { useQuery } from "@tanstack/react-query";
import { Switch } from "@myllama/ui/ui";
import { api } from "../../api.ts";

export function ProjectAssistant({ p, onPatch }: { p: ProjectDetail; onPatch: (patch: ProjectPatch) => void }) {
  const projects = useQuery({ queryKey: ["projects"], queryFn: api.projects });
  const others = (projects.data ?? []).filter((x: ProjectSummary) => x.id !== p.id);
  const reads = p.reads ?? [];
  const on = !!p.assistant?.on;
  const online = !!p.assistant?.online;
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-sm font-semibold">Assistant and other projects</h2>
      <div className="flex flex-col gap-2 rounded-xl border border-neutral-200 p-3 text-sm dark:border-neutral-800">
        <label className="flex items-start gap-3">
          <Switch on={on} onChange={(v) => onPatch({ assistant: v ? { on: true, online } : null })} label="Assistant mode" className="mt-0.5" />
          <span>
            <span className="font-medium">Personal assistant</span>
            <span className="block text-xs text-neutral-500">
              Chats answer only from your facts: this project's knowledge graph, memory, the projects below and calendars open to it. Each fact is cited; what
              nothing backs is marked, and a question the facts can't answer is answered as such. Each answer reports what it used and what left this Mac.
            </span>
          </span>
        </label>
        {on && (
          <label className="ml-12 flex items-start gap-2 text-xs">
            <input type="checkbox" checked={online} onChange={(e) => onPatch({ assistant: { on: true, online: e.target.checked } })} className="mt-0.5" />
            <span>
              Online models may answer, always with names and identifiers masked
              <span className="block text-neutral-500">
                {online ? "Calendars kept on this Mac are still left out for them." : "Off: only local models answer, so nothing leaves this Mac."}
              </span>
            </span>
          </label>
        )}
      </div>
      <div className="flex flex-col gap-2 rounded-xl border border-neutral-200 p-3 text-sm dark:border-neutral-800">
        <div>
          <span className="font-medium">Reads</span>
          <span className="block text-xs text-neutral-500">
            This project's chats also see the memory and knowledge graph of these projects, read-only (and what those read in turn). Nothing is copied or
            changed there.
          </span>
        </div>
        {others.length ? (
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {others.map((o) => (
              <label key={o.id} className="flex items-center gap-1.5 text-xs">
                <input
                  type="checkbox"
                  checked={reads.includes(o.id)}
                  onChange={(e) => onPatch({ reads: e.target.checked ? [...reads, o.id] : reads.filter((r) => r !== o.id) })}
                />
                {o.name}
              </label>
            ))}
          </div>
        ) : (
          <span className="text-xs text-neutral-500">No other projects yet.</span>
        )}
      </div>
    </section>
  );
}

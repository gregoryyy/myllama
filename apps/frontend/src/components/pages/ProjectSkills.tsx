// A project's skills (M32): each skill on or off for this project's chats, over its global switch
// (Skills page); a project's own skills are listed with them.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api.ts";

export function ProjectSkills({ projectId }: { projectId: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["skills", "chat", projectId], queryFn: () => api.skills(projectId) });
  const set = async (name: string, s: { enabled: boolean } | { reset: true }) => {
    qc.setQueryData(["skills", "chat", projectId], await api.setProjectSkill(projectId, name, s));
  };
  const list = q.data ?? [];
  if (!list.length) return null;
  return (
    <section className="flex flex-col gap-2 text-sm">
      <h2 className="text-sm font-semibold">Skills</h2>
      <p className="text-xs text-neutral-500">On or off for this project&apos;s chats; other projects keep the switch from the Skills page.</p>
      <ul className="divide-y divide-neutral-100 rounded-xl border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
        {list.map((s) => (
          <li key={s.name} className="flex items-center gap-2 px-3 py-1.5">
            <input
              type="checkbox"
              checked={s.enabled}
              onChange={(e) => void set(s.name, { enabled: e.target.checked })}
              aria-label={`${s.name} in this project`}
            />
            <span className="font-mono text-xs">{s.name}</span>
            <span className="line-clamp-1 flex-1 text-xs text-neutral-500">{s.description}</span>
            {s.source === "project" && <span className="text-xs text-neutral-400">this project&apos;s</span>}
            {s.projectSwitch && (
              <button
                type="button"
                className="text-xs text-neutral-500 underline"
                onClick={() => void set(s.name, { reset: true })}
                title="Use the switch from the Skills page"
              >
                {s.projectSwitch === "on" ? "on here" : "off here"} · reset
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

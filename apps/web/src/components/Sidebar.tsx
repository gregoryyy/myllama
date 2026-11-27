import type { Conversation } from "@myllama/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { api } from "../api.ts";
import { navigate } from "../router.ts";
import { dateBucket, type DateBucket } from "../util.ts";
import { IconBranch, IconGear, IconPlus, IconSidebar, IconTrash } from "./icons.tsx";

const ORDER: DateBucket[] = ["Today", "Yesterday", "Previous 7 days", "Previous 30 days", "Older"];

export function Sidebar({ activeId, settingsActive, onClose }: { activeId: string | null; settingsActive?: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: conversations = [] } = useQuery({ queryKey: ["conversations"], queryFn: api.conversations });
  const del = useMutation({
    mutationFn: api.deleteConversation,
    onSuccess: (_v, id) => {
      qc.setQueryData<Conversation[]>(["conversations"], (list) => list?.filter((c) => c.id !== id));
      qc.removeQueries({ queryKey: ["conversation", id] });
      if (id === activeId) navigate("/");
    },
  });

  const groups = useMemo(() => {
    const m = new Map<DateBucket, Conversation[]>();
    for (const c of conversations) {
      const b = dateBucket(c.updatedAt);
      m.set(b, [...(m.get(b) ?? []), c]);
    }
    return ORDER.filter((b) => m.has(b)).map((b) => [b, m.get(b)!] as const);
  }, [conversations]);

  return (
    <nav className="flex h-full w-64 flex-col bg-neutral-50 dark:bg-neutral-950">
      <div className="flex items-center justify-between p-2">
        <button
          type="button"
          onClick={onClose}
          title="Hide sidebar"
          className="rounded-lg p-2 text-neutral-500 hover:bg-neutral-200/70 dark:hover:bg-neutral-800"
        >
          <IconSidebar size={18} />
        </button>
        <button
          type="button"
          onClick={() => navigate("/")}
          title="New chat"
          className="rounded-lg p-2 text-neutral-500 hover:bg-neutral-200/70 dark:hover:bg-neutral-800"
        >
          <IconPlus size={18} />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto px-2 pb-4">
        {conversations.length === 0 && <div className="px-2 py-4 text-sm text-neutral-500">No chats yet</div>}
        {groups.map(([bucket, items]) => (
          <div key={bucket} className="mb-3">
            <div className="px-2 pb-1 pt-2 text-xs font-medium text-neutral-500">{bucket}</div>
            {items.map((c) => (
              <div
                key={c.id}
                className={`group flex items-center rounded-lg ${
                  c.id === activeId ? "bg-neutral-200/80 dark:bg-neutral-800" : "hover:bg-neutral-200/50 dark:hover:bg-neutral-900"
                }`}
              >
                <a
                  href={`/c/${c.id}`}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey) return;
                    e.preventDefault();
                    navigate(`/c/${c.id}`);
                  }}
                  className="flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1.5 text-sm"
                  title={c.branchedFrom ? `${c.title} (branch)` : c.title}
                >
                  {c.branchedFrom && <IconBranch size={13} className="shrink-0 text-neutral-400" aria-label="branch" />}
                  <span className="truncate">{c.title}</span>
                </a>
                <button
                  type="button"
                  title="Delete chat"
                  aria-label={`Delete ${c.title}`}
                  onClick={() => {
                    if (confirm(`Delete “${c.title}”? This can't be undone.`)) del.mutate(c.id);
                  }}
                  className="mr-1 hidden rounded p-1 text-neutral-500 hover:text-red-600 group-hover:block"
                >
                  <IconTrash size={14} />
                </button>
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className="border-t border-neutral-200 p-2 dark:border-neutral-800">
        <a
          href="/settings"
          onClick={(e) => {
            e.preventDefault();
            navigate("/settings");
          }}
          className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm ${
            settingsActive ? "bg-neutral-200/80 dark:bg-neutral-800" : "text-neutral-600 hover:bg-neutral-200/50 dark:text-neutral-300 dark:hover:bg-neutral-900"
          }`}
        >
          <IconGear size={16} />
          Settings
        </a>
      </div>
    </nav>
  );
}

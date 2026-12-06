import type { Conversation, ProjectSummary } from "@myllama/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import { api } from "../../api.ts";
import { navigate } from "../../router.ts";
import { extensions } from "../../extensions.ts";
import { TitleInput, useRenameChat } from "../chat/RenameChat.tsx";
import { dateBucket, storage, type DateBucket } from "../../util.ts";
import {
  IconBooks,
  IconBrain,
  IconSearch,
  IconSkill,
  IconBranch,
  IconChart,
  IconChevronRight,
  IconFolder,
  IconGear,
  IconPencil,
  IconPlus,
  IconSidebar,
  IconTrash,
} from "../ui/icons.tsx";

const OPEN_KEY = "myllama.openProjects";

const ORDER: DateBucket[] = ["Today", "Yesterday", "Previous 7 days", "Previous 30 days", "Older"];

export function Sidebar({
  activeId,
  activeProject,
  settingsActive,
  statsActive,
  libraryActive,
  skillsActive,
  activePage,
  onClose,
}: {
  activeId: string | null;
  /** project page or new chat in a project */
  activeProject?: string | null;
  settingsActive?: boolean;
  statsActive?: boolean;
  libraryActive?: boolean;
  skillsActive?: boolean;
  /** the extension page that is open */
  activePage?: string | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const { data: conversations = [] } = useQuery({ queryKey: ["conversations"], queryFn: api.conversations });
  // chats with an answer running on the server (M33): a dot, wherever you are
  const { data: runningList = [] } = useQuery({ queryKey: ["answers"], queryFn: api.runningAnswers });
  const runningChats = new Set(runningList.map((a) => a.conversationId));
  const { data: projects = [] } = useQuery<ProjectSummary[]>({ queryKey: ["projects"], queryFn: api.projects });
  const [open, setOpen] = useState<Set<string>>(() => new Set((storage.get(OPEN_KEY) ?? "").split(",").filter(Boolean)));
  const toggleOpen = (id: string) =>
    setOpen((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      storage.set(OPEN_KEY, [...next].join(","));
      return next;
    });
  const [renaming, setRenaming] = useState<string | null>(null);
  const rename = useRenameChat();
  const projectIds = useMemo(() => new Set(projects.map((p) => p.id)), [projects]);
  const activeConv = conversations.find((c) => c.id === activeId);
  // an assistant is a project that starts in assistant mode, local models only (M45)
  const newProject = async (assistant: boolean) => {
    const name = prompt(assistant ? "Assistant name" : "Project name");
    if (!name?.trim()) return;
    try {
      const p = await api.createProject({ name });
      if (assistant) await api.patchProject(p.id, { assistant: { on: true, online: false } });
      await qc.invalidateQueries({ queryKey: ["projects"] });
      navigate(`/p/${p.id}/settings`);
    } catch (err) {
      alert((err as Error).message);
    }
  };
  const assistants = projects.filter((p) => p.kind === "assistant");
  const plain = projects.filter((p) => p.kind !== "assistant");
  const sectionProps = {
    conversations,
    open: (id: string) => open.has(id) || activeConv?.projectId === id,
    active: activeProject,
    onToggle: toggleOpen,
    chatRow: (c: Conversation) => chatRow(c, true),
  };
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
    // chats in a project are listed under it
    for (const c of conversations.filter((c) => !c.projectId || !projectIds.has(c.projectId))) {
      const b = dateBucket(c.updatedAt);
      m.set(b, [...(m.get(b) ?? []), c]);
    }
    return ORDER.filter((b) => m.has(b)).map((b) => [b, m.get(b)!] as const);
  }, [conversations, projectIds]);

  const chatRow = (c: Conversation, indent = false) =>
    renaming === c.id ? (
      <div key={c.id} className={`px-1 py-0.5 ${indent ? "ml-4" : ""}`}>
        <TitleInput
          initial={c.title}
          className="w-full text-sm"
          onDone={(t) => {
            setRenaming(null);
            if (t && t !== c.title) void rename(c.id, t).catch((err: Error) => alert(`Couldn't rename: ${err.message}`));
          }}
        />
      </div>
    ) : (
      <div
        key={c.id}
        className={`group flex items-center rounded-lg ${indent ? "ml-4" : ""} ${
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
          {runningChats.has(c.id) && (
            <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500" title="Answering" role="img" aria-label="answering" />
          )}
          {extensions().map((x) => x.web.chatBadge && <x.web.chatBadge key={x.id} conversation={c} />)}
        </a>
        <button
          type="button"
          title="Rename chat"
          aria-label={`Rename ${c.title}`}
          onClick={() => setRenaming(c.id)}
          className="hidden rounded p-1 text-neutral-500 hover:text-neutral-900 group-hover:block dark:hover:text-white"
        >
          <IconPencil size={13} />
        </button>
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
    );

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
        <div className="flex items-center">
          <button
            type="button"
            onClick={() => navigate("/search")}
            title="Search chats (⌘⇧F)"
            aria-label="Search chats"
            className="rounded-lg p-2 text-neutral-500 hover:bg-neutral-200/70 dark:hover:bg-neutral-800"
          >
            <IconSearch size={17} />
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
      </div>
      <div className="flex-1 overflow-y-auto px-2 pb-4">
        {/* personal assistants (M45): projects in assistant mode, apart from the others */}
        <ProjectSection
          title="Assistants"
          newLabel="New assistant"
          onNew={() => void newProject(true)}
          projects={assistants}
          icon={IconBrain}
          empty={assistants.length ? null : "An assistant answers only from your own facts…"}
          {...sectionProps}
        />
        <ProjectSection
          title="Projects"
          newLabel="New project"
          onNew={() => void newProject(false)}
          projects={plain}
          icon={IconFolder}
          empty={projects.length === 0 ? "Group chats with shared instructions…" : null}
          {...sectionProps}
        />
        {conversations.length === 0 && <div className="px-2 py-4 text-sm text-neutral-500">No chats yet</div>}
        {groups.map(([bucket, items]) => (
          <div key={bucket} className="mb-3">
            <div className="px-2 pb-1 pt-2 text-xs font-medium text-neutral-500">{bucket}</div>
            {items.map((c) => chatRow(c))}
          </div>
        ))}
      </div>
      <div className="border-t border-neutral-200 p-2 dark:border-neutral-800">
        {/* pages extensions add (Starred, Notes…) */}
        {extensions().flatMap((x) =>
          (x.web.pages ?? []).flatMap((pg) =>
            pg.nav
              ? [
                  <a
                    key={`${x.id}/${pg.path}`}
                    href={`/${pg.path}`}
                    onClick={(e) => {
                      e.preventDefault();
                      navigate(`/${pg.path}`);
                    }}
                    className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm ${
                      activePage === pg.path
                        ? "bg-neutral-200/80 dark:bg-neutral-800"
                        : "text-neutral-600 hover:bg-neutral-200/50 dark:text-neutral-300 dark:hover:bg-neutral-900"
                    }`}
                  >
                    <pg.nav.icon size={16} />
                    {pg.nav.label}
                  </a>,
                ]
              : [],
          ),
        )}
        <a
          href="/library"
          onClick={(e) => {
            e.preventDefault();
            navigate("/library");
          }}
          className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm ${
            libraryActive ? "bg-neutral-200/80 dark:bg-neutral-800" : "text-neutral-600 hover:bg-neutral-200/50 dark:text-neutral-300 dark:hover:bg-neutral-900"
          }`}
        >
          <IconBooks size={16} />
          Library
        </a>
        <a
          href="/skills"
          onClick={(e) => {
            e.preventDefault();
            navigate("/skills");
          }}
          className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm ${
            skillsActive ? "bg-neutral-200/80 dark:bg-neutral-800" : "text-neutral-600 hover:bg-neutral-200/50 dark:text-neutral-300 dark:hover:bg-neutral-900"
          }`}
        >
          <IconSkill size={16} />
          Skills
        </a>
        <a
          href="/stats"
          onClick={(e) => {
            e.preventDefault();
            navigate("/stats");
          }}
          className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm ${
            statsActive ? "bg-neutral-200/80 dark:bg-neutral-800" : "text-neutral-600 hover:bg-neutral-200/50 dark:text-neutral-300 dark:hover:bg-neutral-900"
          }`}
        >
          <IconChart size={16} />
          Stats
        </a>
        <a
          href="/settings"
          onClick={(e) => {
            e.preventDefault();
            navigate("/settings");
          }}
          className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm ${
            settingsActive
              ? "bg-neutral-200/80 dark:bg-neutral-800"
              : "text-neutral-600 hover:bg-neutral-200/50 dark:text-neutral-300 dark:hover:bg-neutral-900"
          }`}
        >
          <IconGear size={16} />
          Settings
        </a>
      </div>
    </nav>
  );
}

/** A list of projects with their chats (Assistants, Projects), each foldable. */
function ProjectSection(p: {
  title: string;
  newLabel: string;
  onNew: () => void;
  projects: ProjectSummary[];
  icon: typeof IconFolder;
  empty?: string | null;
  conversations: Conversation[];
  open: (id: string) => boolean;
  active?: string | null;
  onToggle: (id: string) => void;
  chatRow: (c: Conversation) => ReactNode;
}) {
  const Icon = p.icon;
  return (
    <div className="mb-3">
      <div className="flex items-center justify-between px-2 pb-1 pt-2">
        <span className="text-xs font-medium text-neutral-500">{p.title}</span>
        <button
          type="button"
          onClick={p.onNew}
          title={p.newLabel}
          aria-label={p.newLabel}
          className="rounded p-0.5 text-neutral-500 hover:bg-neutral-200/70 dark:hover:bg-neutral-800"
        >
          <IconPlus size={14} />
        </button>
      </div>
      {p.empty && (
        <button type="button" onClick={p.onNew} className="px-2 py-1 text-left text-xs text-neutral-500 hover:underline">
          {p.empty}
        </button>
      )}
      {p.projects.map((proj) => {
        const chats = p.conversations.filter((c) => c.projectId === proj.id);
        const expanded = p.open(proj.id);
        return (
          <div key={proj.id}>
            <div
              className={`flex items-center rounded-lg ${p.active === proj.id ? "bg-neutral-200/80 dark:bg-neutral-800" : "hover:bg-neutral-200/50 dark:hover:bg-neutral-900"}`}
            >
              <button
                type="button"
                onClick={() => p.onToggle(proj.id)}
                aria-label={expanded ? `Collapse ${proj.name}` : `Expand ${proj.name}`}
                aria-expanded={expanded}
                className="rounded p-1 pl-1.5 text-neutral-400"
                disabled={!chats.length}
              >
                {chats.length ? (
                  <IconChevronRight size={13} className={`transition-transform ${expanded ? "rotate-90" : ""}`} />
                ) : (
                  <span className="inline-block w-[13px]" />
                )}
              </button>
              <a
                href={`/p/${proj.id}`}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey) return;
                  e.preventDefault();
                  navigate(`/p/${proj.id}`);
                }}
                className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 pr-2 text-sm"
                title={proj.description || proj.name}
              >
                <Icon size={14} className="shrink-0 text-neutral-500" />
                <span className="truncate">{proj.name}</span>
              </a>
            </div>
            {expanded && chats.map((c) => p.chatRow(c))}
          </div>
        );
      })}
    </div>
  );
}

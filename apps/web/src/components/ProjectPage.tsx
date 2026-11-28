// Project page (DESIGN.md §6.3): name, defaults for new chats, the project's chats, and its prompts:
// AGENTS.md plus ordered prompt modules (drag to reorder, toggle, live token counts), edited in place.
import { EFFORTS, formatTokens, type Conversation, type Effort, type ModelInfo, type ProjectDetail } from "@myllama/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../api.ts";
import { navigate } from "../router.ts";
import { FileEditor } from "./FileEditor.tsx";
import { IconPlus, IconTrash } from "./icons.tsx";
import { ModelPicker } from "./ModelPicker.tsx";
import { ProjectDocs } from "./ProjectDocs.tsx";

const AGENTS = "AGENTS.md";

export function ProjectPage({ projectId, models, defaultModel }: { projectId: string; models: ModelInfo[]; defaultModel?: string | null }) {
  const qc = useQueryClient();
  const project = useQuery({ queryKey: ["project", projectId], queryFn: () => api.project(projectId) });
  const { data: conversations = [] } = useQuery<Conversation[]>({ queryKey: ["conversations"], queryFn: api.conversations });
  const chats = conversations.filter((c) => c.projectId === projectId);
  const [selected, setSelected] = useState<string>(AGENTS);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const p = project.data;

  useEffect(() => setSelected(AGENTS), [projectId]);
  useEffect(() => {
    // the selected module was removed (here or on disk)
    if (p && selected !== AGENTS && !p.modules.some((m) => m.file === selected)) setSelected(AGENTS);
  }, [p, selected]);

  const apply = async (fn: () => Promise<ProjectDetail>) => {
    setError(null);
    try {
      const next = await fn();
      qc.setQueryData(["project", projectId], next);
      void qc.invalidateQueries({ queryKey: ["projects"] });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  if (project.isError) {
    return (
      <div className="flex h-full items-center justify-center text-neutral-500">
        Project not found.{" "}
        <button type="button" className="ml-1 underline" onClick={() => navigate("/")}>
          Back to chats
        </button>
      </div>
    );
  }
  if (!p) return <div className="p-8 text-sm text-neutral-500">Loading…</div>;

  const order = (files: string[]) => apply(() => api.patchProject(projectId, { modules: files.map((f) => ({ file: f, enabled: p.modules.find((m) => m.file === f)!.enabled })) }));
  const toggle = (file: string) =>
    apply(() => api.patchProject(projectId, { modules: p.modules.map((m) => ({ file: m.file, enabled: m.file === file ? !m.enabled : m.enabled })) }));
  const drop = (target: string) => {
    if (!dragging || dragging === target) return;
    const files = p.modules.map((m) => m.file).filter((f) => f !== dragging);
    files.splice(files.indexOf(target), 0, dragging);
    setDragging(null);
    void order(files);
  };
  const enabledTokens = p.agentsTokens + p.modules.filter((m) => m.enabled).reduce((n, m) => n + m.tokens, 0);
  const filePath = selected === AGENTS ? `${p.path}/AGENTS.md` : `${p.path}/prompts/${selected}`;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-6 py-6">
        <header className="flex flex-wrap items-start gap-4">
          <div className="min-w-0 flex-1">
            <input
              key={`name-${p.name}`}
              defaultValue={p.name}
              aria-label="Project name"
              onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== p.name && void apply(() => api.patchProject(projectId, { name: e.target.value }))}
              onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
              className="w-full bg-transparent text-2xl font-semibold outline-none"
            />
            <input
              key={`desc-${p.description ?? ""}`}
              defaultValue={p.description ?? ""}
              placeholder="Add a description"
              aria-label="Project description"
              onBlur={(e) => e.target.value !== (p.description ?? "") && void apply(() => api.patchProject(projectId, { description: e.target.value }))}
              onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
              className="mt-1 w-full bg-transparent text-sm text-neutral-500 outline-none placeholder:text-neutral-400"
            />
            <div className="mt-1 font-mono text-xs text-neutral-400">~/.myllama/{p.path}</div>
          </div>
          <button
            type="button"
            onClick={() => navigate(`/p/${projectId}/new`)}
            className="flex items-center gap-1.5 rounded-full bg-neutral-900 px-4 py-2 text-sm text-white dark:bg-neutral-100 dark:text-neutral-900"
          >
            <IconPlus size={15} /> New chat
          </button>
        </header>

        {(error || p.error) && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
            {error ?? `project.yaml: ${p.error}`}
          </div>
        )}

        <section className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-neutral-500">New chats use</span>
          <ModelPicker
            models={models}
            value={p.defaults.model ?? null}
            onChange={(ref) => void apply(() => api.patchProject(projectId, { defaults: { model: ref } }))}
            placement="down"
          />
          {p.defaults.model && (
            <button type="button" className="text-xs text-neutral-500 underline" onClick={() => void apply(() => api.patchProject(projectId, { defaults: { model: null } }))}>
              use the app default
            </button>
          )}
          <label className="flex items-center gap-1.5">
            <span className="text-neutral-500">effort</span>
            <select
              value={p.defaults.effort ?? ""}
              onChange={(e) => void apply(() => api.patchProject(projectId, { defaults: { effort: (e.target.value || null) as Effort | null } }))}
              className="rounded-md border border-neutral-200 bg-transparent px-2 py-1 dark:border-neutral-700"
            >
              <option value="">default</option>
              {EFFORTS.map((e) => (
                <option key={e} value={e}>
                  {e}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1.5" title="New chats replace the names in your privacy list before sending to online models">
            <input type="checkbox" checked={!!p.pseudonymize} onChange={(e) => void apply(() => api.patchProject(projectId, { pseudonymize: e.target.checked }))} />
            <span className="text-neutral-500">mask names</span>
          </label>
          <label className="flex items-center gap-1.5" title="New chats mask emails, phone numbers and other identifiers before sending to online models">
            <input type="checkbox" checked={!!p.mask} onChange={(e) => void apply(() => api.patchProject(projectId, { mask: e.target.checked }))} />
            <span className="text-neutral-500">mask identifiers</span>
          </label>
        </section>

        <section>
          <div className="mb-2 flex items-baseline gap-2">
            <h2 className="text-sm font-semibold">Prompts</h2>
            <span className="text-xs text-neutral-500">≈{formatTokens(enabledTokens)} tokens in every chat of this project, after the global AGENTS.md</span>
          </div>
          <div className="grid min-h-[28rem] gap-4 md:grid-cols-[16rem_1fr]">
            <div className="flex flex-col gap-1">
              <button
                type="button"
                onClick={() => setSelected(AGENTS)}
                className={`flex items-center justify-between rounded-lg px-3 py-2 text-left text-sm ${selected === AGENTS ? "bg-neutral-200/80 dark:bg-neutral-800" : "hover:bg-neutral-100 dark:hover:bg-neutral-900"}`}
              >
                <span>
                  <span className="font-medium">AGENTS.md</span>
                  <span className="block text-xs text-neutral-500">project instructions</span>
                </span>
                <span className="text-xs tabular-nums text-neutral-500">≈{formatTokens(p.agentsTokens)}</span>
              </button>
              <div className="mt-2 px-1 text-xs font-medium text-neutral-500">Modules, in order</div>
              {p.modules.length === 0 && <div className="px-3 py-1 text-xs text-neutral-500">Modules are optional prompt pieces you can switch on and off.</div>}
              {p.modules.map((m) => (
                <div
                  key={m.file}
                  draggable
                  onDragStart={() => setDragging(m.file)}
                  onDragEnd={() => setDragging(null)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => drop(m.file)}
                  className={`group flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm ${selected === m.file ? "bg-neutral-200/80 dark:bg-neutral-800" : "hover:bg-neutral-100 dark:hover:bg-neutral-900"} ${dragging === m.file ? "opacity-40" : ""}`}
                >
                  <span className="cursor-grab select-none text-neutral-400" title="Drag to reorder" aria-hidden>
                    ⋮⋮
                  </span>
                  <input type="checkbox" checked={m.enabled} onChange={() => void toggle(m.file)} title={m.enabled ? "Enabled" : "Disabled"} aria-label={`Enable ${m.title}`} />
                  <button type="button" onClick={() => setSelected(m.file)} className={`min-w-0 flex-1 text-left ${m.enabled ? "" : "text-neutral-400 line-through"}`}>
                    <span className="block truncate">{m.title}</span>
                    {(m.when || m.error) && (
                      <span className={`block truncate text-xs ${m.error ? "text-red-600" : "text-neutral-500"}`}>{m.error ?? `only for ${m.when!.join(", ")}`}</span>
                    )}
                  </button>
                  <span className="text-xs tabular-nums text-neutral-500">≈{formatTokens(m.tokens)}</span>
                  <button
                    type="button"
                    title="Remove module"
                    aria-label={`Remove ${m.title}`}
                    onClick={() => confirm(`Remove “${m.title}”? The file moves to the project's .trash folder.`) && void apply(() => api.deleteModule(projectId, m.file))}
                    className="hidden text-neutral-400 hover:text-red-600 group-hover:block"
                  >
                    <IconTrash size={13} />
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={async () => {
                  const title = prompt("Module title (e.g. Role, Style, Glossary)");
                  if (!title?.trim()) return;
                  try {
                    const r = await api.addModule(projectId, title);
                    qc.setQueryData(["project", projectId], r.project);
                    setSelected(r.file);
                  } catch (err) {
                    setError((err as Error).message);
                  }
                }}
                className="mt-1 flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-900"
              >
                <IconPlus size={14} /> Add module
              </button>
              <p className="mt-3 px-1 text-xs leading-5 text-neutral-500">
                Variables: <code>{"{{date}}"}</code>, <code>{"{{project.name}}"}</code>, <code>{"{{user.name}}"}</code>. A module's frontmatter can limit it to some models,
                e.g. <code>when: ollama:*</code>. HTML comments are not sent.
              </p>
            </div>
            <FileEditor
              key={filePath}
              path={filePath}
              className="h-[32rem]"
              foldFrontmatter
              placeholder={selected === AGENTS ? "Instructions for every chat in this project…" : "Write this module's prompt…"}
              onSaved={() => void qc.invalidateQueries({ queryKey: ["project", projectId] })}
            />
          </div>
        </section>

        <ProjectDocs projectId={projectId} model={models.find((m) => m.ref === (p.defaults.model ?? defaultModel))} />

        <section>
          <h2 className="mb-2 text-sm font-semibold">Chats</h2>
          {chats.length === 0 && <p className="text-sm text-neutral-500">No chats in this project yet.</p>}
          <div className="flex flex-col">
            {chats.map((c) => (
              <a
                key={c.id}
                href={`/c/${c.id}`}
                onClick={(e) => {
                  e.preventDefault();
                  navigate(`/c/${c.id}`);
                }}
                className="flex justify-between rounded-lg px-3 py-2 text-sm hover:bg-neutral-100 dark:hover:bg-neutral-900"
              >
                <span className="truncate">{c.title}</span>
                <span className="text-xs text-neutral-500">{new Date(c.updatedAt).toLocaleDateString()}</span>
              </a>
            ))}
          </div>
        </section>

        <section className="border-t border-neutral-200 pt-4 dark:border-neutral-800">
          <button
            type="button"
            onClick={async () => {
              if (!confirm(`Delete the project “${p.name}”? Its folder moves to ~/.myllama/.trash and its chats stay, outside the project.`)) return;
              try {
                await api.deleteProject(projectId);
                void qc.invalidateQueries({ queryKey: ["projects"] });
                void qc.invalidateQueries({ queryKey: ["conversations"] });
                navigate("/");
              } catch (err) {
                setError((err as Error).message);
              }
            }}
            className="text-sm text-red-600 hover:underline"
          >
            Delete project
          </button>
        </section>
      </div>
    </div>
  );
}

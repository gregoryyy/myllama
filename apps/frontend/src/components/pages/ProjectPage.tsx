// Project pages (DESIGN.md §3.3). "/p/:id" lists the project's chats; "/p/:id/settings" holds the rest:
// name, defaults for new chats, privacy, prompts (AGENTS.md plus ordered modules, edited in place),
// project documents, and deleting the project.
import {
  EFFORTS,
  formatTokens,
  type Conversation,
  type Effort,
  type ModelInfo,
  type ProjectDetail,
  type ProjectPatch,
  type RetrievalMode,
} from "@myllama/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../../api.ts";
import { navigate } from "../../router.ts";
import { FileEditor } from "../canvas/FileEditor.tsx";
import { IconChevronLeft, IconGear, IconPlus, IconSearch, IconTrash } from "../ui/icons.tsx";
import { ModelPicker } from "../chat/ModelPicker.tsx";
import { ProjectDocs } from "./ProjectDocs.tsx";
import { ProjectAssistant } from "./ProjectAssistant.tsx";
import { ProjectSkills } from "./ProjectSkills.tsx";
import { extensions } from "../../extensions.ts";
import { FolderScope } from "../chat/Tools.tsx";

const AGENTS = "AGENTS.md";

export function ProjectPage({ projectId, view, models, defaultModel }: { projectId: string; view: string; models: ModelInfo[]; defaultModel?: string | null }) {
  const project = useQuery({ queryKey: ["project", projectId], queryFn: () => api.project(projectId) });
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
  const p = project.data;
  if (!p) return <div className="p-8 text-sm text-neutral-500">Loading…</div>;
  // a view an extension adds (the research workspace)
  const ext = extensions()
    .flatMap((x) => x.web.projectViews ?? [])
    .find((v) => v.id === view);
  if (ext) return <ext.Component projectId={projectId} path={p.path} />;
  return view === "settings" ? (
    <ProjectSettings p={p} projectId={projectId} models={models} defaultModel={defaultModel} />
  ) : (
    <ProjectChats p={p} projectId={projectId} models={models} defaultModel={defaultModel} />
  );
}

/** The project's chats, newest first, with what new chats start with. */
function ProjectChats({ p, projectId, models, defaultModel }: { p: ProjectDetail; projectId: string; models: ModelInfo[]; defaultModel?: string | null }) {
  const { data: conversations = [] } = useQuery<Conversation[]>({ queryKey: ["conversations"], queryFn: api.conversations });
  const [filter, setFilter] = useState("");
  const chats = conversations.filter((c) => c.projectId === projectId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const shown = filter.trim() ? chats.filter((c) => c.title.toLowerCase().includes(filter.trim().toLowerCase())) : chats;
  const modelRef = p.defaults.model ?? defaultModel;
  const model = models.find((m) => m.ref === modelRef);
  const promptTokens = p.agentsTokens + p.modules.filter((m) => m.enabled).reduce((n, m) => n + m.tokens, 0);
  const masked = [p.pseudonymize && "names", p.mask && "identifiers"].filter(Boolean).join(" and ");
  const toSettings = () => navigate(`/p/${projectId}/settings`);
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-5 px-6 py-6">
        <header className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-2xl font-semibold">{p.name}</h1>
            {p.description && <p className="mt-1 text-sm text-neutral-500">{p.description}</p>}
          </div>
          {extensions()
            .flatMap((x) => x.web.projectViews ?? [])
            .map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => navigate(`/p/${projectId}/${v.id}`)}
                className="flex items-center gap-1.5 rounded-full border border-neutral-200 px-3 py-2 text-sm text-neutral-700 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
              >
                {v.icon && <v.icon size={15} />} {v.label}
              </button>
            ))}
          <button
            type="button"
            onClick={toSettings}
            className="flex items-center gap-1.5 rounded-full border border-neutral-200 px-3 py-2 text-sm text-neutral-700 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
          >
            <IconGear size={15} /> Settings
          </button>
          <button
            type="button"
            onClick={() => navigate(`/p/${projectId}/new`)}
            className="flex items-center gap-1.5 rounded-full bg-neutral-900 px-4 py-2 text-sm text-white dark:bg-neutral-100 dark:text-neutral-900"
          >
            <IconPlus size={15} /> New chat
          </button>
        </header>

        {p.error && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
            project.yaml: {p.error}
          </div>
        )}

        <button
          type="button"
          onClick={toSettings}
          className="self-start text-left text-xs text-neutral-500 hover:underline"
          title="Change in the project's settings"
        >
          New chats use {model?.displayName ?? modelRef ?? "the app's default model"}
          {p.defaults.effort ? ` (${p.defaults.effort} effort)` : ""} · ≈{formatTokens(promptTokens)} tokens of project instructions
          {p.library ? " · library on" : ""}
          {masked ? ` · ${masked} masked` : ""}
          {p.assistant?.on ? ` · assistant: answers only from your facts${p.assistant.online ? "" : ", local models only"}` : ""}
          {p.reads?.length ? ` · reads ${p.reads.length} other project${p.reads.length > 1 ? "s" : ""}` : ""}
        </button>

        <section className="flex flex-col gap-2">
          {chats.length > 8 && (
            <label className="flex items-center gap-2 rounded-lg border border-neutral-200 px-3 py-1.5 text-sm dark:border-neutral-700">
              <IconSearch size={14} className="text-neutral-400" />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={`Search ${chats.length} chats`}
                aria-label="Search this project's chats"
                className="flex-1 bg-transparent outline-none"
              />
            </label>
          )}
          {chats.length === 0 ? (
            <div className="rounded-xl border border-dashed border-neutral-300 px-4 py-8 text-center text-sm text-neutral-500 dark:border-neutral-700">
              No chats in this project yet.{" "}
              <button type="button" className="underline" onClick={() => navigate(`/p/${projectId}/new`)}>
                Start one
              </button>
            </div>
          ) : (
            <div className="flex flex-col divide-y divide-neutral-100 dark:divide-neutral-800/70">
              {shown.map((c) => (
                <a
                  key={c.id}
                  href={`/c/${c.id}`}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey) return;
                    e.preventDefault();
                    navigate(`/c/${c.id}`);
                  }}
                  className="flex items-baseline justify-between gap-3 rounded-lg px-3 py-2.5 text-sm hover:bg-neutral-100 dark:hover:bg-neutral-900"
                >
                  <span className="truncate">{c.title}</span>
                  <span className="shrink-0 text-xs text-neutral-500">{new Date(c.updatedAt).toLocaleDateString()}</span>
                </a>
              ))}
              {shown.length === 0 && <p className="px-3 py-2 text-sm text-neutral-500">No chat titles match.</p>}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

/** Everything about the project except its chats. */
function ProjectSettings({ p, projectId, models, defaultModel }: { p: ProjectDetail; projectId: string; models: ModelInfo[]; defaultModel?: string | null }) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string>(AGENTS);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: back to AGENTS.md when another project opens
  useEffect(() => setSelected(AGENTS), [projectId]);
  useEffect(() => {
    // the selected module was removed (here or on disk)
    if (selected !== AGENTS && !p.modules.some((m) => m.file === selected)) setSelected(AGENTS);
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

  const order = (files: string[]) =>
    apply(() => api.patchProject(projectId, { modules: files.map((f) => ({ file: f, enabled: p.modules.find((m) => m.file === f)!.enabled })) }));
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
        <div>
          <button
            type="button"
            onClick={() => navigate(`/p/${projectId}`)}
            className="mb-3 flex items-center gap-1 text-sm text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200"
          >
            <IconChevronLeft size={15} /> {p.name}: chats
          </button>
          <div className="text-xs font-medium uppercase tracking-wide text-neutral-500">Project settings</div>
        </div>
        <header className="flex flex-wrap items-start gap-4">
          <div className="min-w-0 flex-1">
            <input
              key={`name-${p.name}`}
              defaultValue={p.name}
              aria-label="Project name"
              onBlur={(e) =>
                e.target.value.trim() && e.target.value.trim() !== p.name && void apply(() => api.patchProject(projectId, { name: e.target.value }))
              }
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
            <button
              type="button"
              className="text-xs text-neutral-500 underline"
              onClick={() => void apply(() => api.patchProject(projectId, { defaults: { model: null } }))}
            >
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
            <input
              type="checkbox"
              checked={!!p.pseudonymize}
              onChange={(e) => void apply(() => api.patchProject(projectId, { pseudonymize: e.target.checked }))}
            />
            <span className="text-neutral-500">mask names</span>
          </label>
          <label className="flex items-center gap-1.5" title="New chats search your library (Library page) for what they're asked; each chat can change it">
            <input type="checkbox" checked={!!p.library} onChange={(e) => void apply(() => api.patchProject(projectId, { library: e.target.checked }))} />
            <span className="text-neutral-500">use the library</span>
          </label>
          {p.library && (
            <div title="The library folders new chats search (M31); each chat can change it">
              <FolderScope
                chosen={p.libraryFolders ?? []}
                onChange={(f) => void apply(() => api.patchProject(projectId, { libraryFolders: f.length ? f : null }))}
              />
            </div>
          )}
          <label className="flex items-center gap-1.5" title="New chats mask emails, phone numbers and other identifiers before sending to online models">
            <input type="checkbox" checked={!!p.mask} onChange={(e) => void apply(() => api.patchProject(projectId, { mask: e.target.checked }))} />
            <span className="text-neutral-500">mask identifiers</span>
          </label>
        </section>

        <ContextSection p={p} models={models} onPatch={(patch) => void apply(() => api.patchProject(projectId, patch))} />

        <ProjectAssistant p={p} onPatch={(patch) => void apply(() => api.patchProject(projectId, patch))} />

        <ProjectSkills projectId={projectId} />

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
              {p.modules.length === 0 && (
                <div className="px-3 py-1 text-xs text-neutral-500">Modules are optional prompt pieces you can switch on and off.</div>
              )}
              {p.modules.map((m) => (
                // biome-ignore lint/a11y/noStaticElementInteractions: drag to reorder modules; no keyboard reorder yet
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
                  <input
                    type="checkbox"
                    checked={m.enabled}
                    onChange={() => void toggle(m.file)}
                    title={m.enabled ? "Enabled" : "Disabled"}
                    aria-label={`Enable ${m.title}`}
                  />
                  <button
                    type="button"
                    onClick={() => setSelected(m.file)}
                    className={`min-w-0 flex-1 text-left ${m.enabled ? "" : "text-neutral-400 line-through"}`}
                  >
                    <span className="block truncate">{m.title}</span>
                    {(m.when || m.error) && (
                      <span className={`block truncate text-xs ${m.error ? "text-red-600" : "text-neutral-500"}`}>
                        {m.error ?? `only for ${m.when!.join(", ")}`}
                      </span>
                    )}
                  </button>
                  <span className="text-xs tabular-nums text-neutral-500">≈{formatTokens(m.tokens)}</span>
                  <button
                    type="button"
                    title="Remove module"
                    aria-label={`Remove ${m.title}`}
                    onClick={() =>
                      confirm(`Remove “${m.title}”? The file moves to the project's .trash folder.`) && void apply(() => api.deleteModule(projectId, m.file))
                    }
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
                Variables: <code>{"{{date}}"}</code>, <code>{"{{project.name}}"}</code>, <code>{"{{user.name}}"}</code>. A module's frontmatter can limit it to
                some models, e.g. <code>when: ollama:*</code>. HTML comments are not sent.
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

        {/* sections extensions add (a project's memory…) */}
        {extensions().map((x) => x.web.projectSection && <x.web.projectSection key={x.id} projectId={projectId} path={p.path} />)}

        <ProjectDocs projectId={projectId} model={models.find((m) => m.ref === (p.defaults.model ?? defaultModel))} />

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

/** Context settings (M21): how documents reach the model, the reading budget, and what summaries keep. */
function ContextSection({ p, models, onPatch }: { p: ProjectDetail; models: ModelInfo[]; onPatch: (patch: ProjectPatch) => void }) {
  const [keep, setKeep] = useState(p.summary?.keep ?? "");
  const [words, setWords] = useState(p.summary?.maxWords ? String(p.summary.maxWords) : "");
  const [budget, setBudget] = useState(String(p.retrieval?.budget ?? 20000));
  useEffect(() => {
    setKeep(p.summary?.keep ?? "");
    setWords(p.summary?.maxWords ? String(p.summary.maxWords) : "");
    setBudget(String(p.retrieval?.budget ?? 20000));
  }, [p.summary?.keep, p.summary?.maxWords, p.retrieval?.budget]);
  const field = "rounded-md border border-neutral-200 bg-transparent px-2 py-1 dark:border-neutral-700";
  return (
    <section className="flex flex-col gap-2 text-sm">
      <h2 className="text-sm font-semibold">Context</h2>
      <div className="flex flex-wrap items-center gap-3">
        <label
          className="flex items-center gap-1.5"
          title="Whole: pinned documents and attachments go into the prompt. In parts: the model gets their names and sizes and reads the parts it needs. Hybrid: small ones whole, large ones in parts."
        >
          <span className="text-neutral-500">documents</span>
          <select value={p.retrieval?.mode ?? "eager"} onChange={(e) => onPatch({ retrieval: { mode: e.target.value as RetrievalMode } })} className={field}>
            <option value="eager">whole, in the prompt</option>
            <option value="hybrid">small whole, large in parts</option>
            <option value="lazy">in parts, read by handle</option>
          </select>
        </label>
        <label className="flex items-center gap-1.5" title="How many tokens one answer may read from documents by handle">
          <span className="text-neutral-500">reading budget</span>
          <input
            value={budget}
            onChange={(e) => setBudget(e.target.value.replace(/\D/g, ""))}
            onBlur={() => Number(budget) >= 500 && Number(budget) !== p.retrieval?.budget && onPatch({ retrieval: { budget: Number(budget) } })}
            className={`${field} w-24 tabular-nums`}
            aria-label="Reading budget in tokens"
          />
          <span className="text-neutral-500">tokens per answer</span>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <label
          className="flex min-w-0 flex-1 items-center gap-1.5"
          title="What a summary of this project's chats must keep, besides goals, decisions and open questions"
        >
          <span className="shrink-0 text-neutral-500">summaries keep</span>
          <input
            value={keep}
            onChange={(e) => setKeep(e.target.value)}
            onBlur={() => keep !== (p.summary?.keep ?? "") && onPatch({ summary: { keep: keep.trim() || null } })}
            placeholder="e.g. amounts, deadlines, parties, open risks"
            className={`${field} min-w-0 flex-1`}
          />
        </label>
        <label className="flex items-center gap-1.5">
          <span className="text-neutral-500">at most</span>
          <input
            value={words}
            onChange={(e) => setWords(e.target.value.replace(/\D/g, ""))}
            onBlur={() =>
              (Number(words) || null) !== (p.summary?.maxWords ?? null) && onPatch({ summary: { maxWords: Number(words) >= 50 ? Number(words) : null } })
            }
            placeholder="—"
            className={`${field} w-20 tabular-nums`}
            aria-label="Summary length in words"
          />
          <span className="text-neutral-500">words, by</span>
        </label>
        <ModelPicker models={models} value={p.summary?.model ?? null} onChange={(ref) => onPatch({ summary: { model: ref } })} placement="down" />
        {p.summary?.model && (
          <button type="button" className="text-xs text-neutral-500 underline" onClick={() => onPatch({ summary: { model: null } })}>
            the usual model
          </button>
        )}
      </div>
      <p className="text-xs text-neutral-500">
        Lines that start with <code>rule:</code> in your messages, and messages you mark Keep, are carried on word for word through every summary.
      </p>
    </section>
  );
}

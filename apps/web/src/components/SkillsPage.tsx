// Skills page (DESIGN.md §6.4): every skill the models can load — myllama's own, each project's,
// and Claude Code's — with a switch, its size, when it was last used, and its instructions (edited
// in place when the skill is myllama's or a project's; Claude's are read-only here).
import { formatTokens, type SkillDetail, type SkillInfo } from "@myllama/core";
import { Markdown } from "@myllama/markdown";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { api } from "../api.ts";
import { navigate } from "../router.ts";
import { FileEditor } from "./FileEditor.tsx";

const btn = "rounded-lg border border-neutral-200 px-3 py-1.5 text-sm hover:bg-neutral-100 disabled:opacity-40 dark:border-neutral-700 dark:hover:bg-neutral-800";
const input = "rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-sm outline-none focus:border-neutral-400 dark:border-neutral-700 dark:bg-neutral-900";

const SOURCE_LABEL: Record<SkillInfo["source"], string> = {
  myllama: "myllama",
  project: "project",
  claude: "Claude Code",
  "claude-synced": "Claude (synced)",
};

function ago(iso: string | null | undefined): string {
  if (!iso) return "never";
  const d = (Date.now() - new Date(iso).getTime()) / 1000;
  if (d < 60) return "just now";
  if (d < 3600) return `${Math.round(d / 60)} min ago`;
  if (d < 86400) return `${Math.round(d / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!on);
      }}
      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${on ? "bg-neutral-900 dark:bg-neutral-100" : "bg-neutral-300 dark:bg-neutral-600"}`}
    >
      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all dark:bg-neutral-900 ${on ? "left-[18px]" : "left-0.5"}`} />
    </button>
  );
}

export function SkillsPage({ name }: { name: string | null }) {
  const qc = useQueryClient();
  const skills = useQuery({ queryKey: ["skills"], queryFn: () => api.skills() });
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = skills.data ?? [];
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return t ? list.filter((s) => s.name.includes(t) || s.description.toLowerCase().includes(t)) : list;
  }, [list, q]);
  const claudeMode = ((settings.data?.config.skills as { claude?: string } | undefined)?.claude ?? "off") as "top" | "all" | "off";
  const [importing, setImporting] = useState(false);
  const onCount = list.filter((s) => s.enabled).length;
  const indexTokens = list.filter((s) => s.enabled).reduce((n, s) => n + Math.ceil((s.name.length + s.description.length + 4) / 4), 0);

  const toggle = async (s: SkillInfo, enabled: boolean) => {
    setError(null);
    try {
      qc.setQueryData(["skills"], await api.setSkillEnabled(s.name, enabled));
      void qc.invalidateQueries({ queryKey: ["context"] });
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const setClaude = async (mode: string) => {
    setError(null);
    try {
      qc.setQueryData(["settings"], await api.patchSettings("config", [{ path: ["skills", "claude"], value: mode }]));
      void qc.invalidateQueries({ queryKey: ["skills"] });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  if (name) return <SkillView name={name} onToggle={toggle} />;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-4xl flex-col gap-6 px-6 pb-16 pt-2">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Skills</h1>
          <p className="text-sm text-neutral-500">
            myllama's own instructions for particular kinds of tasks: folders with a SKILL.md in <code className="text-xs">~/.myllama/skills</code> (or a project's{" "}
            <code className="text-xs">skills</code> folder), the same format as Claude Code skills. Only a one-line index goes with each chat ({onCount} on, ≈
            {formatTokens(indexTokens)} tokens); the model loads a skill when a request matches it. Type <code className="text-xs">/skill name</code> in the composer to use one
            yourself. Claude Code's skills stay out of myllama unless you import them.
          </p>
        </div>
        {error && <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">{error}</div>}

        <div className="flex flex-wrap items-center gap-2">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search skills" aria-label="Search skills" className={`${input} min-w-0 flex-1`} />
          <button type="button" className={btn} onClick={() => setImporting((c) => !c)} aria-expanded={importing}>
            Import from Claude Code…
          </button>
          <button type="button" className={btn} onClick={() => setCreating((c) => !c)}>
            New skill
          </button>
        </div>
        {creating && <NewSkill onDone={() => setCreating(false)} />}
        {importing && <ImportPanel claudeMode={claudeMode} onClaudeMode={(m) => void setClaude(m)} onError={setError} />}

        <div className="flex flex-col divide-y divide-neutral-200 rounded-xl border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
          {skills.isLoading && <div className="px-4 py-3 text-sm text-neutral-500">Loading…</div>}
          {!skills.isLoading && shown.length === 0 && (
            <div className="px-4 py-3 text-sm text-neutral-500">
              {list.length ? "No skill matches." : "No skills yet. Create one, import one from Claude Code, or put skill folders in ~/.myllama/skills."}
            </div>
          )}
          {shown.map((s) => (
            <div
              key={s.name}
              role="link"
              tabIndex={0}
              onClick={() => navigate(`/skills/${encodeURIComponent(s.name)}`)}
              onKeyDown={(e) => e.key === "Enter" && navigate(`/skills/${encodeURIComponent(s.name)}`)}
              className="flex cursor-pointer items-start gap-3 px-4 py-3 hover:bg-neutral-50 dark:hover:bg-neutral-900"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className={`font-medium ${s.enabled ? "" : "text-neutral-400"}`}>{s.name}</span>
                  <span className="rounded bg-neutral-100 px-1.5 text-xs text-neutral-500 dark:bg-neutral-800">{SOURCE_LABEL[s.source]}</span>
                </div>
                <div className={`line-clamp-2 text-sm ${s.enabled ? "text-neutral-600 dark:text-neutral-300" : "text-neutral-400"}`}>{s.description || "(no description)"}</div>
                <div className="mt-0.5 text-xs text-neutral-500">
                  ≈{formatTokens(s.tokens)} tokens when loaded{s.resources.length ? ` · ${s.resources.length} file${s.resources.length === 1 ? "" : "s"}` : ""} · used{" "}
                  {s.uses ? `${s.uses}× · last ${ago(s.lastUsed)}` : "never"}
                </div>
              </div>
              <Switch on={s.enabled} onChange={(v) => void toggle(s, v)} label={`${s.name}: on`} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Claude Code's skills: copy one into myllama (it becomes myllama's own), or use them all directly. */
function ImportPanel({ claudeMode, onClaudeMode, onError }: { claudeMode: "top" | "all" | "off"; onClaudeMode: (m: string) => void; onError: (e: string | null) => void }) {
  const qc = useQueryClient();
  const claude = useQuery({ queryKey: ["skills", "claude"], queryFn: api.claudeSkills });
  const [busy, setBusy] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
      <p className="text-sm text-neutral-500">
        Import copies a skill from <code className="text-xs">~/.claude/skills</code> into <code className="text-xs">~/.myllama/skills</code>. The copy is myllama's: edit
        it here without touching Claude Code's, which stays as it is.
      </p>
      <div className="flex max-h-80 flex-col divide-y divide-neutral-100 overflow-y-auto dark:divide-neutral-800">
        {claude.isLoading && <div className="py-2 text-sm text-neutral-500">Loading…</div>}
        {claude.data?.length === 0 && <div className="py-2 text-sm text-neutral-500">No skills in ~/.claude/skills.</div>}
        {claude.data?.map((s) => (
          <div key={s.path} className="flex items-start gap-3 py-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2">
                <span className="text-sm font-medium">{s.name}</span>
                {s.source === "claude-synced" && <span className="rounded bg-neutral-100 px-1.5 text-xs text-neutral-500 dark:bg-neutral-800">synced</span>}
              </div>
              <div className="line-clamp-2 text-xs text-neutral-500">{s.description}</div>
            </div>
            {s.imported ? (
              <button type="button" className={`${btn} text-xs`} onClick={() => navigate(`/skills/${encodeURIComponent(s.name)}`)}>
                Imported
              </button>
            ) : (
              <button
                type="button"
                className={`${btn} text-xs`}
                disabled={busy !== null}
                onClick={async () => {
                  onError(null);
                  setBusy(s.name);
                  try {
                    qc.setQueryData(["skills"], await api.importSkill(s.name));
                    void qc.invalidateQueries({ queryKey: ["skills"] });
                  } catch (err) {
                    onError((err as Error).message);
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                {busy === s.name ? "Importing…" : "Import"}
              </button>
            )}
          </div>
        ))}
      </div>
      <label className="flex flex-wrap items-center gap-1.5 border-t border-neutral-100 pt-2 text-xs text-neutral-500 dark:border-neutral-800">
        Or use Claude Code's skills directly in every chat (not recommended: they come with Claude Code's own work):
        <select value={claudeMode} onChange={(e) => onClaudeMode(e.target.value)} className="rounded-md border border-neutral-200 bg-transparent px-1 py-0.5 dark:border-neutral-700" aria-label="Use Claude Code skills directly">
          <option value="off">no</option>
          <option value="top">its own skills</option>
          <option value="all">including synced</option>
        </select>
      </label>
    </div>
  );
}

function NewSkill({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient();
  const projects = useQuery({ queryKey: ["projects"], queryFn: api.projects });
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [projectId, setProjectId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const valid = /^[a-z0-9][a-z0-9-]{0,63}$/.test(name);
  return (
    <form
      className="flex flex-col gap-2 rounded-xl border border-neutral-200 p-4 dark:border-neutral-800"
      onSubmit={async (e) => {
        e.preventDefault();
        setError(null);
        try {
          const r = await api.createSkill({ name, description, projectId: projectId || null });
          await qc.invalidateQueries({ queryKey: ["skills"] });
          onDone();
          navigate(`/skills/${encodeURIComponent(r.name)}${projectId ? `?project=${projectId}` : ""}`);
        } catch (err) {
          setError((err as Error).message);
        }
      }}
    >
      <div className="flex flex-wrap gap-2">
        <input value={name} onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"))} placeholder="name, e.g. meeting-notes" aria-label="Skill name" className={`${input} w-56`} autoFocus />
        <select value={projectId} onChange={(e) => setProjectId(e.target.value)} className={input} aria-label="Where">
          <option value="">For all chats</option>
          {(projects.data ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              Project: {p.name}
            </option>
          ))}
        </select>
      </div>
      <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What it does and when to use it (the model reads this to decide)" aria-label="Description" className={input} />
      {error && <div className="text-sm text-red-600">{error}</div>}
      <div className="flex gap-2">
        <button type="submit" disabled={!valid} className={btn}>
          Create
        </button>
        <button type="button" onClick={onDone} className={btn}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function SkillView({ name, onToggle }: { name: string; onToggle: (s: SkillInfo, enabled: boolean) => Promise<void> }) {
  const project = new URLSearchParams(location.search).get("project");
  const skill = useQuery<SkillDetail>({ queryKey: ["skills", name, project], queryFn: () => api.skill(name, project) });
  const [preview, setPreview] = useState(false);
  const s = skill.data;
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-4xl flex-col gap-4 px-6 pb-16 pt-2">
        <button type="button" onClick={() => navigate("/skills")} className="self-start text-sm text-neutral-500 hover:underline">
          ← Skills
        </button>
        {skill.error && <div className="text-sm text-red-600">{(skill.error as Error).message}</div>}
        {s && (
          <>
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <h1 className="text-2xl font-semibold tracking-tight">{s.name}</h1>
                <p className="text-sm text-neutral-600 dark:text-neutral-300">{s.description || "(no description)"}</p>
                <p className="mt-1 break-all font-mono text-xs text-neutral-500">{s.path}</p>
                <p className="text-xs text-neutral-500">
                  {SOURCE_LABEL[s.source]} · ≈{formatTokens(s.tokens)} tokens · used {s.uses ? `${s.uses}× · last ${ago(s.lastUsed)}` : "never"}
                </p>
              </div>
              <Switch on={s.enabled} onChange={(v) => void onToggle(s, v).then(() => skill.refetch())} label={`${s.name}: on`} />
            </div>
            {s.resources.length > 0 && (
              <section>
                <h2 className="mb-1 text-sm font-medium">Files</h2>
                <p className="mb-1 text-xs text-neutral-500">
                  The model can read the text files with read_skill_file.{s.resources.some((r) => /\.(py|sh|js|ts)$/.test(r)) ? " Scripts aren't run; the model is told so." : ""}
                </p>
                <ul className="columns-2 font-mono text-xs text-neutral-600 dark:text-neutral-300">
                  {s.resources.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              </section>
            )}
            <section className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <h2 className="flex-1 text-sm font-medium">SKILL.md</h2>
                {s.file && (
                  <button type="button" className={btn} onClick={() => setPreview((p) => !p)}>
                    {preview ? "Edit" : "Preview"}
                  </button>
                )}
              </div>
              {s.file && !preview ? (
                <FileEditor path={s.file} className="h-[36rem]" foldFrontmatter onSaved={() => void skill.refetch()} />
              ) : (
                <div className="rounded-xl border border-neutral-200 px-5 py-4 dark:border-neutral-800">
                  {!s.file && <p className="mb-3 text-xs text-neutral-500">Claude Code's skills are read-only here; edit them in ~/.claude/skills.</p>}
                  <Markdown text={s.body} className="answer" />
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}

// A prompt file in the markdown editor (DESIGN.md §12.1): loads it, autosaves 1s after the last edit
// (atomic write on the server), reloads silently on outside edits when nothing is unsaved, and shows
// a conflict banner with a diff (Keep mine / Take theirs) otherwise. Earlier saves can be restored.
import type { FileVersion, RawFile } from "@myllama/core";
import { lineDiff, MarkdownEditor, type EditorMode } from "@myllama/editor";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../../api.ts";
import { onServerEvent } from "../../events.ts";
import { storage } from "../../util.ts";

const MODE_KEY = "myllama.editorMode";

type SaveState = "loading" | "saved" | "unsaved" | "saving" | "error";

interface Props {
  path: string;
  placeholder?: string;
  className?: string;
  /** called after each successful save */
  onSaved?: (f: RawFile) => void;
  autoFocus?: boolean;
  foldFrontmatter?: boolean;
}

export function FileEditor({ path, placeholder, className, onSaved, autoFocus, foldFrontmatter }: Props) {
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [state, setState] = useState<SaveState>("loading");
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<RawFile | null>(null);
  const [showDiff, setShowDiff] = useState(false);
  const [mode, setMode] = useState<EditorMode>(() => (storage.get(MODE_KEY) as EditorMode | null) ?? "source");
  const [versions, setVersions] = useState<FileVersion[] | null>(null);
  const base = useRef<string | undefined>(undefined);
  const latest = useRef(text);
  latest.current = text;
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;

  const load = useCallback(async () => {
    try {
      const f = await api.file(path);
      base.current = f.hash;
      dirty.current = false;
      setText(f.text);
      setState("saved");
      setConflict(null);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
      setState("error");
    }
  }, [path]);

  useEffect(() => {
    setState("loading");
    void load();
    return () => clearTimeout(timer.current);
  }, [load]);

  // a YAML file (M33): YAML highlighting, and its problems by line after each save
  const yaml = /\.ya?ml$/i.test(path);
  const [problems, setProblems] = useState<string[]>([]);
  const save = useCallback(
    async (opts: { force?: RawFile } = {}) => {
      clearTimeout(timer.current);
      const sent = latest.current;
      setState("saving");
      try {
        const f = await api.saveFile(path, sent, opts.force?.hash ?? base.current);
        base.current = f.hash;
        setProblems(f.problems ?? []);
        setConflict(null);
        setShowDiff(false);
        setError(null);
        if (latest.current === sent) {
          dirty.current = false;
          setState("saved");
        } else setState("unsaved");
        onSavedRef.current?.(f);
        void qc.invalidateQueries({ queryKey: ["project"] });
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          setConflict((err.body as { current: RawFile }).current);
          setState("unsaved");
        } else {
          setError((err as Error).message);
          setState("error");
        }
      }
    },
    [path, qc],
  );

  const change = (t: string) => {
    if (t === latest.current) return;
    setText(t);
    dirty.current = true;
    setState("unsaved");
    clearTimeout(timer.current);
    if (!conflict) timer.current = setTimeout(() => void save(), 1000);
  };

  // outside edits (another window, another editor, the agent)
  useEffect(
    () =>
      onServerEvent((e) => {
        if (e.type !== "file_changed" || e.path !== path || e.hash === base.current) return;
        if (!dirty.current) void load();
        else void api.file(path).then((f) => f.hash !== base.current && setConflict(f));
      }),
    [path, load],
  );

  const takeTheirs = () => {
    if (!conflict) return;
    clearTimeout(timer.current);
    base.current = conflict.hash;
    dirty.current = false;
    setText(conflict.text);
    setConflict(null);
    setShowDiff(false);
    setState("saved");
  };

  const restore = async (v: FileVersion) => {
    if (!confirm(`Restore the version from ${new Date(v.ts).toLocaleString()}? The current text is kept in the history.`)) return;
    const { text: old } = await api.fileVersion(path, v.id);
    setVersions(null);
    change(old);
  };

  const status =
    state === "loading" ? "Loading…" : state === "saving" ? "Saving…" : state === "unsaved" ? "Unsaved" : state === "error" ? "Not saved" : "Saved";

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: catches ⌘S from the editor inside; not a control
    <div
      className={`flex min-h-0 flex-col gap-2 ${className ?? ""}`}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          if (!conflict) void save();
        }
      }}
    >
      {conflict && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
          <div className="flex flex-wrap items-center gap-2">
            <span className="flex-1">This file changed outside the editor while you had unsaved edits.</span>
            <button type="button" className="underline" onClick={() => setShowDiff((s) => !s)}>
              {showDiff ? "Hide diff" : "Show diff"}
            </button>
            <button
              type="button"
              className="rounded-md border border-amber-400 px-2 py-0.5 hover:bg-amber-100 dark:hover:bg-amber-900/40"
              onClick={() => void save({ force: conflict })}
            >
              Keep mine
            </button>
            <button type="button" className="rounded-md border border-amber-400 px-2 py-0.5 hover:bg-amber-100 dark:hover:bg-amber-900/40" onClick={takeTheirs}>
              Take theirs
            </button>
          </div>
          {showDiff && (
            <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-white p-2 font-mono text-xs leading-5 dark:bg-neutral-900">
              {lineDiff(conflict.text, text).map((l, i) => (
                <div
                  key={i}
                  className={l.kind === "add" ? "bg-green-100 dark:bg-green-950/60" : l.kind === "del" ? "bg-red-100 dark:bg-red-950/60" : "text-neutral-500"}
                >
                  {l.kind === "add" ? "+ " : l.kind === "del" ? "- " : "  "}
                  {l.text || " "}
                </div>
              ))}
              <div className="mt-1 text-neutral-400">- theirs (on disk) · + yours</div>
            </pre>
          )}
        </div>
      )}
      {error && <div className="text-sm text-red-700 dark:text-red-400">{error}</div>}
      <MarkdownEditor
        className="min-h-0 flex-1"
        value={text}
        onChange={change}
        language={yaml ? "yaml" : "markdown"}
        mode={mode}
        onModeChange={(m) => {
          setMode(m);
          storage.set(MODE_KEY, m);
        }}
        placeholder={placeholder}
        readOnly={state === "loading"}
        autoFocus={autoFocus}
        foldFrontmatter={foldFrontmatter}
        toolbarRight={
          <div className="relative flex items-center gap-2 text-xs">
            <span className={state === "error" ? "text-red-600" : "text-neutral-500"} title={path}>
              {status}
            </span>
            <button
              type="button"
              className="mle-tool"
              title="Earlier versions"
              onClick={() => (versions ? setVersions(null) : void api.fileVersions(path).then(setVersions))}
            >
              History
            </button>
            {versions && (
              <div className="absolute right-0 top-7 z-30 w-64 rounded-lg border border-neutral-200 bg-white p-1 shadow-lg dark:border-neutral-700 dark:bg-neutral-900">
                {versions.length === 0 && <div className="px-2 py-1.5 text-neutral-500">No saved versions yet</div>}
                {versions.map((v, i) => (
                  <button
                    key={v.id}
                    type="button"
                    disabled={i === 0 && v.hash === base.current}
                    onClick={() => void restore(v)}
                    className="flex w-full justify-between rounded px-2 py-1 text-left hover:bg-neutral-100 disabled:opacity-50 dark:hover:bg-neutral-800"
                  >
                    <span>{new Date(v.ts).toLocaleString()}</span>
                    <span className="text-neutral-400">{i === 0 && v.hash === base.current ? "current" : `${v.size.toLocaleString()} ch`}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        }
        status={<span className="font-mono">~/.myllama/{path}</span>}
      />
      {problems.length > 0 && (
        <ul
          className="mt-1 max-h-28 overflow-auto rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
          aria-label="Problems in this file"
        >
          {problems.map((x, i) => (
            <li key={i}>{x}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

// The canvas (DESIGN.md §12.2): documents open next to the chat, as tabs. Preview · Edit · Split · Diff,
// version history that follows the conversation's branch, save to project, export, selection actions.
// Your edits autosave as versions (one per editing session); the model's edits arrive as new versions.
import { estimateTokens, formatTokens, type CanvasDocument, type DocumentVersionMeta, type DocumentView, type ProjectSummary } from "@myllama/core";
import { lineDiff, MarkdownEditor } from "@myllama/editor";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, ApiError } from "../../api.ts";
import { modelLabel } from "../../util.ts";
import { DocPreview } from "./DocPreview.tsx";
import { IconChevronLeft, IconChevronRight, IconCopy, IconFolder } from "../ui/icons.tsx";
import { documentView } from "../../extensions.ts";

export type CanvasLayout = "side" | "overlay" | "window";
type Mode = "preview" | "edit" | "split" | "diff";

export interface LiveDoc {
  versionId: string;
  content: string;
  streaming: boolean;
}

export interface SelectionActions {
  ask: (doc: DocumentView, text: string) => void;
  instruct: (doc: DocumentView, text: string, instruction: string) => void;
  explain: (doc: DocumentView, text: string) => void;
  /** ⌘K in the editor: the chat's model rewrites the selection in place (M33) */
  rewrite?: (text: string, instruction: string) => Promise<string>;
}

interface Props {
  openIds: string[];
  activeId: string | null;
  onActivate: (id: string) => void;
  onCloseDoc: (id: string) => void;
  /** the chat's active leaf: versions follow this branch */
  leafId?: string | null;
  live: Record<string, LiveDoc>;
  layout: CanvasLayout;
  onLayout?: (l: CanvasLayout) => void;
  /** open version N of a document (from a chat card) */
  focus?: { id: string; versionId?: string; diff?: boolean; nonce: number } | null;
  actions?: SelectionActions;
  /** model edits are disabled while an answer streams */
  busy?: boolean;
}

const btn = "rounded-md px-2 py-1 text-xs hover:bg-neutral-100 disabled:opacity-40 dark:hover:bg-neutral-800";

export function Canvas(p: Props) {
  const active = p.activeId && p.openIds.includes(p.activeId) ? p.activeId : (p.openIds.at(-1) ?? null);
  return (
    <div className="flex h-full min-h-0 flex-col bg-white dark:bg-neutral-900">
      <div className="flex items-center gap-1 overflow-x-auto border-b border-neutral-200 px-2 pt-1.5 dark:border-neutral-800">
        {p.openIds.map((id) => (
          <Tab key={id} id={id} active={id === active} leafId={p.leafId} live={p.live[id]} onClick={() => p.onActivate(id)} onClose={() => p.onCloseDoc(id)} />
        ))}
        <div className="flex-1" />
        {p.onLayout && p.layout !== "window" && (
          <>
            <button
              type="button"
              className={btn}
              title={p.layout === "overlay" ? "Back to the side panel" : "Full window"}
              onClick={() => p.onLayout!(p.layout === "overlay" ? "side" : "overlay")}
            >
              {p.layout === "overlay" ? "⤡" : "⤢"}
            </button>
            {active && (
              <button type="button" className={btn} title="Open in a separate window (stays in sync)" onClick={() => p.onLayout!("window")}>
                ⧉
              </button>
            )}
          </>
        )}
      </div>
      {active ? (
        <DocPane
          key={active}
          id={active}
          leafId={p.leafId}
          live={p.live[active]}
          focus={p.focus?.id === active ? p.focus : null}
          actions={p.actions}
          busy={p.busy}
        />
      ) : (
        <div className="p-6 text-sm text-neutral-500">No document open.</div>
      )}
    </div>
  );
}

function Tab({
  id,
  active,
  leafId,
  live,
  onClick,
  onClose,
}: {
  id: string;
  active: boolean;
  leafId?: string | null;
  live?: LiveDoc;
  onClick: () => void;
  onClose: () => void;
}) {
  const q = useQuery({ queryKey: ["document", id, leafId ?? null], queryFn: () => api.document(id, leafId), retry: false });
  return (
    <div
      className={`group flex max-w-[14rem] items-center gap-1 rounded-t-lg border border-b-0 px-2.5 py-1 text-xs ${
        active
          ? "border-neutral-200 bg-white font-medium dark:border-neutral-700 dark:bg-neutral-900"
          : "border-transparent text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
      }`}
    >
      <button type="button" onClick={onClick} className="truncate" title={q.data?.document.title}>
        {live?.streaming && <span className="mr-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-violet-500 align-middle" />}
        {q.data?.document.title ?? (q.isError ? "(deleted)" : "…")}
      </button>
      <button type="button" onClick={onClose} aria-label="Close document" className="text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200">
        ×
      </button>
    </div>
  );
}

function DocPane({
  id,
  leafId,
  live,
  focus,
  actions,
  busy,
}: {
  id: string;
  leafId?: string | null;
  live?: LiveDoc;
  focus?: Props["focus"];
  actions?: SelectionActions;
  busy?: boolean;
}) {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ["document", id, leafId ?? null], queryFn: () => api.document(id, leafId) });
  const view = query.data;
  const [mode, setMode] = useState<Mode>("preview");
  /** a specific older version being looked at (null: the branch's current version) */
  const [pinned, setPinned] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!focus) return;
    setPinned(focus.versionId ?? null);
    setMode(focus.diff ? "diff" : "preview");
  }, [focus]);

  const versionId = pinned ?? view?.version.id ?? null;
  const meta = view?.versions.find((v) => v.id === versionId);
  const isCurrent = !!view && versionId === view.version.id;
  const pinnedContent = useQuery({
    queryKey: ["documentVersion", id, versionId],
    queryFn: () => api.documentVersion(id, versionId!),
    enabled: !!versionId && !isCurrent,
  });
  const parentId = meta?.parentVersionId ?? view?.versions.find((v) => meta && v.number === meta.number - 1)?.id ?? null;
  const parentContent = useQuery({
    queryKey: ["documentVersion", id, parentId],
    queryFn: () => api.documentVersion(id, parentId!),
    enabled: mode === "diff" && !!parentId,
  });

  // ----- editing (only the newest version can be edited)
  const editable = !!view && isCurrent && !view.newerElsewhere && !live?.streaming;
  const [draft, setDraft] = useState<string | null>(null);
  const base = useRef<string | null>(null);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [saveState, setSaveState] = useState<"saved" | "unsaved" | "saving" | "conflict">("saved");
  useEffect(() => {
    if (!view || dirty.current) return;
    base.current = view.document.currentVersionId;
    setDraft(null);
  }, [view]);

  const save = useCallback(async () => {
    clearTimeout(timer.current);
    if (draft === null || !base.current) return;
    const sent = draft;
    setSaveState("saving");
    try {
      const r = await api.saveDocument(id, { content: sent, baseVersionId: base.current, nodeId: leafId ?? null });
      base.current = r.version.id;
      dirty.current = false;
      setSaveState("saved");
      void qc.invalidateQueries({ queryKey: ["document", id] });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setSaveState("conflict");
      else {
        setError((err as Error).message);
        setSaveState("unsaved");
      }
    }
  }, [draft, id, leafId, qc]);

  useEffect(() => {
    if (!dirty.current || draft === null) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), 1000);
    return () => clearTimeout(timer.current);
  }, [draft, save]);

  // a model version arrived while you were editing
  useEffect(() => {
    if (view && dirty.current && base.current && view.document.currentVersionId !== base.current) setSaveState("conflict");
  }, [view]);

  if (query.isError) return <div className="p-6 text-sm text-neutral-500">This document was deleted.</div>;
  if (!view) return <div className="p-6 text-sm text-neutral-500">Loading…</div>;

  const doc = view.document;
  const streamingHere = live?.streaming && (!pinned || pinned === live.versionId);
  const content = streamingHere ? live!.content : (draft ?? (isCurrent ? view.content : (pinnedContent.data?.content ?? "")));
  const idx = view.versions.findIndex((v) => v.id === versionId);
  const go = (d: -1 | 1) => {
    const v = view.versions[idx + d];
    if (v) setPinned(v.id === view.version.id ? null : v.id);
  };

  const rename = async (title: string) => {
    if (!title.trim() || title === doc.title) return;
    await api.renameDocument(id, title).catch((e: Error) => setError(e.message));
    void qc.invalidateQueries({ queryKey: ["document", id] });
  };

  const edit = (t: string) => {
    dirty.current = true;
    setSaveState("unsaved");
    setDraft(t);
  };

  const body: ReactNode =
    mode === "diff" ? (
      <DiffView before={parentId ? (parentContent.data?.content ?? null) : ""} after={content} />
    ) : mode === "preview" || !editable ? (
      <div className="h-full overflow-auto p-5">
        <Preview doc={doc} versionId={versionId} content={content} streaming={!!streamingHere} />
      </div>
    ) : doc.type === "markdown" ? (
      <MarkdownEditor
        className="h-full rounded-none border-0"
        value={content}
        onChange={edit}
        mode={mode === "split" ? "split" : "source"}
        outline={false}
        rewrite={actions?.rewrite}
      />
    ) : (
      <div className="flex h-full min-h-0">
        <MarkdownEditor
          className={`h-full rounded-none border-0 ${mode === "split" ? "w-1/2" : "w-full"}`}
          value={content}
          onChange={edit}
          outline={false}
          rewrite={actions?.rewrite}
        />
        {mode === "split" && (
          <div className="h-full w-1/2 overflow-auto border-l border-neutral-200 p-4 dark:border-neutral-800">
            <Preview doc={doc} versionId={versionId} content={content} streaming={false} />
          </div>
        )}
      </div>
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-1.5 border-b border-neutral-200 px-3 py-2 dark:border-neutral-800">
        <div className="flex items-center gap-2">
          <input
            key={doc.title}
            defaultValue={doc.title}
            aria-label="Document title"
            onBlur={(e) => void rename(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
            className="min-w-0 flex-1 bg-transparent text-sm font-semibold outline-none"
          />
          <span className="text-xs text-neutral-500">
            {doc.type}
            {doc.language ? ` · ${doc.language}` : ""}
          </span>
          <span className="flex items-center text-xs">
            <button type="button" className={btn} onClick={() => go(-1)} disabled={idx <= 0} aria-label="Previous version">
              <IconChevronLeft size={13} />
            </button>
            <span className="tabular-nums" title={meta ? versionTitle(meta) : undefined}>
              v{meta?.number ?? "?"}
              <span className="text-neutral-400">/{view.versions.length}</span>
            </span>
            <button type="button" className={btn} onClick={() => go(1)} disabled={idx < 0 || idx >= view.versions.length - 1} aria-label="Next version">
              <IconChevronRight size={13} />
            </button>
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-lg border border-neutral-200 text-xs dark:border-neutral-700">
            {(["preview", "edit", "split", "diff"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                disabled={(m === "edit" || m === "split") && !editable}
                title={(m === "edit" || m === "split") && !editable ? "Only the newest version on this branch can be edited" : undefined}
                className={`px-2 py-0.5 capitalize disabled:opacity-40 ${mode === m ? "bg-neutral-100 dark:bg-neutral-800" : ""} ${m !== "preview" ? "border-l border-neutral-200 dark:border-neutral-700" : ""}`}
              >
                {m}
              </button>
            ))}
          </div>
          <div className="flex-1" />
          <SaveToProject view={view} onError={setError} />
          <ExportMenu view={view} versionId={versionId} content={content} />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 px-3 py-1 text-[11px] text-neutral-500">
        {meta && <span>{versionTitle(meta)}</span>}
        {meta?.note && <span>· {meta.note}</span>}
        {streamingHere && <span className="animate-pulse text-violet-600">· the model is writing…</span>}
        {!isCurrent && (
          <>
            <span>· viewing an older version</span>
            <button
              type="button"
              className="underline"
              onClick={async () => {
                await api.restoreDocument(id, versionId!, leafId ?? null).catch((e: Error) => setError(e.message));
                setPinned(null);
                void qc.invalidateQueries({ queryKey: ["document", id] });
              }}
            >
              Restore this version
            </button>
          </>
        )}
        {view.newerElsewhere && isCurrent && <span>· v{view.newerElsewhere} exists on another branch of the chat</span>}
        {editable && mode !== "preview" && mode !== "diff" && (
          <span className={saveState === "conflict" ? "text-amber-600" : ""}>
            · {saveState === "saving" ? "saving…" : saveState === "unsaved" ? "unsaved" : saveState === "conflict" ? "the model changed it meanwhile" : "saved"}
          </span>
        )}
        {saveState === "conflict" && (
          <button
            type="button"
            className="underline"
            onClick={() => {
              dirty.current = false;
              setDraft(null);
              setSaveState("saved");
              void qc.invalidateQueries({ queryKey: ["document", id] });
            }}
          >
            Take the new version (drops your unsaved edit)
          </button>
        )}
        <span className="ml-auto tabular-nums">≈{formatTokens(estimateTokens(content))} tokens</span>
      </div>
      {error && <div className="px-3 pb-1 text-xs text-red-600">{error}</div>}
      {doc.path && (
        <div className="px-3 pb-1 text-[11px] text-neutral-500">
          Saved to the project as {doc.path.replace(/^projects\/[^/]+\/docs\//, "")}; new versions update it.
        </div>
      )}

      <SelectionArea doc={view} actions={actions} disabled={busy}>
        {body}
      </SelectionArea>
    </div>
  );
}

/** A document shown by type: an extension's view for its type (a notebook, M19), else the plain preview. */
function Preview({ doc, versionId, content, streaming }: { doc: CanvasDocument; versionId: string | null; content: string; streaming: boolean }) {
  const View = documentView(doc.type);
  return View ? (
    <View documentId={doc.id} versionId={versionId} content={content} streaming={streaming} conversationId={doc.conversationId ?? null} />
  ) : (
    <DocPreview type={doc.type} language={doc.language} content={content} streaming={streaming} />
  );
}

function versionTitle(v: DocumentVersionMeta): string {
  const who = v.author === "model" ? (v.modelRef ? modelLabel(v.modelRef) : "the model") : "you";
  return `v${v.number} by ${who} · ${new Date(v.updatedAt).toLocaleString()}`;
}

function DiffView({ before, after }: { before: string | null; after: string }) {
  if (before === null) return <div className="p-6 text-sm text-neutral-500">Loading…</div>;
  const lines = lineDiff(before, after);
  const changed = lines.filter((l) => l.kind !== "same").length;
  return (
    <div className="h-full overflow-auto p-3">
      <div className="mb-2 text-xs text-neutral-500">
        {changed ? `${changed} changed line${changed === 1 ? "" : "s"} against the previous version` : "No changes against the previous version"}
      </div>
      <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-5">
        {lines.map((l, i) => (
          <div
            key={i}
            className={
              l.kind === "add" ? "bg-green-100 dark:bg-green-950/60" : l.kind === "del" ? "bg-red-100 text-neutral-500 line-through dark:bg-red-950/60" : ""
            }
          >
            {l.kind === "add" ? "+ " : l.kind === "del" ? "- " : "  "}
            {l.text || " "}
          </div>
        ))}
      </pre>
    </div>
  );
}

/** Ask · Edit with instruction · Explain on selected text. */
function SelectionArea({ doc, actions, disabled, children }: { doc: DocumentView; actions?: SelectionActions; disabled?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [sel, setSel] = useState<{ text: string; x: number; y: number } | null>(null);
  const [instructing, setInstructing] = useState(false);
  const [instruction, setInstruction] = useState("");

  const onUp = () => {
    if (!actions) return;
    setTimeout(() => {
      const s = window.getSelection();
      const text = s?.toString().trim() ?? "";
      if (!s || !text || !s.rangeCount || !ref.current?.contains(s.anchorNode)) {
        if (!instructing) setSel(null);
        return;
      }
      const r = s.getRangeAt(0).getBoundingClientRect();
      const box = ref.current.getBoundingClientRect();
      setSel({ text, x: Math.min(Math.max(8, r.left - box.left), box.width - 300), y: Math.max(0, r.top - box.top - 40) });
      setInstructing(false);
    }, 0);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: reads the selection when a mouse drag ends; not a control
    <div ref={ref} className="relative min-h-0 flex-1" onMouseUp={onUp}>
      {children}
      {sel && actions && (
        <div
          className="absolute z-20 flex items-center gap-1 rounded-lg border border-neutral-200 bg-white p-1 text-xs shadow-lg dark:border-neutral-700 dark:bg-neutral-900"
          style={{ left: sel.x, top: sel.y }}
        >
          {instructing ? (
            <form
              className="flex items-center gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                if (!instruction.trim()) return;
                actions.instruct(doc, sel.text, instruction.trim());
                setSel(null);
                setInstruction("");
                setInstructing(false);
              }}
            >
              <input
                autoFocus
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                placeholder="How should this part change?"
                className="w-60 rounded border border-neutral-200 bg-transparent px-2 py-1 dark:border-neutral-700"
                onKeyDown={(e) => e.key === "Escape" && setSel(null)}
              />
              <button type="submit" className={btn} disabled={disabled}>
                Edit
              </button>
            </form>
          ) : (
            <>
              <button type="button" className={btn} onClick={() => (actions.ask(doc, sel.text), setSel(null))}>
                Ask
              </button>
              <button type="button" className={btn} onClick={() => setInstructing(true)} disabled={disabled}>
                Edit with instruction
              </button>
              <button type="button" className={btn} onClick={() => (actions.explain(doc, sel.text), setSel(null))} disabled={disabled}>
                Explain
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function SaveToProject({ view, onError }: { view: DocumentView; onError: (e: string) => void }) {
  const qc = useQueryClient();
  const { data: projects = [] } = useQuery<ProjectSummary[]>({ queryKey: ["projects"], queryFn: api.projects });
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const saved = view.document.projectId;
  const save = async (projectId: string) => {
    setOpen(false);
    try {
      const r = await api.saveDocumentToProject(view.document.id, projectId);
      setDone(`Saved to ${projects.find((p) => p.id === projectId)?.name ?? projectId}`);
      setTimeout(() => setDone(null), 3000);
      void qc.invalidateQueries({ queryKey: ["document", view.document.id] });
      void qc.invalidateQueries({ queryKey: ["projectDocs", projectId] });
      return r;
    } catch (err) {
      onError((err as Error).message);
    }
  };
  return (
    <div className="relative">
      <button
        type="button"
        className={`${btn} flex items-center gap-1`}
        onClick={() => setOpen((o) => !o)}
        title={saved ? "Saved to a project" : "Save to a project"}
      >
        <IconFolder size={13} />
        {done ?? (saved ? (projects.find((p) => p.id === saved)?.name ?? "Project") : "Save to project")}
      </button>
      {open && (
        <div className="absolute right-0 top-7 z-30 w-56 rounded-xl border border-neutral-200 bg-white p-1 text-sm shadow-lg dark:border-neutral-700 dark:bg-neutral-900">
          {projects.length === 0 && <div className="px-2 py-1.5 text-xs text-neutral-500">No projects yet: create one in the sidebar.</div>}
          {projects.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => void save(p.id)}
              className="block w-full truncate rounded-lg px-2 py-1.5 text-left hover:bg-neutral-100 dark:hover:bg-neutral-800"
            >
              {p.name}
              {p.id === saved ? " (update)" : ""}
            </button>
          ))}
          <div className="px-2 pb-1 pt-2 text-[11px] text-neutral-500">Pinned in the project: every chat there sees it.</div>
        </div>
      )}
    </div>
  );
}

function ExportMenu({ view, versionId, content }: { view: DocumentView; versionId: string | null; content: string }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const id = view.document.id;
  const md = view.document.type === "markdown";
  const items = useMemo(
    () =>
      [
        md
          ? { label: "Markdown (.md)", href: api.exportUrl(id, "md", { version: versionId ?? undefined }) }
          : { label: "File", href: api.exportUrl(id, "file", { version: versionId ?? undefined }) },
        md || view.document.type === "html" ? { label: "HTML", href: api.exportUrl(id, "html", { version: versionId ?? undefined }) } : null,
        md ? { label: "Word (.docx, needs Pandoc)", href: api.exportUrl(id, "docx", { version: versionId ?? undefined }) } : null,
      ].filter(Boolean) as Array<{ label: string; href: string }>,
    [id, md, versionId, view.document.type],
  );
  const print = () => {
    setOpen(false);
    const w = window.open(api.exportUrl(id, "html", { version: versionId ?? undefined, inline: true }), "_blank");
    w?.addEventListener("load", () => w.print());
  };
  return (
    <div className="relative flex items-center">
      <button
        type="button"
        className={btn}
        title="Copy"
        onClick={() => {
          void navigator.clipboard.writeText(content).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? "Copied" : <IconCopy size={13} />}
      </button>
      <button type="button" className={btn} onClick={() => setOpen((o) => !o)}>
        Export ▾
      </button>
      {open && (
        <div className="absolute right-0 top-7 z-30 w-56 rounded-xl border border-neutral-200 bg-white p-1 text-sm shadow-lg dark:border-neutral-700 dark:bg-neutral-900">
          {items.map((i) => (
            <a
              key={i.label}
              href={i.href}
              onClick={() => setOpen(false)}
              className="block rounded-lg px-2 py-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-800"
            >
              {i.label}
            </a>
          ))}
          {md && (
            <button type="button" onClick={print} className="block w-full rounded-lg px-2 py-1.5 text-left hover:bg-neutral-100 dark:hover:bg-neutral-800">
              PDF (print)
            </button>
          )}
        </div>
      )}
    </div>
  );
}

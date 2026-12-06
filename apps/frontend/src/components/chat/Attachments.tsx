// Attached files (DESIGN.md §4): upload, chips with status, and a viewer for what the model reads.
import { formatTokens, type AttachmentRef, type UploadInfo } from "@myllama/core";
import { Markdown } from "@myllama/markdown";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { api } from "../../api.ts";
import { onServerEvent } from "../../events.ts";
import { formatBytes } from "../../util.ts";

export interface PendingFile {
  /** local id until uploaded */
  id: string;
  name: string;
  status: "uploading" | "pending" | "ready" | "error";
  info?: UploadInfo;
  error?: string;
}

/** Composer attachments: upload on add, follow extraction through live events. */
export function useAttachments() {
  const [files, setFiles] = useState<PendingFile[]>([]);

  useEffect(
    () =>
      onServerEvent((e) => {
        if (e.type !== "upload_ready") return;
        void api
          .upload(e.sha)
          .then((info) =>
            setFiles((list) => list.map((f) => (f.info?.sha === e.sha ? { ...f, info, status: info.status, error: info.error ?? undefined } : f))),
          );
      }),
    [],
  );

  const add = useCallback(async (list: File[]) => {
    const fresh = list.map((f) => ({ id: `${Date.now()}-${Math.random()}`, name: f.name || "pasted-image.png", status: "uploading" as const }));
    setFiles((cur) => [...cur, ...fresh]);
    await Promise.all(
      list.map(async (file, i) => {
        const id = fresh[i]!.id;
        try {
          const r = await api.uploadFiles([file.name ? file : new File([file], fresh[i]!.name, { type: file.type })]);
          const info = r.files?.[0];
          if (!info) throw new Error(r.errors?.[0] ?? r.error ?? "upload failed");
          // it may have finished extracting before we listened
          const latest = info.status === "pending" ? await api.upload(info.sha).catch(() => info) : info;
          setFiles((cur) => cur.map((f) => (f.id === id ? { ...f, info: latest, status: latest.status, error: latest.error ?? undefined } : f)));
        } catch (err) {
          setFiles((cur) => cur.map((f) => (f.id === id ? { ...f, status: "error", error: (err as Error).message } : f)));
        }
      }),
    );
  }, []);

  /** a file already on the server (an MCP resource read for you, M32) */
  const addUpload = useCallback((info: UploadInfo & { name: string }) => {
    setFiles((cur) => [...cur, { id: `${Date.now()}-${Math.random()}`, name: info.name, info, status: info.status, error: info.error ?? undefined }]);
  }, []);

  const remove = (id: string) => setFiles((cur) => cur.filter((f) => f.id !== id));
  const clear = () => setFiles([]);
  const ready = files.filter((f) => f.info && f.status !== "error").map((f) => ({ sha: f.info!.sha, name: f.name }));
  const busy = files.some((f) => f.status === "uploading");
  return { files, add, addUpload, remove, clear, ready, busy };
}

function icon(name: string, kind?: string): string {
  if (kind === "image") return "IMG";
  const ext = name.split(".").pop()?.toUpperCase() ?? "";
  return ext.length <= 4 ? ext : "FILE";
}

export function PendingChip({ f, onRemove, onOpen }: { f: PendingFile; onRemove: () => void; onOpen: () => void }) {
  const i = f.info;
  const detail =
    f.status === "uploading"
      ? "uploading…"
      : f.status === "pending"
        ? "reading…"
        : f.status === "error"
          ? (f.error ?? "failed")
          : i?.kind === "image"
            ? formatBytes(i.size)
            : [
                i?.pages ? `${i.pages} page${i.pages === 1 ? "" : "s"}` : null,
                i?.tokens ? `≈${formatTokens(i.tokens)} tokens` : null,
                i?.tables ? `${i.tables} table${i.tables === 1 ? "" : "s"}` : null,
              ]
                .filter(Boolean)
                .join(" · ");
  return (
    <div
      className={`group flex max-w-[16rem] items-center gap-2 rounded-xl border px-2 py-1.5 text-xs ${
        f.status === "error"
          ? "border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950/40"
          : "border-neutral-200 bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-800"
      }`}
      title={f.status === "error" ? f.error : i?.quality === "ocr" ? "Read with text recognition (scanned)" : undefined}
    >
      {i?.kind === "image" ? (
        <img src={api.uploadRawUrl(i.sha)} alt="" className="h-8 w-8 shrink-0 rounded object-cover" />
      ) : (
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded bg-white text-[10px] font-semibold text-neutral-500 dark:bg-neutral-900">
          {icon(f.name, i?.kind)}
        </span>
      )}
      <button type="button" onClick={onOpen} disabled={!i || f.status !== "ready"} className="min-w-0 flex-1 text-left">
        <span className="block truncate font-medium">{f.name}</span>
        <span
          className={`block truncate ${f.status === "error" ? "text-red-700 dark:text-red-300" : "text-neutral-500"} ${f.status === "pending" || f.status === "uploading" ? "animate-pulse" : ""}`}
        >
          {detail}
        </span>
      </button>
      <button type="button" onClick={onRemove} aria-label={`Remove ${f.name}`} className="text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200">
        ×
      </button>
    </div>
  );
}

/** An attachment on a sent message. */
export function AttachmentChip({ a, onOpen }: { a: AttachmentRef; onOpen: () => void }) {
  if (a.kind === "image") {
    return (
      <button type="button" onClick={onOpen} className="overflow-hidden rounded-xl border border-neutral-200 dark:border-neutral-700" title={a.name}>
        <img src={api.uploadRawUrl(a.sha)} alt={a.name} className="max-h-48 max-w-[16rem] object-contain" />
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex max-w-[16rem] items-center gap-2 rounded-xl border border-neutral-200 bg-white px-2 py-1.5 text-left text-xs hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-900 dark:hover:bg-neutral-800"
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded bg-neutral-100 text-[10px] font-semibold text-neutral-500 dark:bg-neutral-800">
        {icon(a.name)}
      </span>
      <span className="min-w-0">
        <span className="block truncate font-medium">{a.name}</span>
        <span className="block truncate text-neutral-500">
          {[a.pages ? `${a.pages} page${a.pages === 1 ? "" : "s"}` : null, a.tokens ? `≈${formatTokens(a.tokens)} tokens` : formatBytes(a.size)]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </span>
    </button>
  );
}

/** What the model reads from a file: the extracted markdown (or the image). */
export function AttachmentViewer({ sha, name, onClose }: { sha: string; name: string; onClose: () => void }) {
  const info = useQuery({ queryKey: ["upload", sha], queryFn: () => api.upload(sha) });
  const text = useQuery({
    queryKey: ["uploadText", sha],
    queryFn: () => api.uploadText(sha),
    enabled: info.data?.kind === "document" && info.data.status === "ready",
  });
  const [raw, setRaw] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  const i = info.data;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-label={name} className="flex max-h-[90vh] w-full max-w-3xl flex-col rounded-2xl bg-white shadow-2xl dark:bg-neutral-900">
        <div className="flex items-start gap-3 border-b border-neutral-200 px-5 py-3 dark:border-neutral-800">
          <div className="min-w-0 flex-1">
            <h2 className="truncate font-semibold">{name}</h2>
            {i && (
              <p className="text-xs text-neutral-500">
                {[
                  formatBytes(i.size),
                  i.pages ? `${i.pages} pages` : null,
                  i.tables ? `${i.tables} tables` : null,
                  i.tokens ? `≈${formatTokens(i.tokens)} tokens` : null,
                  i.extractor ? `read with ${i.extractor}` : null,
                  i.quality && i.quality !== "text" ? i.quality : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            )}
          </div>
          {i?.kind === "document" && (
            <button type="button" onClick={() => setRaw((r) => !r)} className="rounded-md px-2 py-1 text-xs hover:bg-neutral-100 dark:hover:bg-neutral-800">
              {raw ? "Rendered" : "Markdown"}
            </button>
          )}
          <a href={api.uploadRawUrl(sha)} download={name} className="rounded-md px-2 py-1 text-xs hover:bg-neutral-100 dark:hover:bg-neutral-800">
            Original
          </a>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md px-2 py-1 text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800">
            ×
          </button>
        </div>
        <div className="min-h-0 overflow-auto px-5 py-4">
          {i?.kind === "image" ? (
            <img src={api.uploadRawUrl(sha)} alt={name} className="mx-auto max-w-full" />
          ) : text.data === undefined ? (
            <p className="text-sm text-neutral-500">{i?.status === "error" ? i.error : "Loading…"}</p>
          ) : raw ? (
            <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-5">{text.data}</pre>
          ) : (
            <Markdown text={text.data.replace(/<!-- page (\d+) -->/g, "\n\n---\n*Page $1*\n\n")} className="answer" />
          )}
        </div>
        <p className="border-t border-neutral-200 px-5 py-2 text-xs text-neutral-500 dark:border-neutral-800">
          This is the text the model receives{i?.kind === "image" ? " (models that can't see images get only the file name)" : ""}.
        </p>
      </div>
    </div>
  );
}

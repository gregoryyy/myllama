// A document the model offered in its answer (canvas.auto: ask, M33): shown in the chat, folded after
// a few lines; "Open in canvas" makes it a canvas document (once; after that it opens that document).
import { Markdown } from "@myllama/markdown";
import { useState } from "react";

export interface Offer {
  title: string;
  docType: string;
  content: string;
  documentId?: string;
  streaming?: boolean;
}

export function DocumentOffer({ offer, onOpen }: { offer: Offer; onOpen?: () => Promise<void> | void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const long = offer.content.split("\n").length > 12;
  return (
    <div className="my-2 rounded-xl border border-neutral-200 dark:border-neutral-700">
      <div className="flex items-center gap-2 border-b border-neutral-100 px-3 py-1.5 text-sm dark:border-neutral-800">
        <span className="rounded bg-sky-50 px-1.5 text-xs font-semibold uppercase text-sky-700 dark:bg-sky-950/60 dark:text-sky-300">
          {offer.docType === "markdown" ? "md" : offer.docType.slice(0, 4)}
        </span>
        <span className="min-w-0 flex-1 truncate font-medium">{offer.title}</span>
        {offer.streaming ? (
          <span className="animate-pulse text-xs text-neutral-500">writing…</span>
        ) : (
          onOpen && (
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onOpen();
                } finally {
                  setBusy(false);
                }
              }}
              className="rounded-md border border-neutral-200 px-2 py-0.5 text-xs hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-800"
            >
              {offer.documentId ? "Show in canvas" : "Open in canvas"}
            </button>
          )
        )}
      </div>
      <div className={`relative overflow-hidden px-3 py-2 ${long && !open ? "max-h-64" : ""}`}>
        {offer.docType === "markdown" ? (
          <Markdown text={offer.content} className="answer" />
        ) : (
          <pre className="whitespace-pre-wrap break-words font-mono text-xs">{offer.content}</pre>
        )}
        {long && !open && <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-white dark:from-neutral-900" />}
      </div>
      {long && (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="w-full border-t border-neutral-100 py-1 text-xs text-neutral-500 hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-neutral-800/60"
        >
          {open ? "Show less" : "Show all"}
        </button>
      )}
    </div>
  );
}

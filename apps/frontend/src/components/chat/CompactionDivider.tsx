// "Compacted here" marker in the chat transcript.
import { nodeText, formatTokens, type CompactionInfo, type MessageNode } from "@myllama/core";
import { Markdown } from "@myllama/markdown";
import { useState } from "react";
import { IconChevronRight, IconLayers } from "../ui/icons.tsx";

/** Expands to the summary the model now gets instead of the earlier messages. */
export function CompactionDivider({ node }: { node: MessageNode }) {
  const [open, setOpen] = useState(false);
  const info = node.content.find((p): p is { type: "compaction"; info: CompactionInfo } => p.type === "compaction")?.info;
  return (
    <div className="text-xs text-neutral-500">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-3 hover:text-neutral-800 dark:hover:text-neutral-200"
      >
        <div className="h-px flex-1 bg-teal-200 dark:bg-teal-900" />
        <IconLayers size={13} className="text-teal-600" />
        <span>
          {info?.auto ? "Compacted automatically" : "Compacted"} here: {info?.messages ?? "earlier"} messages above
          {info ? ` (≈${formatTokens(info.tokensBefore)} → ≈${formatTokens(info.tokensAfter)} tokens)` : ""} are sent as a summary
        </span>
        <IconChevronRight size={12} className={`transition-transform ${open ? "rotate-90" : ""}`} />
        <div className="h-px flex-1 bg-teal-200 dark:bg-teal-900" />
      </button>
      {open && (
        <div className="mt-2 rounded-xl border border-teal-200 bg-teal-50/50 px-4 py-3 text-sm text-neutral-800 dark:border-teal-900 dark:bg-teal-950/20 dark:text-neutral-200">
          <Markdown text={nodeText(node)} className="answer" />
          <div className="mt-2 text-xs text-neutral-500">
            Summarized by {node.modelRef ?? "a model"}
            {info?.focus ? ` · focus: ${info.focus}` : ""} · {new Date(node.createdAt).toLocaleString()}. The original messages stay as they are.
          </div>
        </div>
      )}
    </div>
  );
}

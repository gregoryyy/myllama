// The buttons under a message: copy, download, the versions of a message.
import { copyText } from "@myllama/markdown";
import { useState, type ReactNode } from "react";
import { IconCheck, IconChevronLeft, IconChevronRight, IconCopy } from "../ui/icons.tsx";
import { messageAction } from "@myllama/ui/ui";

export const actionBtn = messageAction;

/** A rule that fired (rules.yaml…): which, and what it did. */
export function ActionButton({ title, onClick, disabled, children }: { title: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button type="button" title={title} aria-label={title} onClick={onClick} disabled={disabled} className={actionBtn}>
      {children}
    </button>
  );
}

export function CopyIcon({ text, title = "Copy" }: { text: string; title?: string }) {
  const [ok, setOk] = useState(false);
  return (
    <ActionButton
      title={title}
      onClick={async () => {
        if (await copyText(text)) {
          setOk(true);
          setTimeout(() => setOk(false), 1500);
        }
      }}
    >
      {ok ? <IconCheck size={15} /> : <IconCopy size={15} />}
    </ActionButton>
  );
}

/** Save text as a .md file, named after its first heading or line. */
export function downloadMarkdown(text: string, name?: string) {
  const first =
    name ??
    text
      .split("\n")
      .find((l) => l.trim())
      ?.replace(/^#+\s*/, "") ??
    "answer";
  const base =
    first
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "answer";
  const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: `${base}.md` });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface SiblingNav {
  index: number; // 0-based
  total: number;
  onPrev: () => void;
  onNext: () => void;
  disabled?: boolean;
}

export function Siblings({ nav }: { nav?: SiblingNav }) {
  if (!nav || nav.total < 2) return null;
  return (
    <span className="flex items-center text-xs tabular-nums text-neutral-500">
      <ActionButton title="Previous version" onClick={nav.onPrev} disabled={nav.disabled || nav.index === 0}>
        <IconChevronLeft size={14} />
      </ActionButton>
      <span role="img" aria-label={`version ${nav.index + 1} of ${nav.total}`}>
        {nav.index + 1}/{nav.total}
      </span>
      <ActionButton title="Next version" onClick={nav.onNext} disabled={nav.disabled || nav.index === nav.total - 1}>
        <IconChevronRight size={14} />
      </ActionButton>
    </span>
  );
}

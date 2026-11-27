import type { StopReason, Usage } from "@myllama/core";
import { Markdown, copyText } from "@myllama/markdown";
import { useState } from "react";
import { formatMs, formatTokens, modelLabel } from "../util.ts";
import { IconAlert, IconCheck, IconChevronRight, IconCopy } from "./icons.tsx";

function CopyIcon({ text, title = "Copy" }: { text: string; title?: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={async () => {
        if (await copyText(text)) {
          setOk(true);
          setTimeout(() => setOk(false), 1500);
        }
      }}
      className="rounded-md p-1.5 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-800 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
    >
      {ok ? <IconCheck size={15} /> : <IconCopy size={15} />}
    </button>
  );
}

export function UserMessage({ text, pending }: { text: string; pending?: boolean }) {
  return (
    <div className="group flex flex-col items-end gap-1">
      <div
        className={`max-w-[85%] whitespace-pre-wrap break-words rounded-3xl bg-neutral-100 px-4 py-2.5 leading-7 dark:bg-neutral-800 ${
          pending ? "opacity-70" : ""
        }`}
      >
        {text}
      </div>
      <div className="opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
        <CopyIcon text={text} />
      </div>
    </div>
  );
}

interface AssistantProps {
  text: string;
  thinking: string;
  streaming: boolean;
  /** ms spent thinking before the first text token, when measured live */
  thinkingMs?: number;
  modelRef?: string;
  usage?: Usage;
  stopReason?: StopReason;
  error?: string;
}

function Thinking({ text, active, ms }: { text: string; active: boolean; ms?: number }) {
  const [open, setOpen] = useState(false);
  const label = active ? "Thinking…" : ms ? `Thought for ${formatMs(ms)}` : "Thoughts";
  return (
    <div className="mb-3">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1 text-sm text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200"
        aria-expanded={open}
      >
        <IconChevronRight size={14} className={`transition-transform ${open ? "rotate-90" : ""}`} />
        <span className={active ? "animate-pulse" : ""}>{label}</span>
      </button>
      {open && <div className="thinking-text mt-2 border-l-2 border-neutral-200 pl-4 dark:border-neutral-700">{text}</div>}
    </div>
  );
}

function Footer({ modelRef, usage, stopReason, text }: Pick<AssistantProps, "modelRef" | "usage" | "stopReason" | "text">) {
  const parts: string[] = [];
  if (modelRef) parts.push(modelLabel(modelRef));
  if (usage) {
    parts.push(`${formatTokens(usage.inputTokens)} in · ${formatTokens(usage.outputTokens)} out`);
    if (usage.outputTokensPerSec) parts.push(`${usage.outputTokensPerSec} tok/s`);
    if (usage.ttftMs !== undefined) parts.push(`TTFT ${formatMs(usage.ttftMs)}`);
  }
  if (stopReason === "max_tokens") parts.push("stopped: length limit");
  if (stopReason === "aborted") parts.push("stopped");
  return (
    <div className="mt-1 flex items-center gap-1 text-xs text-neutral-500">
      {text && <CopyIcon text={text} />}
      <span className="truncate" title={usage ? `cached input: ${usage.cacheReadTokens ?? 0} · total ${formatMs(usage.durationMs)}` : undefined}>
        {parts.join(" · ")}
      </span>
    </div>
  );
}

export function AssistantMessage(p: AssistantProps) {
  const waiting = p.streaming && !p.text && !p.thinking;
  const thinkingActive = p.streaming && !p.text && !!p.thinking;
  return (
    <div className="group">
      {p.thinking && <Thinking text={p.thinking} active={thinkingActive} ms={p.thinkingMs} />}
      {waiting && (
        <div className="dots py-2 text-2xl leading-none text-neutral-400" aria-label="Waiting for the model">
          <span>•</span>
          <span>•</span>
          <span>•</span>
        </div>
      )}
      {p.text && <Markdown text={p.text} streaming={p.streaming} className="answer" />}
      {p.error && (
        <div className="mt-2 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          <IconAlert size={16} className="mt-0.5 shrink-0" />
          <span>{p.error}</span>
        </div>
      )}
      {!p.streaming && (
        <div className="opacity-60 transition-opacity group-hover:opacity-100">
          <Footer modelRef={p.modelRef} usage={p.usage} stopReason={p.stopReason} text={p.text} />
        </div>
      )}
    </div>
  );
}

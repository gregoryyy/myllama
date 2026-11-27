import type { ContentPart, ModelInfo, ResearchState, StopReason, Usage } from "@myllama/core";
import { Markdown, copyText } from "@myllama/markdown";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { formatMs, formatTokens, modelLabel, providerLabel } from "../util.ts";
import {
  IconAlert,
  IconBranch,
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconCopy,
  IconGlobe,
  IconPencil,
  IconRetry,
} from "./icons.tsx";
import { ModelPicker } from "./ModelPicker.tsx";
import { ResearchCard } from "./ResearchCard.tsx";

const actionBtn =
  "rounded-md p-1.5 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-800 disabled:pointer-events-none disabled:opacity-40 dark:hover:bg-neutral-800 dark:hover:text-neutral-200";

function ActionButton({ title, onClick, disabled, children }: { title: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button type="button" title={title} aria-label={title} onClick={onClick} disabled={disabled} className={actionBtn}>
      {children}
    </button>
  );
}

function CopyIcon({ text, title = "Copy" }: { text: string; title?: string }) {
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

export interface SiblingNav {
  index: number; // 0-based
  total: number;
  onPrev: () => void;
  onNext: () => void;
  disabled?: boolean;
}

function Siblings({ nav }: { nav?: SiblingNav }) {
  if (!nav || nav.total < 2) return null;
  return (
    <span className="flex items-center text-xs tabular-nums text-neutral-500">
      <ActionButton title="Previous version" onClick={nav.onPrev} disabled={nav.disabled || nav.index === 0}>
        <IconChevronLeft size={14} />
      </ActionButton>
      <span aria-label={`version ${nav.index + 1} of ${nav.total}`}>
        {nav.index + 1}/{nav.total}
      </span>
      <ActionButton title="Next version" onClick={nav.onNext} disabled={nav.disabled || nav.index === nav.total - 1}>
        <IconChevronRight size={14} />
      </ActionButton>
    </span>
  );
}

// ---------- user ----------

interface UserProps {
  text: string;
  pending?: boolean;
  siblings?: SiblingNav;
  /** omit to hide editing; busy disables it */
  onEdit?: (text: string) => void;
  busy?: boolean;
}

function EditBox({ initial, onCancel, onSave }: { initial: string; onCancel: () => void; onSave: (t: string) => void }) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, window.innerHeight * 0.5)}px`;
  }, [value]);
  useLayoutEffect(() => {
    const el = ref.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const save = () => {
    if (value.trim() && value !== initial) onSave(value);
    else onCancel();
  };
  return (
    <div className="w-full rounded-3xl bg-neutral-100 p-3 dark:bg-neutral-800">
      <textarea
        ref={ref}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onCancel();
          else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            save();
          }
        }}
        aria-label="Edit message"
        className="block w-full resize-none bg-transparent px-1 leading-7 outline-none"
      />
      <div className="mt-2 flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="rounded-full px-3 py-1.5 text-sm hover:bg-neutral-200 dark:hover:bg-neutral-700">
          Cancel
        </button>
        <button
          type="button"
          onClick={save}
          disabled={!value.trim() || value === initial}
          className="rounded-full bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-30 dark:bg-neutral-100 dark:text-neutral-900"
        >
          Send
        </button>
      </div>
    </div>
  );
}

export function UserMessage({ text, pending, siblings, onEdit, busy }: UserProps) {
  const [editing, setEditing] = useState(false);
  if (editing && onEdit) {
    return (
      <EditBox
        initial={text}
        onCancel={() => setEditing(false)}
        onSave={(t) => {
          setEditing(false);
          onEdit(t);
        }}
      />
    );
  }
  return (
    <div className="group flex flex-col items-end gap-1">
      <div
        className={`max-w-[85%] whitespace-pre-wrap break-words rounded-3xl bg-neutral-100 px-4 py-2.5 leading-7 dark:bg-neutral-800 ${
          pending ? "opacity-70" : ""
        }`}
      >
        {text}
      </div>
      {!pending && (
        <div
          className={`flex items-center transition-opacity focus-within:opacity-100 group-hover:opacity-100 ${
            siblings && siblings.total > 1 ? "opacity-100" : "opacity-0"
          }`}
        >
          <Siblings nav={siblings} />
          {onEdit && (
            <ActionButton title="Edit" onClick={() => setEditing(true)} disabled={busy}>
              <IconPencil size={15} />
            </ActionButton>
          )}
          <CopyIcon text={text} />
        </div>
      )}
    </div>
  );
}

// ---------- assistant ----------

export type SourcesPart = Extract<ContentPart, { type: "sources" }>;

/** Web search shown above an answer: live status, then the numbered sources the model may cite. */
function Sources({ sources, searching }: { sources?: SourcesPart; searching?: string }) {
  const [open, setOpen] = useState(false);
  if (searching) {
    return (
      <div className="mb-3 flex items-center gap-1.5 text-sm text-neutral-500">
        <IconGlobe size={14} />
        <span className="animate-pulse">
          {searching ? `Searching the web for “${searching.length > 60 ? `${searching.slice(0, 57)}…` : searching}”` : "Searching the web…"}
        </span>
      </div>
    );
  }
  if (!sources) return null;
  if (sources.error) {
    return (
      <div className="mb-3 flex items-center gap-1.5 text-sm text-neutral-500" title={sources.error}>
        <IconGlobe size={14} />
        Web search failed; answered without it.
      </div>
    );
  }
  const n = sources.results.length;
  return (
    <div className="mb-3">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex items-center gap-1 text-sm text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200"
      >
        <IconChevronRight size={14} className={`transition-transform ${open ? "rotate-90" : ""}`} />
        <IconGlobe size={14} />
        {n ? `${n} web source${n === 1 ? "" : "s"}` : "No web results"}
        {sources.provider && <span className="text-neutral-400">· {sources.provider}</span>}
      </button>
      {open && n > 0 && (
        <ol className="mt-2 space-y-1.5 border-l-2 border-neutral-200 pl-4 text-sm dark:border-neutral-700">
          {sources.results.map((r, i) => {
            let host = r.url;
            try {
              host = new URL(r.url).host.replace(/^www\./, "");
            } catch {
              /* keep raw */
            }
            return (
              <li key={r.url + i} className="min-w-0">
                <span className="mr-1 text-neutral-400">[{i + 1}]</span>
                <a href={r.url} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline dark:text-blue-400">
                  {r.title || host}
                </a>
                <span className="ml-1 text-xs text-neutral-400">{host}</span>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

interface AssistantProps {
  research?: ResearchState;
  sources?: SourcesPart;
  /** query while a web search is running */
  searching?: string;
  text: string;
  thinking: string;
  streaming: boolean;
  /** ms spent thinking before the first text token, when measured live */
  thinkingMs?: number;
  modelRef?: string;
  usage?: Usage;
  stopReason?: StopReason;
  error?: string;
  siblings?: SiblingNav;
  models?: ModelInfo[];
  onRetry?: (modelRef?: string) => void;
  onBranch?: () => void;
  busy?: boolean;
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

function stats(modelRef: string | undefined, usage: Usage | undefined, stopReason: StopReason | undefined): string {
  const parts: string[] = [];
  if (modelRef) {
    const provider = modelRef.slice(0, modelRef.indexOf(":"));
    // name the provider unless it's local Ollama, so the same model via two providers is distinguishable
    parts.push(provider && provider !== "ollama" ? `${providerLabel(provider)} · ${modelLabel(modelRef)}` : modelLabel(modelRef));
  }
  if (usage) {
    parts.push(`${formatTokens(usage.inputTokens)} in · ${formatTokens(usage.outputTokens)} out`);
    if (usage.outputTokensPerSec) parts.push(`${usage.outputTokensPerSec} tok/s`);
    if (usage.ttftMs !== undefined) parts.push(`TTFT ${formatMs(usage.ttftMs)}`);
  }
  if (stopReason === "max_tokens") parts.push("stopped: length limit");
  if (stopReason === "aborted") parts.push("stopped");
  return parts.join(" · ");
}

export function AssistantMessage(p: AssistantProps) {
  const waiting = p.streaming && !p.text && !p.thinking && !p.searching && !p.research;
  const thinkingActive = p.streaming && !p.text && !!p.thinking;
  const multi = !!p.siblings && p.siblings.total > 1;
  return (
    <div className="group">
      {p.research && <ResearchCard state={p.research} />}
      <Sources sources={p.sources} searching={p.research ? undefined : p.searching} />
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
        <div className={`mt-1 flex flex-wrap items-center gap-0.5 transition-opacity group-hover:opacity-100 ${multi ? "opacity-100" : "opacity-60"}`}>
          <Siblings nav={p.siblings} />
          {p.text && <CopyIcon text={p.text} />}
          {p.onRetry && (
            <span className="flex items-center">
              <ActionButton title="Retry" onClick={() => p.onRetry!()} disabled={p.busy}>
                <IconRetry size={15} />
              </ActionButton>
              {p.models && p.models.length > 1 && (
                <ModelPicker
                  models={p.models}
                  value={p.modelRef ?? null}
                  onChange={(ref) => p.onRetry!(ref)}
                  heading="Retry with…"
                  placement="up"
                  renderTrigger={({ toggle }) => (
                    <button
                      type="button"
                      title="Retry with another model"
                      aria-label="Retry with another model"
                      onClick={toggle}
                      disabled={p.busy}
                      className={`${actionBtn} -ml-1 px-0.5`}
                    >
                      <IconChevronDown size={12} />
                    </button>
                  )}
                />
              )}
            </span>
          )}
          {p.onBranch && (
            <ActionButton title="Branch into a new chat" onClick={p.onBranch} disabled={p.busy}>
              <IconBranch size={15} />
            </ActionButton>
          )}
          <span
            className="ml-1 truncate text-xs text-neutral-500"
            title={p.usage ? `cached input: ${p.usage.cacheReadTokens ?? 0} · total ${formatMs(p.usage.durationMs)}` : undefined}
          >
            {stats(p.modelRef, p.usage, p.stopReason)}
          </span>
        </div>
      )}
    </div>
  );
}

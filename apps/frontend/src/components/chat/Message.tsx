import { DocumentOffer, type Offer } from "./DocumentOffer.tsx";
import {
  checkCitations,
  citationBasis,
  type AssistantReport,
  type CitationCheckResult,
  type AttachmentRef,
  type ContentPart,
  type ToolCallRecord,
  type ConversationStats,
  type DocumentRef,
  type ModelInfo,
  type ReplyParams,
  type ResearchState,
  type RuleFiring,
  type StopReason,
  type Usage,
} from "@myllama/core";
import { AssistantReportCard } from "./AssistantReport.tsx";
import type { AnswerMark } from "@myllama/extension-api/web";
import { Markdown, copyText, safeHref } from "@myllama/markdown";
import { Fragment, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { formatMs, formatTokens, modelLabel, providerLabel } from "../../util.ts";
import {
  IconBooks,
  IconCanvas,
  IconAlert,
  IconBranch,
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconCopy,
  IconDownload,
  IconGlobe,
  IconPencil,
  IconRetry,
  IconPin,
  IconShield,
  IconColumns,
} from "../ui/icons.tsx";
import { AttachmentChip } from "./Attachments.tsx";
import { ToolCallRow } from "./Tools.tsx";
import { RetrievalTrace } from "./RetrievalTrace.tsx";
import { CitationPanel, VerdictBadge, citationSources, worstBySource } from "./Citations.tsx";
import { ModelPicker } from "./ModelPicker.tsx";
import { useDismiss } from "../../hooks/useDismiss.ts";
import { messageAction } from "@myllama/ui/ui";

const actionBtn = messageAction;

/** A rule that fired (rules.yaml…): which, and what it did. */
function RuleRow({ firing }: { firing: RuleFiring }) {
  return (
    <div className="my-1 flex items-start gap-2 rounded-lg border border-indigo-100 bg-indigo-50/60 px-3 py-1.5 text-sm text-indigo-900 dark:border-indigo-900/60 dark:bg-indigo-950/30 dark:text-indigo-200">
      <IconShield size={14} className="mt-0.5 shrink-0" />
      <span>
        <span className="font-medium">Rule “{firing.rule}”</span>
        <span className="text-indigo-700/80 dark:text-indigo-300/80"> · {firing.detail}</span>
        <span className="ml-1 text-xs text-indigo-500/80" title={`from ${firing.source}`}>
          ({firing.source})
        </span>
      </span>
    </div>
  );
}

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

function Siblings({ nav }: { nav?: SiblingNav }) {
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

// ---------- user ----------

interface UserProps {
  /** element id, so a link can scroll to this message */
  anchorId?: string;
  text: string;
  pending?: boolean;
  siblings?: SiblingNav;
  /** omit to hide editing; busy disables it */
  onEdit?: (text: string) => void;
  busy?: boolean;
  attachments?: AttachmentRef[];
  onOpenAttachment?: (a: AttachmentRef) => void;
  /** kept word for word through compaction; onKeep toggles it */
  kept?: boolean;
  onKeep?: () => void;
}

function EditBox({ initial, onCancel, onSave }: { initial: string; onCancel: () => void; onSave: (t: string) => void }) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: predates the linter; not reviewed yet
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

export function UserMessage({ text, pending, siblings, onEdit, busy, attachments, onOpenAttachment, anchorId, kept, onKeep }: UserProps) {
  // `rule:` lines are kept word for word through compaction, like a message marked Keep
  const hasRule = /^[ \t]*(?:rule|regel|règle|regla)[ \t]*:/im.test(text);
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
    <div id={anchorId} className="group flex flex-col items-end gap-1">
      {attachments && attachments.length > 0 && (
        <div className="flex max-w-[85%] flex-wrap justify-end gap-1.5">
          {attachments.map((a) => (
            <AttachmentChip key={`${a.sha}-${a.name}`} a={a} onOpen={() => onOpenAttachment?.(a)} />
          ))}
        </div>
      )}
      <div
        data-hl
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
          {onKeep && (
            <button
              type="button"
              title={kept ? "Kept word for word when the chat is summarized (click to stop)" : "Keep this message word for word when the chat is summarized"}
              aria-label={kept ? "Stop keeping" : "Keep"}
              aria-pressed={!!kept}
              onClick={onKeep}
              className={kept ? `${actionBtn} !text-teal-600 !opacity-100 dark:!text-teal-400` : actionBtn}
            >
              <IconPin size={15} />
            </button>
          )}
          <CopyIcon text={text} />
        </div>
      )}
      {!pending && (kept || hasRule) && (
        <div className="text-xs text-teal-700 dark:text-teal-400" title="Summaries of this chat carry it on word for word">
          {kept ? "Kept word for word" : "Rule kept word for word"}
        </div>
      )}
    </div>
  );
}

// ---------- assistant ----------

export type SourcesPart = Extract<ContentPart, { type: "sources" }>;

/** Web search shown above an answer: live status, then the numbered sources the model may cite. */
function Sources({ sources, searching, cited, check }: { sources?: SourcesPart; searching?: string; cited?: Set<number>; check?: CitationCheckResult }) {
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
  // the library, its knowledge graph (M42), or both
  const fromLibrary = /^library|knowledge graph/i.test(sources.provider ?? "");
  const worst = worstBySource(check);
  return (
    <div className="mb-3">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex items-center gap-1 text-sm text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200"
      >
        <IconChevronRight size={14} className={`transition-transform ${open ? "rotate-90" : ""}`} />
        {fromLibrary ? <IconBooks size={14} /> : <IconGlobe size={14} />}
        {sources.provider === "Library"
          ? n
            ? `${n} passage${n === 1 ? "" : "s"} from your library`
            : "Nothing found in the library"
          : n
            ? `${n} ${fromLibrary ? "" : "web "}source${n === 1 ? "" : "s"}`
            : "No web results"}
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
                <a href={safeHref(r.url)} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline dark:text-blue-400">
                  {r.title || host}
                </a>
                <span className="ml-1 text-xs text-neutral-400">{host}</span>
                {worst.get(i + 1) ? (
                  <span className="ml-2">
                    <VerdictBadge verdict={worst.get(i + 1)!} />
                  </span>
                ) : cited && cited.size > 0 && !cited.has(i + 1) ? (
                  <span className="ml-2 text-xs text-neutral-400">not cited</span>
                ) : null}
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
  /** what extensions add (M34): buttons in the action row, something above the text (deep research) */
  ext?: { actions?: ReactNode; top?: ReactNode; marks?: AnswerMark[] };
  sources?: SourcesPart;
  /** query while a web search is running */
  searching?: string;
  text: string;
  thinking: string;
  streaming: boolean;
  /** ms spent thinking before the first text token, when measured live */
  thinkingMs?: number;
  modelRef?: string;
  /** element id, so a link can scroll to this answer */
  anchorId?: string;
  /** how the answer was made (model settings, tools, library…) */
  params?: ReplyParams;
  /** show this message's versions side by side */
  onCompare?: () => void;
  /** briefly highlighted (opened from the Starred page) */
  highlight?: boolean;
  usage?: Usage;
  stopReason?: StopReason;
  error?: string;
  siblings?: SiblingNav;
  models?: ModelInfo[];
  onRetry?: (modelRef?: string) => void;
  onBranch?: () => void;
  busy?: boolean;
  citationCheck?: CitationCheckResult;
  onCheckCitations?: () => void;
  checkingCitations?: boolean;
  /** canvas documents this answer created or changed */
  documents?: DocumentRef[];
  /** documents offered in the answer (canvas.auto: ask, M33) */
  offers?: Offer[];
  onOpenOffer?: (index: number) => Promise<void> | void;
  /** tools the model called while answering */
  toolCalls?: ToolCallRecord[];
  /** rules that fired while answering (rules.yaml…) */
  rules?: RuleFiring[];
  /** the personal assistant's report (M45) */
  report?: AssistantReport;
  /** the question this answers (for the retrieval trace) */
  question?: string;
  /** messages you added while it was written (steering), with where in the text the model took them */
  steers?: SteerMark[];
  /** a call waiting for your approval */
  approval?: { id: string; callId: string; remember?: boolean | string; secret?: { label: string; url?: string | null } } | null;
  onApprove?: (id: string, ok: boolean, remember?: boolean, value?: string) => void;
  /** every call behind this answer (DESIGN.md §3.6), from the chat's stats */
  calls?: ConversationStats["perNode"][string];
  onOpenDocument?: (ref: DocumentRef) => void;
  onOpenInCanvas?: () => void;
}

/** A message you added while an answer was written, and where in its text the model took it. */
export interface SteerMark {
  text: string;
  at: number;
}

/** Steering marks of a saved answer: each at the length of the answer's text before it. */
export function steerMarks(content: ContentPart[]): SteerMark[] {
  let at = 0;
  const out: SteerMark[] = [];
  for (const p of content) {
    if (p.type === "text") at += p.text.length;
    else if (p.type === "steer") out.push({ text: p.text, at });
  }
  return out;
}

/** The answer's text cut where steering messages came in; each piece after a cut carries that message. */
function splitAtSteers(text: string, marks: SteerMark[]): Array<{ text: string; start: number; steer?: string }> {
  const out: Array<{ text: string; start: number; steer?: string }> = [];
  let start = 0;
  let steer: string | undefined;
  for (const m of [...marks].sort((a, b) => a.at - b.at)) {
    const at = Math.min(Math.max(m.at, start), text.length);
    out.push({ text: text.slice(start, at), start, steer });
    start = at;
    steer = m.text;
  }
  out.push({ text: text.slice(start), start, steer });
  return out;
}

function SteerRow({ text }: { text: string }) {
  return (
    <div
      className="my-2 flex items-start gap-2 rounded-lg bg-amber-50/70 px-3 py-1.5 text-sm dark:bg-amber-950/30"
      title="You added this while the answer was being written"
    >
      <span className="shrink-0 text-xs font-medium leading-5 text-amber-700 dark:text-amber-300">You added</span>
      <span className="min-w-0 whitespace-pre-wrap text-neutral-700 dark:text-neutral-300">{text}</span>
    </div>
  );
}

const DOC_ACTION: Record<DocumentRef["action"], string> = { created: "Wrote", rewritten: "Rewrote", edited: "Edited" };

/** "Edited Q3 report → v4 · 3 changes": opens the canvas at that version. */
function DocumentCard({ r, onOpen }: { r: DocumentRef; onOpen?: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="my-2 flex w-full max-w-md items-center gap-3 rounded-xl border border-neutral-200 px-3 py-2 text-left text-sm hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-800/60"
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sky-50 text-xs font-semibold uppercase text-sky-700 dark:bg-sky-950/60 dark:text-sky-300">
        {r.docType === "markdown" ? "md" : r.docType.slice(0, 4)}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{r.title}</span>
        <span className="block text-xs text-neutral-500">
          {DOC_ACTION[r.action]} · v{r.version}
          {r.action === "edited" ? ` · ${r.changes ?? 0} change${r.changes === 1 ? "" : "s"}` : ""}
          {r.failed ? ` · ${r.failed} not applied` : ""}
          {r.note ? ` · ${r.note}` : ""}
        </span>
      </span>
      <span className="text-xs text-neutral-400">{r.action === "created" ? "Open" : "Diff"}</span>
    </button>
  );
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

const CALL_KIND: Record<string, string> = {
  chat: "answer",
  research: "research",
  citation_check: "citation check",
  compaction: "compaction",
  tool_loop: "tool call",
  sampling: "MCP sampling call",
};

function usageDetails(u: Usage, calls?: ConversationStats["perNode"][string]): string {
  const lines = [
    `Input: ${u.inputTokens.toLocaleString()} tokens${u.estimated ? " (estimated)" : ""}`,
    u.cacheReadTokens ? `  read from cache: ${u.cacheReadTokens.toLocaleString()}` : "",
    u.cacheWriteTokens ? `  written to cache: ${u.cacheWriteTokens.toLocaleString()}` : "",
    `Output: ${u.outputTokens.toLocaleString()} tokens`,
    u.reasoningTokens ? `  of which reasoning: ${u.reasoningTokens.toLocaleString()}` : "",
    u.outputTokensPerSec ? `Speed: ${u.outputTokensPerSec} tokens/s` : "",
    u.ttftMs !== undefined ? `First token after ${formatMs(u.ttftMs)}` : "",
    u.durationMs !== undefined ? `Total time ${formatMs(u.durationMs)}` : "",
  ];
  if (calls) {
    const kinds = Object.entries(calls.kinds)
      .map(([k, n]) => `${n} ${CALL_KIND[k] ?? k}${n === 1 ? "" : "s"}`)
      .join(", ");
    lines.push(
      "",
      `All calls for this answer: ${kinds}`,
      `  ${calls.inputTokens.toLocaleString()} in · ${calls.outputTokens.toLocaleString()} out${calls.costUsd ? ` · ${formatUsd(calls.costUsd)}` : ""}${calls.priced ? "" : " (some calls have no price)"}`,
    );
  }
  return lines.filter((l) => l !== "").join("\n");
}

const WEB_LABEL = (w: ReplyParams["webSearch"], provider?: string) =>
  w === "native" ? `the provider's own search${provider ? ` (${providerLabel(provider)})` : ""}` : w ? "myllama's web search" : "off";

/** What an answer was made with, as label/value rows. */
export function paramRows(modelRef: string | undefined, params: ReplyParams | undefined, models?: ModelInfo[]): Array<[string, string]> {
  const rows: Array<[string, string]> = [];
  if (modelRef) {
    const i = modelRef.indexOf(":");
    const provider = modelRef.slice(0, i);
    rows.push(["Model", models?.find((m) => m.ref === modelRef)?.displayName ?? modelRef.slice(i + 1)]);
    rows.push(["Provider", `${providerLabel(provider)}${params?.providerType && params.providerType !== provider ? ` (${params.providerType})` : ""}`]);
  }
  if (!params) return rows;
  rows.push(["Effort", params.effort ?? "model default"]);
  if (params.temperature !== undefined) rows.push(["Temperature", String(params.temperature)]);
  if (params.contextWindow) rows.push(["Context window", `${formatTokens(params.contextWindow)} tokens`]);
  if (params.maxOutputTokens) rows.push(["Max output", `${formatTokens(params.maxOutputTokens)} tokens`]);
  rows.push(["Web search", WEB_LABEL(params.webSearch, params.providerType)]);
  rows.push(["Library", params.library ? "on" : "off"]);
  if (params.graph?.length) rows.push(["Knowledge graph", params.graph.join(", ")]);
  if (params.research) rows.push(["Deep research", "on"]);
  const tools = (params.tools ?? []).filter((t) => t !== "library_search");
  if (params.tools) rows.push(["Tools", tools.length ? tools.map((t) => (t.startsWith("mcp__") ? t.replace(/^mcp__/, "MCP ") : t)).join(", ") : "none"]);
  if (params.agent) rows.push(["Agent mode", `${params.agent.cwd} (${params.agent.approvals === "edits" ? "edits allowed" : "asks first"})`]);
  if (params.privacy) rows.push(["Masked", [params.privacy.names && "names", params.privacy.mask && "identifiers"].filter(Boolean).join(", ")]);
  return rows;
}

/** The answer's stats line; clicking it shows how the answer was made and what it used. */
function ReplyDetails(p: {
  modelRef?: string;
  params?: ReplyParams;
  usage?: Usage;
  calls?: ConversationStats["perNode"][string];
  models?: ModelInfo[];
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  // open below when there's no room above (an answer near the top of the window)
  const [below, setBelow] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false));
  const rows = paramRows(p.modelRef, p.params, p.models);
  return (
    <div ref={ref} className="relative ml-1 min-w-0">
      <button
        type="button"
        onClick={() => {
          setBelow((ref.current?.getBoundingClientRect().top ?? 1000) < 420);
          setOpen((o) => !o);
        }}
        aria-expanded={open}
        title="How this answer was made"
        className="block max-w-full truncate rounded px-1 text-left text-xs text-neutral-500 hover:bg-neutral-100 hover:text-neutral-700 dark:hover:bg-neutral-800 dark:hover:text-neutral-300"
      >
        {p.children}
      </button>
      {open && (
        <div
          className={`absolute ${below ? "top-7" : "bottom-7"} left-0 z-30 w-[22rem] max-w-[calc(100vw-2rem)] rounded-xl border border-neutral-200 bg-white p-3 text-xs shadow-lg dark:border-neutral-700 dark:bg-neutral-900`}
        >
          <div className="mb-1.5 font-medium text-neutral-700 dark:text-neutral-200">How this answer was made</div>
          <dl className="grid grid-cols-[7.5rem_1fr] gap-x-2 gap-y-1">
            {rows.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-neutral-500">{k}</dt>
                <dd className="min-w-0 break-words text-neutral-800 dark:text-neutral-200">{v}</dd>
              </div>
            ))}
          </dl>
          {!p.params && <p className="mt-1.5 text-neutral-500">Settings weren't recorded for answers from before this was added.</p>}
          {p.usage && (
            <pre className="mt-2 whitespace-pre-wrap border-t border-neutral-100 pt-2 font-sans text-neutral-600 dark:border-neutral-800 dark:text-neutral-400">
              {usageDetails(p.usage, p.calls)}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

function formatUsd(n: number): string {
  return n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
}

function stats(modelRef: string | undefined, usage: Usage | undefined, stopReason: StopReason | undefined): string {
  const parts: string[] = [];
  if (modelRef) {
    const provider = modelRef.slice(0, modelRef.indexOf(":"));
    // name the provider unless it's local Ollama, so the same model via two providers is distinguishable
    parts.push(provider && provider !== "ollama" ? `${providerLabel(provider)} · ${modelLabel(modelRef)}` : modelLabel(modelRef));
  }
  if (usage) {
    const approx = usage.estimated ? "≈" : "";
    parts.push(`${approx}${formatTokens(usage.inputTokens)} in · ${approx}${formatTokens(usage.outputTokens)} out`);
    if (usage.reasoningTokens) parts.push(`${formatTokens(usage.reasoningTokens)} reasoning`);
    if (usage.cacheReadTokens) parts.push(`${formatTokens(usage.cacheReadTokens)} cached`);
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
  const results = useMemo(() => (p.sources && !p.sources.error ? p.sources.results : []), [p.sources]);
  // [n] may refer to the stored search results or to a reference list the answer wrote itself
  const basis = useMemo(() => citationBasis(p.text, results), [p.text, results]);
  const chipSources = useMemo(() => (basis.sources.length ? citationSources(basis.sources, p.citationCheck) : undefined), [basis, p.citationCheck]);
  const cited = useMemo(
    () => (results.length && !p.streaming && !basis.fromAnswer ? new Set(checkCitations(basis.body, results.length).cited) : undefined),
    [basis, results.length, p.streaming],
  );
  return (
    <div
      id={p.anchorId}
      className={`group rounded-xl transition-shadow duration-700 ${p.highlight ? "ring-2 ring-amber-300/70 ring-offset-4 ring-offset-white dark:ring-amber-500/50 dark:ring-offset-neutral-950" : ""}`}
    >
      {p.ext?.top}
      <Sources sources={p.sources} searching={p.research ? undefined : p.searching} cited={cited} check={basis.fromAnswer ? undefined : p.citationCheck} />
      {p.thinking && <Thinking text={p.thinking} active={thinkingActive} ms={p.thinkingMs} />}
      {p.toolCalls?.map((c) => (
        <ToolCallRow
          key={c.id}
          call={c}
          approvalId={p.approval?.callId === c.id ? p.approval.id : undefined}
          remember={p.approval?.callId === c.id && p.approval.remember}
          secret={p.approval?.callId === c.id ? p.approval.secret : undefined}
          onApprove={p.onApprove}
        />
      ))}
      {p.rules
        ?.filter((r) => r.event !== "after_answer")
        .map((r, i) => (
          <RuleRow key={`b${i}`} firing={r} />
        ))}
      {waiting && (
        <div className="dots py-2 text-2xl leading-none text-neutral-400" role="status" aria-label="Waiting for the model">
          <span>•</span>
          <span>•</span>
          <span>•</span>
        </div>
      )}
      {p.steers?.length
        ? // the answer in pieces, with what you added where the model took it
          splitAtSteers(p.text, p.steers).map((seg, i, all) => (
            <Fragment key={i}>
              {seg.steer && <SteerRow text={seg.steer} />}
              {seg.text.trim() && (
                <Markdown
                  text={seg.text}
                  streaming={p.streaming && i === all.length - 1}
                  className="answer"
                  citations={chipSources}
                  citationsEnd={basis.listStart == null ? basis.listStart : Math.max(0, basis.listStart - seg.start)}
                />
              )}
            </Fragment>
          ))
        : p.text && (
            <Markdown
              text={p.text}
              streaming={p.streaming}
              className="answer"
              citations={chipSources}
              citationsEnd={basis.listStart}
              marks={p.streaming ? undefined : p.ext?.marks}
            />
          )}
      {p.documents?.map((r) => (
        <DocumentCard key={r.versionId} r={r} onOpen={p.onOpenDocument ? () => p.onOpenDocument!(r) : undefined} />
      ))}
      {p.offers?.map((o, i) => (
        <DocumentOffer key={i} offer={o} onOpen={p.onOpenOffer ? () => p.onOpenOffer!(i) : undefined} />
      ))}
      {p.text && !p.streaming && basis.sources.length > 0 && (
        <CitationPanel
          text={basis.body}
          sources={basis.sources}
          fromAnswer={basis.fromAnswer}
          check={p.citationCheck}
          onCheck={p.onCheckCitations}
          checking={p.checkingCitations}
        />
      )}
      {p.error && (
        <div className="mt-2 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          <IconAlert size={16} className="mt-0.5 shrink-0" />
          <span>{p.error}</span>
        </div>
      )}
      {p.rules
        ?.filter((r) => r.event === "after_answer")
        .map((r, i) => (
          <RuleRow key={`a${i}`} firing={r} />
        ))}
      {p.report && !p.streaming && <AssistantReportCard report={p.report} />}
      {!p.streaming && (
        <div
          className={`mt-1 flex flex-wrap items-center gap-0.5 transition-opacity group-hover:opacity-100 has-[[aria-expanded=true]]:opacity-100 ${multi ? "opacity-100" : "opacity-60"}`}
        >
          <Siblings nav={p.siblings} />
          {p.text && <CopyIcon text={p.text} />}
          {p.ext?.actions}
          {p.text && (
            <ActionButton title="Download as Markdown" onClick={() => downloadMarkdown(p.text!)}>
              <IconDownload size={15} />
            </ActionButton>
          )}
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
          {p.text && p.onOpenInCanvas && (
            <ActionButton title="Open in canvas" onClick={p.onOpenInCanvas}>
              <IconCanvas size={15} />
            </ActionButton>
          )}
          {p.onCompare && (
            <ActionButton title="Show the versions side by side" onClick={p.onCompare}>
              <IconColumns size={15} />
            </ActionButton>
          )}
          {p.onBranch && (
            <ActionButton title="Branch into a new chat" onClick={p.onBranch} disabled={p.busy}>
              <IconBranch size={15} />
            </ActionButton>
          )}
          <RetrievalTrace calls={p.toolCalls} question={p.question} params={p.params} />
          <ReplyDetails modelRef={p.modelRef} params={p.params} usage={p.usage} calls={p.calls} models={p.models}>
            {stats(p.modelRef, p.usage, p.stopReason)}
            {p.calls && p.calls.costUsd > 0 ? ` · ${formatUsd(p.calls.costUsd)}` : ""}
            {p.calls && p.calls.calls > 1 ? ` · ${p.calls.calls} calls` : ""}
          </ReplyDetails>
        </div>
      )}
    </div>
  );
}

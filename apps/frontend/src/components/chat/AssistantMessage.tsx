// An answer: its sources, thinking, tool calls, text with citations, documents and the actions under it.
import { DocumentOffer, type Offer } from "./DocumentOffer.tsx";
import { formatUsd } from "@myllama/ui/util";
import {
  checkCitations,
  citationBasis,
  type AssistantReport,
  type CitationCheckResult,
  type ContentPart,
  type ToolCallRecord,
  type ConversationStats,
  type DocumentRef,
  type MessageNode,
  type ReplyParams,
  type ResearchState,
  type RuleFiring,
  type StopReason,
  type Usage,
} from "@myllama/core";
import { AssistantReportCard } from "./AssistantReport.tsx";
import { useChat } from "./chatContext.tsx";
import type { AnswerMark } from "@myllama/extension-api/web";
import { Markdown, safeHref } from "@myllama/markdown";
import { Fragment, useMemo, useState, type ReactNode } from "react";
import { formatMs } from "../../util.ts";
import {
  IconBooks,
  IconCanvas,
  IconAlert,
  IconBranch,
  IconChevronDown,
  IconChevronRight,
  IconDownload,
  IconGlobe,
  IconRetry,
  IconShield,
  IconColumns,
} from "../ui/icons.tsx";
import { ToolCallRow } from "./Tools.tsx";
import { RetrievalTrace } from "./RetrievalTrace.tsx";
import { CitationPanel, VerdictBadge, citationSources, worstBySource } from "./Citations.tsx";
import { ModelPicker } from "./ModelPicker.tsx";

import { actionBtn, ActionButton, CopyIcon, Siblings, downloadMarkdown, type SiblingNav } from "./messageActions.tsx";
import { ReplyDetails, stats } from "./replyDetails.tsx";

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
  /** the stored answer: retry, branch, citations and documents act on it, through the chat */
  node: MessageNode;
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
  citationCheck?: CitationCheckResult;
  /** canvas documents this answer created or changed */
  documents?: DocumentRef[];
  /** documents offered in the answer (canvas.auto: ask, M33) */
  offers?: Offer[];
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
  /** every call behind this answer (DESIGN.md §3.6), from the chat's stats */
  calls?: ConversationStats["perNode"][string];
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

export function AssistantMessage(p: AssistantProps) {
  const chat = useChat();
  const n = p.node;
  const busy = chat?.busy;
  const models = chat?.models;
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
          onApprove={chat?.approve}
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
        <DocumentCard key={r.versionId} r={r} onOpen={chat ? () => chat.openDocument(r) : undefined} />
      ))}
      {p.offers?.map((o, i) => (
        <DocumentOffer key={i} offer={o} onOpen={chat ? () => chat.openOffer(n, i) : undefined} />
      ))}
      {p.text && !p.streaming && basis.sources.length > 0 && (
        <CitationPanel
          text={basis.body}
          sources={basis.sources}
          fromAnswer={basis.fromAnswer}
          check={p.citationCheck}
          onCheck={chat ? () => chat.checkCitations(n) : undefined}
          checking={chat?.checkingId === n.id}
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
          {chat && (
            <span className="flex items-center">
              <ActionButton title="Retry" onClick={() => chat.retry(n)} disabled={busy}>
                <IconRetry size={15} />
              </ActionButton>
              {models && models.length > 1 && (
                <ModelPicker
                  models={models}
                  value={p.modelRef ?? null}
                  onChange={(ref) => chat.retry(n, ref)}
                  heading="Retry with…"
                  placement="up"
                  renderTrigger={({ toggle }) => (
                    <button
                      type="button"
                      title="Retry with another model"
                      aria-label="Retry with another model"
                      onClick={toggle}
                      disabled={busy}
                      className={`${actionBtn} -ml-1 px-0.5`}
                    >
                      <IconChevronDown size={12} />
                    </button>
                  )}
                />
              )}
            </span>
          )}
          {p.text && chat?.openInCanvas && (
            <ActionButton title="Open in canvas" onClick={() => chat.openInCanvas!(n)}>
              <IconCanvas size={15} />
            </ActionButton>
          )}
          {p.onCompare && (
            <ActionButton title="Show the versions side by side" onClick={p.onCompare}>
              <IconColumns size={15} />
            </ActionButton>
          )}
          {chat && (
            <ActionButton title="Branch into a new chat" onClick={() => chat.branch(n)} disabled={busy}>
              <IconBranch size={15} />
            </ActionButton>
          )}
          <RetrievalTrace calls={p.toolCalls} question={p.question} params={p.params} />
          <ReplyDetails modelRef={p.modelRef} params={p.params} usage={p.usage} calls={p.calls} models={models}>
            {stats(p.modelRef, p.usage, p.stopReason)}
            {p.calls && p.calls.costUsd > 0 ? ` · ${formatUsd(p.calls.costUsd)}` : ""}
            {p.calls && p.calls.calls > 1 ? ` · ${p.calls.calls} calls` : ""}
          </ReplyDetails>
        </div>
      )}
    </div>
  );
}

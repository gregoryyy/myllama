// Citation checks under an answer: deterministic warnings (markers pointing nowhere, unused sources)
// and the on-demand claim check (does each cited source support the sentence citing it?).
import { checkCitations, type CitationCheckResult, type ClaimVerdict, type WebSource } from "@myllama/core";
import type { CitationSource } from "@myllama/markdown";
import { useMemo, useState } from "react";
import { modelLabel } from "../../util.ts";
import { IconAlert, IconCheck, IconChevronRight } from "../ui/icons.tsx";

const RANK: Record<ClaimVerdict, number> = { unsupported: 0, partial: 1, unclear: 2, supported: 3 };
const LABEL: Record<ClaimVerdict, string> = { supported: "Supported", partial: "Partly supported", unsupported: "Not supported", unclear: "Couldn't verify" };
const TONE: Record<ClaimVerdict, string> = {
  supported: "text-green-700 dark:text-green-400",
  partial: "text-amber-700 dark:text-amber-400",
  unsupported: "text-red-700 dark:text-red-400",
  unclear: "text-neutral-500",
};

export function worstBySource(check: CitationCheckResult | undefined): Map<number, ClaimVerdict> {
  const out = new Map<number, ClaimVerdict>();
  for (const c of check?.claims ?? []) {
    const cur = out.get(c.source);
    if (!cur || RANK[c.verdict] < RANK[cur]) out.set(c.source, c.verdict);
  }
  return out;
}

/** Sources as the renderer's citation chips need them, with each source's worst verdict. */
export function citationSources(results: WebSource[], check: CitationCheckResult | undefined): CitationSource[] {
  const worst = worstBySource(check);
  return results.map((r, i) => {
    const claims = check?.claims.filter((c) => c.source === i + 1) ?? [];
    const counts = countVerdicts(claims);
    return {
      title: r.title,
      url: r.url,
      snippet: r.snippet,
      verdict: worst.get(i + 1),
      verdictNote:
        claims.length > 1
          ? `${claims.length} claims: ${(Object.keys(counts) as ClaimVerdict[]).map((v) => `${counts[v]} ${LABEL[v].toLowerCase()}`).join(", ")}`
          : undefined,
    };
  });
}

export function VerdictBadge({ verdict }: { verdict: ClaimVerdict }) {
  return <span className={`whitespace-nowrap text-xs font-medium ${TONE[verdict]}`}>{LABEL[verdict]}</span>;
}

function countVerdicts(claims: CitationCheckResult["claims"]): Partial<Record<ClaimVerdict, number>> {
  const counts: Partial<Record<ClaimVerdict, number>> = {};
  for (const c of claims) counts[c.verdict] = (counts[c.verdict] ?? 0) + 1;
  return counts;
}

function summary(check: CitationCheckResult): string {
  const counts = countVerdicts(check.claims);
  const parts = (["supported", "partial", "unsupported", "unclear"] as ClaimVerdict[])
    .filter((v) => counts[v])
    .map((v) => `${counts[v]} ${LABEL[v].toLowerCase()}`);
  return `${check.claims.length} citation${check.claims.length === 1 ? "" : "s"} checked: ${parts.join(", ")}`;
}

interface Props {
  /** the answer up to its own reference list, if it has one */
  text: string;
  sources: WebSource[];
  /** numbers refer to the answer's own reference list, not the search results */
  fromAnswer?: boolean;
  check?: CitationCheckResult;
  onCheck?: () => void;
  checking?: boolean;
}

/** Shown below an answer that has sources. */
export function CitationPanel({ text, sources, fromAnswer, check, onCheck, checking }: Props) {
  const [open, setOpen] = useState(false);
  const report = useMemo(() => checkCitations(text, sources.length), [text, sources.length]);
  if (!sources.length || (!report.cited.length && !report.invalid.length)) return null;

  return (
    <div className="mt-3 space-y-1.5 text-sm">
      {report.invalid.length > 0 && (
        <div className="flex items-start gap-1.5 text-red-700 dark:text-red-400">
          <IconAlert size={14} className="mt-0.5 shrink-0" />
          <span>
            Cites {report.invalid.map((n) => `[${n}]`).join(" ")}, but there {report.invalid.length === 1 ? "is no such source" : "are no such sources"} — the
            list has {sources.length}.
          </span>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-neutral-500">
        <span title={fromAnswer ? "The answer numbers its own reference list, so its citations are read against that list" : undefined}>
          Cites {report.cited.length} of {sources.length} {fromAnswer ? "references in its own list" : `source${sources.length === 1 ? "" : "s"}`}
          {report.uncited.length > 0 && report.cited.length > 0 ? ` (${report.uncited.length} unused)` : ""}
        </span>
        {check && check.status !== "running" && (
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            className="flex items-center gap-1 hover:text-neutral-800 dark:hover:text-neutral-200"
          >
            <IconChevronRight size={13} className={`transition-transform ${open ? "rotate-90" : ""}`} />
            {check.status === "error" ? `Check failed: ${check.error ?? "unknown error"}` : summary(check)}
          </button>
        )}
        {onCheck && report.cited.length > 0 && (
          <button
            type="button"
            onClick={onCheck}
            disabled={checking}
            className="rounded-md border border-neutral-200 px-2 py-0.5 text-xs hover:bg-neutral-100 disabled:opacity-60 dark:border-neutral-700 dark:hover:bg-neutral-800"
            title="Read the cited pages and check whether each one supports the sentence citing it"
          >
            {checking ? <span className="animate-pulse">Checking citations…</span> : check ? "Check again" : "Check citations"}
          </button>
        )}
      </div>
      {open && check && check.claims.length > 0 && (
        <ol className="space-y-2 border-l-2 border-neutral-200 pl-4 dark:border-neutral-700">
          {check.claims.map((c, i) => (
            <li key={i} className="min-w-0">
              <div className="flex flex-wrap items-baseline gap-x-2">
                {c.verdict === "supported" ? <IconCheck size={13} className="shrink-0 self-center text-green-600" /> : null}
                <VerdictBadge verdict={c.verdict} />
                <span className="text-xs text-neutral-400">source [{c.source}]</span>
              </div>
              <div className="text-neutral-700 dark:text-neutral-300">{c.claim}</div>
              {c.quote && <div className="mt-0.5 border-l-2 border-green-300 pl-2 text-xs italic text-neutral-500 dark:border-green-800">“{c.quote}”</div>}
              {c.note && <div className="mt-0.5 text-xs text-neutral-500">{c.note}</div>}
            </li>
          ))}
          <li className="text-xs text-neutral-400">
            Checked with {check.modelRef ? modelLabel(check.modelRef) : "the answer's model"}
            {check.unreadable.length ? ` · couldn't read ${check.unreadable.map((n) => `[${n}]`).join(" ")}, used the search snippet` : ""}. Quotes are
            confirmed to appear in the source; verdicts are the model's judgment.
          </li>
        </ol>
      )}
    </div>
  );
}

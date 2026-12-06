// The personal assistant's report under an answer (ROAD.md M45): what it used from the user's facts,
// what nothing backs, and what left this Mac. Folded to one line; a click shows the rest.
import type { AssistantReport } from "@myllama/core";
import { useState } from "react";
import { IconChevronRight } from "@myllama/ui/icons";

/** The one-line verdict. */
export function verdict(r: AssistantReport): { text: string; tone: "ok" | "warn" | "muted" } {
  const backed = r.sentences - r.unbacked.length - r.web;
  if (r.declined && !backed) return { text: "Not answerable from your facts", tone: "muted" };
  if (!r.sentences) return { text: "Nothing to check", tone: "muted" };
  if (!backed) return { text: "Nothing in this answer is backed by your facts", tone: "warn" };
  if (r.unbacked.length || r.web) return { text: `${backed} of ${r.sentences} statements backed by your facts`, tone: "warn" };
  return { text: `Every statement backed by your facts (${backed})`, tone: "ok" };
}

/** Where the answer was made and what was sent. */
export function privacyLine(r: AssistantReport): string {
  const model = r.model.ref.split(":").slice(1).join(":") || r.model.ref;
  if (!r.sent) return `Answered on this Mac (${model}): nothing left it.`;
  const masked = [r.sent.masked.names && "names", r.sent.masked.identifiers && "identifiers"].filter(Boolean).join(" and ");
  return `Sent to ${r.sent.provider} (${model})${masked ? ` with ${masked} masked` : ", unmasked"}.${r.withheld.length ? ` Kept on this Mac: ${r.withheld.join(", ")}.` : ""}`;
}

export function AssistantReportCard({ report: r }: { report: AssistantReport }) {
  const [open, setOpen] = useState(false);
  const v = verdict(r);
  const dot = v.tone === "ok" ? "bg-emerald-500" : v.tone === "warn" ? "bg-amber-500" : "bg-neutral-400";
  return (
    <div className="mt-2 rounded-lg border border-neutral-200 text-xs dark:border-neutral-800">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-neutral-600 dark:text-neutral-400"
      >
        <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />
        <span className="min-w-0 flex-1 truncate">
          {v.text} · {r.sent ? `sent to ${r.sent.provider}` : "nothing left this Mac"}
        </span>
        <IconChevronRight size={12} className={`shrink-0 transition-transform ${open ? "rotate-90" : ""}`} />
      </button>
      {open && (
        <dl className="grid grid-cols-[6.5rem_1fr] gap-x-2 gap-y-1 border-t border-neutral-200 px-2.5 py-2 dark:border-neutral-800">
          <dt className="text-neutral-500">Used</dt>
          <dd>
            {r.used.entities.length ? r.used.entities.join(", ") : "no things from the graph by name"}
            {r.used.memory ? "; memory" : ""}
          </dd>
          <dt className="text-neutral-500">Sources</dt>
          <dd>{r.used.sources.length ? r.used.sources.map((s) => `[${s.n}] ${s.title}`).join("; ") : "none cited"}</dd>
          {r.unbacked.length > 0 && (
            <>
              <dt className="text-neutral-500">Not backed</dt>
              <dd>
                <ul className="list-disc pl-4">
                  {r.unbacked.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              </dd>
            </>
          )}
          {r.web > 0 && (
            <>
              <dt className="text-neutral-500">From the web</dt>
              <dd>{r.web} statement(s) cite only web results, not your facts</dd>
            </>
          )}
          <dt className="text-neutral-500">Privacy</dt>
          <dd>{privacyLine(r)}</dd>
        </dl>
      )}
    </div>
  );
}

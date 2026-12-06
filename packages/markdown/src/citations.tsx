// Citation chips: [n] markers in an answer become numbered chips linked to the answer's sources, with a
// popover (title, site, snippet, claim-check verdict). Markers pointing at no source are flagged.
import { findCitations, type ClaimVerdict } from "@myllama/core";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";

export interface CitationSource {
  title: string;
  url: string;
  snippet?: string;
  /** worst verdict among the checked claims citing this source */
  verdict?: ClaimVerdict;
  /** e.g. "2 claims checked: 1 supported, 1 partly" */
  verdictNote?: string;
}

export const CitationContext = createContext<CitationSource[] | null>(null);

const INVALID = "#cite-x-";
const VALID = "#cite-";

/** Turn [n] markers into links the renderer shows as chips: [n](#cite-n), or [n](#cite-x-n) with no source. */
export function linkCitations(text: string, sourceCount: number): string {
  if (sourceCount <= 0) return text;
  let out = "";
  let pos = 0;
  for (const m of findCitations(text)) {
    out += text.slice(pos, m.start);
    out += m.numbers.map((n) => `[${n}](${n >= 1 && n <= sourceCount ? VALID : INVALID}${n})`).join("");
    pos = m.end;
  }
  return out + text.slice(pos);
}

/** Parse a chip href; null for ordinary links. */
export function citationHref(href: string | undefined): { n: number; valid: boolean } | null {
  if (!href) return null;
  if (href.startsWith(INVALID)) return { n: Number(href.slice(INVALID.length)), valid: false };
  const m = /^#cite-(\d+)$/.exec(href);
  return m ? { n: Number(m[1]), valid: true } : null;
}

const VERDICT_LABEL: Record<ClaimVerdict, string> = {
  supported: "Supported by this source",
  partial: "Partly supported",
  unsupported: "Not supported by this source",
  unclear: "Couldn't verify",
};

function host(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function CitationChip({ n, valid }: { n: number; valid: boolean }) {
  const sources = useContext(CitationContext);
  const src = valid ? sources?.[n - 1] : undefined;
  const [hover, setHover] = useState(false);
  const [pinned, setPinned] = useState(false);
  const open = hover || pinned;
  const [shift, setShift] = useState(0);
  const rootRef = useRef<HTMLSpanElement>(null);
  const popRef = useRef<HTMLSpanElement>(null);

  // keep the popover on screen
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs only when the listed values change, on purpose
  useLayoutEffect(() => {
    if (!open || !popRef.current) return;
    const r = popRef.current.getBoundingClientRect();
    const over = r.right - (window.innerWidth - 8);
    const under = 8 - (r.left - shift);
    setShift(over > 0 ? -over : Math.max(under, 0));
  }, [open]);

  useEffect(() => {
    if (!pinned) return;
    const onDown = (e: Event) => !rootRef.current?.contains(e.target as Node) && setPinned(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setPinned(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [pinned]);

  if (!src) {
    return (
      <span
        className="mdl-cite mdl-cite-invalid"
        role="img"
        title={`Cites [${n}], but there is no source ${n} in this answer's list`}
        aria-label={`citation ${n}, not in the sources`}
      >
        {n}?
      </span>
    );
  }
  const verdictCls = src.verdict ? ` mdl-cite-${src.verdict}` : "";
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hover preview; the button inside takes focus and clicks
    <span ref={rootRef} className="mdl-cite-wrap" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <button
        type="button"
        className={`mdl-cite${verdictCls}`}
        aria-label={`Source ${n}: ${src.title || host(src.url)}${src.verdict ? `, ${VERDICT_LABEL[src.verdict]}` : ""}`}
        aria-expanded={open}
        // hover shows the card; a click (or tap) pins it until a click elsewhere or Esc
        onClick={() => setPinned((p) => !p)}
      >
        {n}
      </button>
      {open && (
        <span ref={popRef} className="mdl-cite-pop" role="tooltip" style={shift ? { transform: `translateX(${shift}px)` } : undefined}>
          <a href={safeHref(src.url)} target="_blank" rel="noopener noreferrer" className="mdl-cite-title">
            [{n}] {src.title || host(src.url)}
          </a>
          <span className="mdl-cite-host">{host(src.url)}</span>
          {src.snippet && <span className="mdl-cite-snippet">{src.snippet}</span>}
          {src.verdict && (
            <span className={`mdl-cite-verdict mdl-cite-${src.verdict}`}>
              {VERDICT_LABEL[src.verdict]}
              {src.verdictNote ? ` · ${src.verdictNote}` : ""}
            </span>
          )}
        </span>
      )}
    </span>
  );
}

/**
 * A source's link, when it is a web address or a place in myllama (M28): sources come from search
 * results and providers, and a javascript: link would run in myllama's page.
 */
export function safeHref(url: string | undefined | null): string | undefined {
  if (!url) return undefined;
  return /^(https?:\/\/|#|\/(?!\/))/i.test(url.trim()) ? url : undefined;
}

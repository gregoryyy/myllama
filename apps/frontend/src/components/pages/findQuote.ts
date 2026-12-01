// Finding a quote in a rendered file (links with ?q=, from library citations and the knowledge graph).
// The quote comes from the file's Markdown source and the page shows it rendered, so both sides are
// compared without spaces, Markdown signs or case: "**Hybrid** search" in the source matches
// "Hybrid search" on the page, whichever elements it is split across.

const SKIP = /[\s*_`#>|~[\]()…]/;

/** The text as compared: no spaces, no Markdown signs, lower case. */
export function squash(text: string): string {
  let out = "";
  for (const c of text) if (!SKIP.test(c)) out += c.toLowerCase();
  return out;
}

/**
 * Where `quote` starts and ends in `hay` (already squashed), preferring the first match at or after
 * `from`. A quote that isn't found whole is looked for by its start (60, then 30 characters), since
 * a long quote may cross a table or a formula the page renders differently.
 */
export function locate(hay: string, quote: string, from = 0): { start: number; end: number } | null {
  const q = squash(quote);
  for (const n of [q.length, 60, 30]) {
    if (n > q.length || n < 8) continue;
    const needle = q.slice(0, n);
    let i = hay.indexOf(needle, from);
    if (i < 0) i = hay.indexOf(needle);
    if (i >= 0) return { start: i, end: i + needle.length };
  }
  return null;
}

/** A Range over `quote` in the text under `root`, after the element `after` when it is given and the quote occurs there. */
export function findQuote(root: HTMLElement, quote: string, after?: Element | null): Range | null {
  const at: Array<{ node: Text; i: number }> = [];
  let hay = "";
  let from = 0;
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
    if (after && !from && after.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING && !after.contains(n)) from = hay.length;
    const t = n.data;
    for (let i = 0; i < t.length; i++) {
      const c = t[i]!;
      if (SKIP.test(c)) continue;
      hay += c.toLowerCase();
      at.push({ node: n, i });
    }
  }
  const hit = locate(hay, quote, from);
  if (!hit) return null;
  const a = at[hit.start]!;
  const b = at[hit.end - 1]!;
  const r = document.createRange();
  r.setStart(a.node, a.i);
  r.setEnd(b.node, b.i + 1);
  return r;
}

/** Marks a range with the CSS highlight "ml-quote" (index.css), where the browser has the Highlight API. */
export function highlight(r: Range | null): void {
  const reg = (globalThis.CSS as unknown as { highlights?: Map<string, unknown> } | undefined)?.highlights;
  const H = (globalThis as unknown as { Highlight?: new (r: Range) => unknown }).Highlight;
  if (!reg || !H) return;
  if (r) reg.set("ml-quote", new H(r));
  else reg.delete("ml-quote");
}

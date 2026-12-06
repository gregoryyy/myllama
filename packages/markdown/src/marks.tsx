// Marks: names in an answer that something knows about (the knowledge graph's entities, M43), each
// underlined where it first appears, with a card on hover and an action on click. The text is
// matched after Markdown is parsed, so code, links and math are never marked.
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

export interface Mark {
  /** stable id (the entity's) */
  key: string;
  /** the names to look for, any case, as whole words */
  names: string[];
  /** what the card on hover shows */
  card: ReactNode;
  /** a click (the graph around it) */
  onOpen?: () => void;
  /** the accessible label ("Hybrid search, a method") */
  label?: string;
}

export const MarkContext = createContext<Mark[]>([]);

const PREFIX = "#mark-";

/** Parse a mark's href; null for ordinary links. */
export function markHref(href: string | undefined): number | null {
  if (!href?.startsWith(PREFIX)) return null;
  const n = Number(href.slice(PREFIX.length));
  return Number.isInteger(n) ? n : null;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A mark's names as one pattern, longest first, whole words only. */
export function namePattern(names: string[]): RegExp | null {
  const ns = [...names].filter((n) => n.trim().length >= 2).sort((a, b) => b.length - a.length);
  return ns.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${ns.map(esc).join("|")})(?![\\p{L}\\p{N}])`, "iu") : null;
}

/** Which block each mark goes in: the first whose source names it (so each is marked once per answer). */
export function assignMarks(blocks: string[], marks: Mark[]): number[][] {
  const out = blocks.map(() => [] as number[]);
  marks.forEach((m, i) => {
    const re = namePattern(m.names);
    if (!re) return;
    const b = blocks.findIndex((raw) => re.test(raw));
    if (b >= 0) out[b]!.push(i);
  });
  return out;
}

// a minimal hast shape (no dependency on the hast types)
interface HText {
  type: "text";
  value: string;
}
interface HElement {
  type: "element";
  tagName: string;
  properties?: Record<string, unknown>;
  children: HNode[];
}
type HNode = HText | HElement | { type: string; children?: HNode[] };

const SKIP = new Set(["code", "pre", "a", "script", "style", "svg"]);
const isMath = (el: HElement) => {
  const c = el.properties?.className;
  return Array.isArray(c) && c.some((x) => typeof x === "string" && x.startsWith("katex"));
};

/** A rehype plugin that wraps the first occurrence of each mark (by index into all marks) in a #mark-n link. */
export function rehypeMarks(marks: Mark[], indexes: number[]) {
  return () => (tree: HNode) => {
    const left = indexes.map((i) => ({ i, re: namePattern(marks[i]!.names) })).filter((x): x is { i: number; re: RegExp } => !!x.re);
    const walk = (node: HNode) => {
      if (!left.length || !("children" in node) || !node.children) return;
      if (node.type === "element" && (SKIP.has((node as HElement).tagName) || isMath(node as HElement))) return;
      const out: HNode[] = [];
      for (const child of node.children) {
        if (child.type !== "text") {
          walk(child);
          out.push(child);
          continue;
        }
        out.push(...split((child as HText).value));
      }
      node.children = out;
    };
    // the text, with the first match of every mark still left wrapped
    const split = (value: string): HNode[] => {
      let best: { k: number; at: number; len: number } | null = null;
      left.forEach((m, k) => {
        const hit = m.re.exec(value);
        if (hit && (!best || hit.index < best.at)) best = { k, at: hit.index, len: hit[0].length };
      });
      if (!best) return [{ type: "text", value } as HText];
      const { k, at, len } = best as { k: number; at: number; len: number };
      const [m] = left.splice(k, 1);
      const link: HElement = {
        type: "element",
        tagName: "a",
        properties: { href: `${PREFIX}${m!.i}` },
        children: [{ type: "text", value: value.slice(at, at + len) }],
      };
      const before: HText[] = at ? [{ type: "text", value: value.slice(0, at) }] : [];
      return [...before, link, ...split(value.slice(at + len))];
    };
    walk(tree);
  };
}

/** A marked name: dotted underline, the card on hover (a click pins it, or opens when the mark has an action). */
export function MarkChip({ n, children }: { n: number; children: ReactNode }) {
  const mark = useContext(MarkContext)[n];
  const [hover, setHover] = useState(false);
  const [shift, setShift] = useState(0);
  const popRef = useRef<HTMLSpanElement>(null);
  const [pinned, setPinned] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const open = hover || pinned;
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
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [pinned]);
  if (!mark) return <>{children}</>;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hover preview; the button inside takes focus and clicks
    <span ref={rootRef} className="mdl-mark-wrap" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <button
        type="button"
        className="mdl-mark"
        aria-label={mark.label}
        aria-expanded={open}
        onClick={() => (mark.onOpen ? mark.onOpen() : setPinned((p) => !p))}
      >
        {children}
      </button>
      {open && (
        <span ref={popRef} className="mdl-cite-pop mdl-mark-pop" role="tooltip" style={shift ? { transform: `translateX(${shift}px)` } : undefined}>
          {mark.card}
        </span>
      )}
    </span>
  );
}

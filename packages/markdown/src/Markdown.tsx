// Shared streaming-safe markdown renderer (chat now; canvas and editor preview later). DESIGN.md §2.6.
// Raw HTML in the source is never rendered: react-markdown escapes it unless rehype-raw is added, and it isn't.
import "katex/dist/katex.min.css";
import { isValidElement, memo, useMemo, useState, type ReactElement, type ReactNode } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { CodeBlock } from "./CodeBlock.tsx";
import { Mermaid } from "./Mermaid.tsx";
import { DOT_LANGS, DotBlock, MATH_LANGS, MathBlock, SVG_LANGS, SvgBlock } from "./RichBlocks.tsx";
import { CitationChip, CitationContext, citationHref, linkCitations, type CitationSource } from "./citations.tsx";
import { assignMarks, MarkChip, MarkContext, markHref, rehypeMarks, type Mark } from "./marks.tsx";
import { normalizeMath, repairPartial, splitBlocks } from "./prepare.ts";

export interface MarkdownProps {
  text: string;
  /** true while the text is still growing */
  streaming?: boolean;
  className?: string;
  options?: { math?: boolean; diagrams?: boolean };
  /** the answer's numbered sources: [n] markers become chips linked to them */
  citations?: CitationSource[];
  /** link markers only before this offset (where the answer's own reference list starts) */
  citationsEnd?: number | null;
  /** names to mark where they first appear (the knowledge graph's entities, M43); not while streaming */
  marks?: Mark[];
}

function codeText(children: ReactNode): string {
  if (typeof children === "string") return children;
  if (Array.isArray(children)) return children.map(codeText).join("");
  if (isValidElement<{ children?: ReactNode }>(children)) return codeText(children.props.children);
  return children == null ? "" : String(children);
}

function isLocalImage(src: string): boolean {
  // inline images of the common raster/vector types (data: SVG in <img> can't run scripts), and files
  // you uploaded; other addresses in myllama aren't fetched by themselves (M28)
  return /^data:image\/(png|jpe?g|gif|webp|avif|bmp|svg\+xml)[;,]/i.test(src) || /^\/api\/uploads\/[a-f0-9]{64}\/raw$/.test(src);
}

function RemoteImage({ src, alt }: { src: string; alt?: string }) {
  const [load, setLoad] = useState(false);
  if (load) return <img src={src} alt={alt ?? ""} referrerPolicy="no-referrer" loading="lazy" />;
  let host = src;
  try {
    host = new URL(src).host;
  } catch {
    /* relative or invalid */
  }
  return (
    <button type="button" className="mdl-btn mdl-image-placeholder" onClick={() => setLoad(true)}>
      Load image{alt ? ` “${alt}”` : ""} from {host}
    </button>
  );
}

function makeComponents(complete: boolean, diagrams: boolean): Components {
  return {
    pre({ children }) {
      const child = Array.isArray(children) ? children[0] : children;
      if (isValidElement<{ className?: string; children?: ReactNode }>(child)) {
        const lang = /language-([\w+#.-]+)/.exec(child.props.className ?? "")?.[1]?.toLowerCase() ?? "";
        const code = codeText(child.props.children).replace(/\n$/, "");
        if (lang === "mermaid" && diagrams) return <Mermaid code={code} complete={complete} />;
        if (SVG_LANGS.has(lang) && diagrams) return <SvgBlock code={code} complete={complete} />;
        if (DOT_LANGS.has(lang) && diagrams) return <DotBlock code={code} lang={lang} complete={complete} />;
        if (MATH_LANGS.has(lang)) return <MathBlock code={code} lang={lang} complete={complete} />;
        return <CodeBlock code={code} lang={lang} complete={complete} />;
      }
      return <pre>{children}</pre>;
    },
    a({ href, children }) {
      const cite = citationHref(href);
      if (cite) return <CitationChip n={cite.n} valid={cite.valid} />;
      const mark = markHref(href);
      if (mark !== null) return <MarkChip n={mark}>{children}</MarkChip>;
      // a place on the same page (a footnote and back) stays in the page
      if (href?.startsWith("#")) return <a href={href}>{children}</a>;
      return (
        <a href={href} target="_blank" rel="noopener noreferrer">
          {children}
        </a>
      );
    },
    img({ src, alt }) {
      if (typeof src !== "string" || !src) return null;
      return isLocalImage(src) ? <img src={src} alt={alt ?? ""} /> : <RemoteImage src={src} alt={alt} />;
    },
    table({ children }) {
      return (
        <div className="mdl-table-wrap">
          <table>{children}</table>
        </div>
      );
    },
  };
}

const COMPONENTS = {
  completeDiagrams: makeComponents(true, true),
  partialDiagrams: makeComponents(false, true),
  completeNoDiagrams: makeComponents(true, false),
  partialNoDiagrams: makeComponents(false, false),
};

/** Keep inline data: images (checked again by isLocalImage); everything else gets the default filter. */
function urlTransform(url: string, key: string): string {
  return key === "src" && /^data:image\//i.test(url) ? url : defaultUrlTransform(url);
}

const NO_MARKS: Mark[] = [];
const REMARK_MATH = [remarkGfm, remarkMath];
const REMARK_PLAIN = [remarkGfm];
const REHYPE_MATH = [[rehypeKatex, { throwOnError: false, strict: "ignore" }]] as never[];
const REHYPE_PLAIN: never[] = [];

const Block = memo(function Block({
  raw,
  complete,
  math,
  diagrams,
  marks,
}: {
  raw: string;
  complete: boolean;
  math: boolean;
  diagrams: boolean;
  /** the marks this block wraps (indexes into the answer's marks) */
  marks?: { all: Mark[]; here: number[] };
}): ReactElement {
  const components = diagrams
    ? complete
      ? COMPONENTS.completeDiagrams
      : COMPONENTS.partialDiagrams
    : complete
      ? COMPONENTS.completeNoDiagrams
      : COMPONENTS.partialNoDiagrams;
  return (
    <ReactMarkdown
      remarkPlugins={math ? REMARK_MATH : REMARK_PLAIN}
      rehypePlugins={
        marks?.here.length ? [...(math ? REHYPE_MATH : REHYPE_PLAIN), rehypeMarks(marks.all, marks.here) as never] : math ? REHYPE_MATH : REHYPE_PLAIN
      }
      components={components}
      urlTransform={urlTransform}
    >
      {raw}
    </ReactMarkdown>
  );
});

export function Markdown({ text, streaming = false, className, options, citations, citationsEnd, marks }: MarkdownProps) {
  const math = options?.math ?? true;
  const diagrams = options?.diagrams ?? true;
  const sourceCount = citations?.length ?? 0;
  const blocks = useMemo(() => {
    const end = citationsEnd ?? text.length;
    let t = sourceCount ? linkCitations(text.slice(0, end), sourceCount) + text.slice(end) : text;
    if (math) t = normalizeMath(t);
    if (streaming) t = repairPartial(t);
    return splitBlocks(t);
  }, [text, streaming, math, sourceCount, citationsEnd]);
  const placed = useMemo(() => (marks?.length && !streaming ? assignMarks(blocks, marks) : null), [blocks, marks, streaming]);

  return (
    <CitationContext.Provider value={citations ?? null}>
      <MarkContext.Provider value={marks ?? NO_MARKS}>
        <div className={className}>
          {blocks.map((raw, i) => (
            <Block
              key={i}
              raw={raw}
              complete={!streaming || i < blocks.length - 1}
              math={math}
              diagrams={diagrams}
              marks={placed?.[i]?.length ? { all: marks!, here: placed[i]! } : undefined}
            />
          ))}
        </div>
      </MarkContext.Provider>
    </CitationContext.Provider>
  );
}

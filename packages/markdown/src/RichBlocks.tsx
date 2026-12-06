// Fenced blocks rendered as visuals: ```svg, ```math / ```latex, ```dot / ```graphviz.
// SVG (from the model or from Graphviz) is shown through <img src="data:image/svg+xml…">, so scripts,
// event handlers and external fetches inside it can never run. A "Source" toggle shows the code.
import katex from "katex";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { CodeBlock } from "./CodeBlock.tsx";

export const SVG_LANGS = new Set(["svg", "image/svg+xml"]);
export const MATH_LANGS = new Set(["math", "latex", "tex", "katex"]);
export const DOT_LANGS = new Set(["dot", "graphviz", "gv"]);

function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function Frame({ lang, code, complete, error, children }: { lang: string; code: string; complete: boolean; error?: string | null; children?: ReactNode }) {
  const [source, setSource] = useState(false);
  if (!complete || error || source || !children) {
    return (
      <div>
        {error && (
          <div className="mdl-note mdl-note-error">
            Couldn't render {lang}: {error.split("\n")[0]}
          </div>
        )}
        {!complete && <div className="mdl-note">Renders when complete…</div>}
        {source && children && (
          <button type="button" className="mdl-btn mdl-btn-inline" onClick={() => setSource(false)}>
            Show rendered
          </button>
        )}
        <CodeBlock code={code} lang={lang} complete={complete} />
      </div>
    );
  }
  return (
    <div className="mdl-diagram not-prose">
      <div className="mdl-code-header">
        <span className="mdl-code-lang">{lang}</span>
        <span className="mdl-code-actions">
          <button type="button" className="mdl-btn" onClick={() => setSource(true)}>
            Source
          </button>
        </span>
      </div>
      <div className="mdl-diagram-body">{children}</div>
    </div>
  );
}

export function SvgBlock({ code, complete }: { code: string; complete: boolean }) {
  const ok = /<svg[\s>]/i.test(code) && /<\/svg>\s*$/i.test(code.trim());
  return (
    <Frame lang="svg" code={code} complete={complete} error={complete && !ok ? "not a complete <svg> document" : null}>
      {ok ? <img className="mdl-svg-img" src={svgDataUrl(code)} alt="Drawing from the answer" /> : null}
    </Frame>
  );
}

export function MathBlock({ code, lang, complete }: { code: string; lang: string; complete: boolean }) {
  const { html, error } = useMemo(() => {
    try {
      return { html: katex.renderToString(code, { displayMode: true, throwOnError: true, strict: "ignore", trust: false }), error: null };
    } catch (err) {
      return { html: null, error: (err as Error).message };
    }
  }, [code]);
  return (
    <Frame lang={lang} code={code} complete={complete} error={complete ? error : null}>
      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: KaTeX output with trust: false contains no links or scripts */}
      {html ? <div className="mdl-math" dangerouslySetInnerHTML={{ __html: html }} /> : null}
    </Frame>
  );
}

type Viz = { renderString(src: string, opts: { format: "svg" }): string };
let vizPromise: Promise<Viz> | null = null;

export function DotBlock({ code, lang, complete }: { code: string; lang: string; complete: boolean }) {
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!complete) return;
    let cancelled = false;
    vizPromise ??= import("@viz-js/viz").then((m) => m.instance() as Promise<Viz>);
    vizPromise
      .then((viz) => viz.renderString(code, { format: "svg" }))
      .then((s) => !cancelled && (setSvg(s), setError(null)))
      .catch((err: unknown) => !cancelled && setError(err instanceof Error ? err.message : String(err)));
    return () => {
      cancelled = true;
    };
  }, [code, complete]);
  return (
    <Frame lang={lang} code={code} complete={complete} error={error}>
      {svg ? <img className="mdl-svg-img" src={svgDataUrl(svg)} alt="Graphviz diagram" /> : null}
    </Frame>
  );
}

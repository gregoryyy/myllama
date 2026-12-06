import { createContext, useContext, useEffect, useState } from "react";
import { CopyButton } from "./CopyButton.tsx";

type Highlighter = (code: string, lang: string) => Promise<string>;
let highlighter: Promise<Highlighter> | null = null;

/** Lazy-load Shiki once; languages load on demand. */
function getHighlighter(): Promise<Highlighter> {
  highlighter ??= import("shiki").then(({ codeToHtml, bundledLanguages }) => {
    return (code: string, lang: string) =>
      codeToHtml(code, {
        lang: lang in bundledLanguages ? lang : "text",
        themes: { light: "github-light", dark: "github-dark" },
        defaultColor: false,
      });
  });
  return highlighter;
}

const LINE_NUMBERS_AFTER = 15;

/** Extra actions on code blocks, provided by the app (e.g. "Open in canvas"). */
export const CodeActionsContext = createContext<{ openInCanvas?: (code: string, lang: string) => void } | null>(null);

export function CodeBlock({ code, lang, complete }: { code: string; lang: string; complete: boolean }) {
  const actions = useContext(CodeActionsContext);
  const [html, setHtml] = useState<string | null>(null);
  const [wrap, setWrap] = useState(false);
  const lines = code.split("\n").length;

  useEffect(() => {
    // Highlight once the block is complete; plain text while it streams.
    if (!complete) return;
    let cancelled = false;
    getHighlighter()
      .then((hl) => hl(code, lang))
      .then((h) => !cancelled && setHtml(h))
      .catch(() => !cancelled && setHtml(null));
    return () => {
      cancelled = true;
    };
  }, [code, lang, complete]);

  const cls = [
    "mdl-code-body",
    wrap ? "mdl-wrap" : "",
    lines > LINE_NUMBERS_AFTER ? "mdl-linenos" : "",
  ].join(" ");

  return (
    <div className="mdl-code not-prose">
      <div className="mdl-code-header">
        <span className="mdl-code-lang">{lang || "text"}</span>
        <span className="mdl-code-actions">
          <button type="button" className="mdl-btn" onClick={() => setWrap((w) => !w)} aria-pressed={wrap}>
            {wrap ? "No wrap" : "Wrap"}
          </button>
          {actions?.openInCanvas && complete && (
            <button type="button" className="mdl-btn" onClick={() => actions.openInCanvas!(code, lang)} title="Open this code in the canvas">
              Canvas
            </button>
          )}
          <CopyButton text={code} />
        </span>
      </div>
      {html && complete ? (
        // biome-ignore lint/security/noDangerouslySetInnerHtml: Shiki escapes the code; the HTML contains only its own spans
        <div className={cls} dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <div className={cls}>
          <pre className="shiki">
            <code>
              {code.split("\n").map((l, i) => (
                <span key={i} className="line">
                  {l}
                  {"\n"}
                </span>
              ))}
            </code>
          </pre>
        </div>
      )}
    </div>
  );
}

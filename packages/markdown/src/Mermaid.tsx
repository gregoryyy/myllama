import { useEffect, useId, useState } from "react";
import { CodeBlock } from "./CodeBlock.tsx";

type MermaidApi = typeof import("mermaid").default;
let mermaidPromise: Promise<MermaidApi> | null = null;
let currentTheme: "dark" | "default" | null = null;

function prefersDark(): boolean {
  return typeof matchMedia !== "undefined" && matchMedia("(prefers-color-scheme: dark)").matches;
}

async function getMermaid(): Promise<MermaidApi> {
  mermaidPromise ??= import("mermaid").then((m) => m.default);
  const mermaid = await mermaidPromise;
  const theme = prefersDark() ? "dark" : "default";
  if (theme !== currentTheme) {
    // strict: no click handlers or HTML labels in diagrams from model output
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme });
    currentTheme = theme;
  }
  return mermaid;
}

export function Mermaid({ code, complete }: { code: string; complete: boolean }) {
  const id = `mmd-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);

  useEffect(() => {
    if (!complete) return;
    let cancelled = false;
    getMermaid()
      .then((m) => m.render(id, code))
      .then(({ svg }) => {
        if (!cancelled) {
          setSvg(svg);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
        // mermaid leaves an error element in the body on failure
        document.getElementById(`d${id}`)?.remove();
      });
    return () => {
      cancelled = true;
    };
  }, [code, complete, id]);

  if (!complete || error || !svg || showSource) {
    return (
      <div>
        {error && <div className="mdl-note mdl-note-error">Diagram could not be rendered: {error.split("\n")[0]}</div>}
        {!complete && <div className="mdl-note">Diagram renders when complete…</div>}
        {showSource && svg && (
          <button type="button" className="mdl-btn mdl-btn-inline" onClick={() => setShowSource(false)}>
            Show diagram
          </button>
        )}
        <CodeBlock code={code} lang="mermaid" complete={complete} />
      </div>
    );
  }
  return (
    <div className="mdl-diagram not-prose">
      <div className="mdl-code-header">
        <span className="mdl-code-lang">mermaid</span>
        <span className="mdl-code-actions">
          <button type="button" className="mdl-btn" onClick={() => setShowSource(true)}>
            Source
          </button>
        </span>
      </div>
      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: mermaid securityLevel "strict" sanitizes the SVG */}
      <div className="mdl-diagram-body" dangerouslySetInnerHTML={{ __html: svg }} />
    </div>
  );
}

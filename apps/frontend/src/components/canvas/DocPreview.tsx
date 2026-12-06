// Read-only rendering of a canvas document by type (DESIGN.md §12.2). HTML runs in a sandboxed iframe
// without same-origin and with a CSP that blocks all network access.
import type { DocType } from "@myllama/core";
import { CodeBlock, Markdown } from "@myllama/markdown";
import { useMemo } from "react";

const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; media-src data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:">`;

/**
 * The page with the CSP as the very first thing in it (M28): finding the page's own <head> by pattern
 * could put it after a script (`<script>…</script><header>`). The page's own <html> and <head> tags
 * that follow are folded in by the browser, so its styles and scripts all come after the policy.
 */
export function sandboxedHtml(html: string): string {
  return `<!doctype html><html><head>${CSP}<meta charset="utf-8"></head><body>${html}</body></html>`;
}

/** Minimal CSV parser: quotes, escaped quotes, commas/semicolons/tabs. */
export function parseCsv(text: string): string[][] {
  const first = text.split("\n", 1)[0] ?? "";
  const sep =
    (first.match(/\t/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0)
      ? "\t"
      : (first.match(/;/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0)
        ? ";"
        : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (q) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"' && !cell) q = true;
    else if (ch === sep) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim()));
}

export function DocPreview({ type, language, content, streaming }: { type: DocType; language?: string; content: string; streaming?: boolean }) {
  const csv = useMemo(() => (type === "csv" ? parseCsv(content) : null), [type, content]);
  if (!content.trim()) return <div className="p-6 text-sm text-neutral-500">{streaming ? "Writing…" : "Empty document"}</div>;
  switch (type) {
    case "markdown":
    // a notebook without its extension: its Markdown, with the cells as code blocks
    case "notebook":
      return <Markdown text={content} streaming={streaming} className="answer" />;
    // a graph without its extension: the JSON it holds
    case "graph":
      return <CodeBlock code={content} lang="json" complete={!streaming} />;
    case "mermaid":
      return <Markdown text={`\`\`\`mermaid\n${content}\n\`\`\``} streaming={streaming} className="answer" />;
    case "code":
      return <CodeBlock code={content} lang={language ?? ""} complete={!streaming} />;
    case "svg":
      return streaming ? (
        <CodeBlock code={content} lang="svg" complete={false} />
      ) : (
        <img alt="SVG document" className="mx-auto max-w-full bg-white" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(content)}`} />
      );
    case "html":
      return streaming ? (
        <CodeBlock code={content} lang="html" complete={false} />
      ) : (
        <iframe
          title="HTML preview"
          sandbox="allow-scripts"
          srcDoc={sandboxedHtml(content)}
          className="h-full min-h-[24rem] w-full rounded-lg border border-neutral-200 bg-white dark:border-neutral-700"
        />
      );
    case "csv":
      return (
        <div className="overflow-auto">
          <table className="min-w-full border-collapse text-sm">
            <tbody>
              {csv!.map((r, i) => (
                <tr key={i} className={i === 0 ? "bg-neutral-100 font-medium dark:bg-neutral-800" : "border-t border-neutral-200 dark:border-neutral-800"}>
                  {r.map((c, j) => (
                    <td key={j} className="whitespace-nowrap px-3 py-1">
                      {c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

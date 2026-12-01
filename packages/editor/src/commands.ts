// Markdown editing commands for the toolbar and shortcuts (DESIGN.md §12.1).
import { EditorSelection, type ChangeSpec, type EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

/** Wrap each selection in `mark` (or unwrap when already wrapped); an empty selection inserts the pair. */
export function toggleWrap(view: EditorView, mark: string, placeholder = "text"): boolean {
  const { state } = view;
  const tr = state.changeByRange((range) => {
    const text = state.sliceDoc(range.from, range.to);
    const before = state.sliceDoc(range.from - mark.length, range.from);
    const after = state.sliceDoc(range.to, range.to + mark.length);
    if (before === mark && after === mark) {
      return {
        changes: [
          { from: range.from - mark.length, to: range.from },
          { from: range.to, to: range.to + mark.length },
        ],
        range: EditorSelection.range(range.from - mark.length, range.to - mark.length),
      };
    }
    if (text.length > 2 * mark.length && text.startsWith(mark) && text.endsWith(mark)) {
      return {
        changes: { from: range.from, to: range.to, insert: text.slice(mark.length, -mark.length) },
        range: EditorSelection.range(range.from, range.to - 2 * mark.length),
      };
    }
    const inner = text || placeholder;
    return {
      changes: { from: range.from, to: range.to, insert: `${mark}${inner}${mark}` },
      range: EditorSelection.range(range.from + mark.length, range.from + mark.length + inner.length),
    };
  });
  view.dispatch(state.update(tr, { scrollIntoView: true, userEvent: "input" }));
  view.focus();
  return true;
}

function selectedLines(state: EditorState): number[] {
  const lines = new Set<number>();
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number;
    const b = state.doc.lineAt(r.to).number;
    for (let n = a; n <= b; n++) lines.add(n);
  }
  return [...lines].sort((x, y) => x - y);
}

const PREFIX = /^(\s*)(#{1,6} |> |[-*+] \[[ xX]\] |[-*+] |\d+[.)] )?/;

/**
 * Set (or toggle off) a line prefix on every selected line: "# ", "> ", "- ", "1. ". Numbered lists are
 * renumbered from 1.
 */
export function toggleLinePrefix(view: EditorView, prefix: string): boolean {
  const { state } = view;
  const lines = selectedLines(state);
  const numbered = prefix === "1. ";
  const allHave = lines.every((n) => {
    const m = PREFIX.exec(state.doc.line(n).text)!;
    const cur = m[2] ?? "";
    return numbered ? /^\d+[.)] $/.test(cur) : cur === prefix;
  });
  const changes: ChangeSpec[] = [];
  lines.forEach((n, i) => {
    const line = state.doc.line(n);
    const m = PREFIX.exec(line.text)!;
    const from = line.from + m[1]!.length;
    const to = from + (m[2]?.length ?? 0);
    const insert = allHave ? "" : numbered ? `${i + 1}. ` : prefix;
    changes.push({ from, to, insert });
  });
  view.dispatch({ changes, scrollIntoView: true, userEvent: "input" });
  view.focus();
  return true;
}

export function insertLink(view: EditorView): boolean {
  const { state } = view;
  const tr = state.changeByRange((range) => {
    const text = state.sliceDoc(range.from, range.to) || "link text";
    const insert = `[${text}](https://)`;
    const urlStart = range.from + text.length + 3;
    return { changes: { from: range.from, to: range.to, insert }, range: EditorSelection.range(urlStart, urlStart + 8) };
  });
  view.dispatch(state.update(tr, { scrollIntoView: true, userEvent: "input" }));
  view.focus();
  return true;
}

export function insertCodeBlock(view: EditorView): boolean {
  const { state } = view;
  const r = state.selection.main;
  const text = state.sliceDoc(r.from, r.to);
  const line = state.doc.lineAt(r.from);
  const lead = r.from === line.from ? "" : "\n";
  const insert = `${lead}\`\`\`\n${text}\n\`\`\`\n`;
  const cursor = r.from + lead.length + 4 + text.length;
  view.dispatch({ changes: { from: r.from, to: r.to, insert }, selection: { anchor: cursor }, scrollIntoView: true, userEvent: "input" });
  view.focus();
  return true;
}

export function insertTable(view: EditorView, cols = 3, rows = 2): boolean {
  const { state } = view;
  const r = state.selection.main;
  const line = state.doc.lineAt(r.from);
  const lead = line.text.trim() ? "\n\n" : "";
  const head = `| ${Array.from({ length: cols }, (_, i) => `Column ${i + 1}`).join(" | ")} |`;
  const sep = `| ${Array.from({ length: cols }, () => "---").join(" | ")} |`;
  const body = Array.from({ length: rows }, () => `| ${Array.from({ length: cols }, () => "   ").join(" | ")} |`).join("\n");
  const insert = `${lead}${head}\n${sep}\n${body}\n`;
  const at = line.text.trim() ? line.to : line.from;
  // select the first header cell so typing replaces it
  const first = at + lead.length + 2;
  view.dispatch({ changes: { from: at, insert }, selection: EditorSelection.range(first, first + 8), scrollIntoView: true, userEvent: "input" });
  view.focus();
  return true;
}

/** Tab / Shift-Tab between table cells; false (fall through) outside tables. */
export function tableCell(dir: 1 | -1) {
  return (view: EditorView): boolean => {
    const { state } = view;
    const r = state.selection.main;
    const line = state.doc.lineAt(r.head);
    if (!/^\s*\|.*\|\s*$/.test(line.text)) return false;
    const pipes: number[] = [];
    for (let i = 0; i < line.text.length; i++) if (line.text[i] === "|") pipes.push(line.from + i);
    const col = r.head;
    let target: number | undefined;
    if (dir === 1) {
      const next = pipes.find((p) => p >= col);
      const after = next !== undefined ? pipes.find((p) => p > next) : undefined;
      if (next !== undefined && after !== undefined) target = next;
      else {
        // last cell: go to the first cell of the next table row, if any
        const nl = line.number < state.doc.lines ? state.doc.line(line.number + 1) : null;
        if (nl && /^\s*\|/.test(nl.text)) {
          const p = nl.text.indexOf("|");
          target = nl.from + p;
          const end = nl.text.indexOf("|", p + 1);
          if (end > p) {
            const cellText = nl.text.slice(p + 1, end);
            const lead = cellText.length - cellText.trimStart().length;
            view.dispatch({ selection: EditorSelection.range(nl.from + p + 1 + lead, nl.from + p + 1 + cellText.trimEnd().length), scrollIntoView: true });
            return true;
          }
        }
        return true;
      }
    } else {
      const prevPipes = pipes.filter((p) => p < col);
      target = prevPipes.length >= 2 ? prevPipes[prevPipes.length - 2] : undefined;
      if (target === undefined) return true;
    }
    const start = target! - line.from;
    const end = line.text.indexOf("|", start + 1);
    if (end < 0) return true;
    const cellText = line.text.slice(start + 1, end);
    const lead = cellText.length - cellText.trimStart().length;
    const from = line.from + start + 1 + lead;
    const to = line.from + start + 1 + cellText.trimEnd().length;
    view.dispatch({ selection: EditorSelection.range(from, Math.max(from, to)), scrollIntoView: true });
    return true;
  };
}

export interface Heading {
  level: number;
  text: string;
  line: number;
}

/** ATX headings outside fenced code (for the outline panel). */
export function headings(text: string): Heading[] {
  const out: Heading[] = [];
  let fence: string | null = null;
  text.split("\n").forEach((l, i) => {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(l);
    if (f) {
      if (!fence) fence = f[1]![0]!;
      else if (f[1]![0] === fence) fence = null;
      return;
    }
    if (fence) return;
    const m = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(l);
    if (m) out.push({ level: m[1]!.length, text: m[2]!, line: i + 1 });
  });
  return out;
}

export function countWords(text: string): number {
  return (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu) ?? []).length;
}

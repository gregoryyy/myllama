// The one markdown editor (DESIGN.md §12.1): CodeMirror 6 source with Source · Split · Preview modes; the
// preview uses the chat's renderer. Editing aids: toolbar + shortcuts, table Tab navigation, URL paste
// over a selection makes a link, find/replace (⌘F), outline, folded frontmatter, live word/line/token counts.
// M33: ⌘K rewrites the selection with an instruction (when the caller gives a model), and YAML files
// get YAML highlighting (`language: "yaml"`; no preview, no Markdown tools).
// Saving is the caller's job (see the web app's FileEditor): this component is controlled by `value`.
import { closeBrackets } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentLess, indentMore } from "@codemirror/commands";
import { markdown, markdownKeymap } from "@codemirror/lang-markdown";
import { codeFolding, foldable, foldEffect, foldService, HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView, keymap, placeholder as placeholderExt } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { estimateTokens, formatTokens } from "@myllama/core";
import { Markdown } from "@myllama/markdown";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { countWords, headings, insertCodeBlock, insertLink, insertTable, tableCell, toggleLinePrefix, toggleWrap } from "./commands.ts";
import { RewritePanel, type RewriteAsk } from "./RewritePanel.tsx";
import { yamlLanguage } from "./yaml.ts";

export type EditorMode = "source" | "split" | "preview";

export interface MarkdownEditorProps {
  value: string;
  onChange: (text: string) => void;
  mode?: EditorMode;
  onModeChange?: (m: EditorMode) => void;
  placeholder?: string;
  /** token count for the model that will read this text; defaults to the heuristic */
  countTokens?: (text: string) => number;
  /** e.g. "for llama3.2:3b" */
  tokenNote?: string;
  readOnly?: boolean;
  autoFocus?: boolean;
  /** extra content on the right of the toolbar (save state…) */
  toolbarRight?: ReactNode;
  /** extra content in the status bar */
  status?: ReactNode;
  className?: string;
  /** fold YAML frontmatter on load (prompt modules, skills) */
  foldFrontmatter?: boolean;
  /** show the outline toggle */
  outline?: boolean;
  /** what the text is: Markdown (default) or YAML (config files, M33) */
  language?: "markdown" | "yaml";
  /** ⌘K on a selection: the model's version of it, for an instruction (M33); without it ⌘K does nothing here */
  rewrite?: (text: string, instruction: string) => Promise<string>;
}

const highlight = HighlightStyle.define([
  { tag: tags.heading1, fontWeight: "700", fontSize: "1.25em" },
  { tag: tags.heading2, fontWeight: "700", fontSize: "1.12em" },
  { tag: [tags.heading3, tags.heading4, tags.heading5, tags.heading6], fontWeight: "700" },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: [tags.link, tags.url], color: "var(--mle-link)" },
  { tag: tags.monospace, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", color: "var(--mle-code)" },
  { tag: [tags.processingInstruction, tags.meta, tags.contentSeparator], color: "var(--mle-muted)" },
  { tag: tags.quote, color: "var(--mle-muted)", fontStyle: "italic" },
  { tag: tags.comment, color: "var(--mle-muted)" },
  // YAML (the config files)
  { tag: tags.propertyName, color: "var(--mle-link)" },
  { tag: [tags.string, tags.labelName, tags.typeName], color: "var(--mle-code)" },
  { tag: [tags.number, tags.bool], color: "var(--mle-code)", fontWeight: "600" },
]);

const theme = EditorView.theme({
  "&": { height: "100%", fontSize: "14px", backgroundColor: "transparent", color: "inherit" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", lineHeight: "1.6", overflow: "auto" },
  ".cm-content": { padding: "12px 16px", caretColor: "currentColor" },
  ".cm-line": { padding: "0" },
  ".cm-placeholder": { color: "var(--mle-muted)" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection": { backgroundColor: "var(--mle-selection) !important" },
  ".cm-cursor": { borderLeftColor: "currentColor" },
  ".cm-panels": { backgroundColor: "var(--mle-panel)", color: "inherit", borderColor: "var(--mle-border)" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--mle-border)" },
  ".cm-searchMatch": { backgroundColor: "var(--mle-match)" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "var(--mle-match-sel)" },
  ".cm-foldPlaceholder": { backgroundColor: "var(--mle-panel)", border: "1px solid var(--mle-border)", color: "var(--mle-muted)", padding: "0 6px" },
  ".cm-textfield": { backgroundColor: "transparent", border: "1px solid var(--mle-border)", borderRadius: "4px", color: "inherit" },
  ".cm-button": { backgroundImage: "none", backgroundColor: "var(--mle-panel)", border: "1px solid var(--mle-border)", borderRadius: "4px", color: "inherit" },
});

/** frontmatter (--- … ---) at the top is foldable */
const frontmatterFold = foldService.of((state, from) => {
  if (from !== 0) return null;
  const first = state.doc.line(1);
  if (first.text.trim() !== "---") return null;
  for (let n = 2; n <= Math.min(state.doc.lines, 200); n++) {
    if (state.doc.line(n).text.trim() === "---") return { from: first.to, to: state.doc.line(n).to };
  }
  return null;
});

const URL_RE = /^https?:\/\/\S+$/;

/** Pasting a URL over selected text makes a link. */
const pasteLink = EditorView.domEventHandlers({
  paste(event, view) {
    const text = event.clipboardData?.getData("text/plain")?.trim();
    const r = view.state.selection.main;
    if (!text || r.empty || !URL_RE.test(text)) return false;
    const sel = view.state.sliceDoc(r.from, r.to);
    if (sel.includes("\n")) return false;
    event.preventDefault();
    view.dispatch({ changes: { from: r.from, to: r.to, insert: `[${sel}](${text})` }, userEvent: "input.paste" });
    return true;
  },
});

const editingKeys = keymap.of([
  { key: "Mod-b", run: (v) => toggleWrap(v, "**") },
  { key: "Mod-i", run: (v) => toggleWrap(v, "*") },
  { key: "Mod-e", run: (v) => toggleWrap(v, "`", "code") },
  { key: "Mod-Shift-x", run: (v) => toggleWrap(v, "~~") },
  { key: "Mod-Shift-l", run: insertLink },
  { key: "Mod-Alt-1", run: (v) => toggleLinePrefix(v, "# ") },
  { key: "Mod-Alt-2", run: (v) => toggleLinePrefix(v, "## ") },
  { key: "Mod-Alt-3", run: (v) => toggleLinePrefix(v, "### ") },
  { key: "Mod-Shift-8", run: (v) => toggleLinePrefix(v, "- ") },
  { key: "Mod-Shift-7", run: (v) => toggleLinePrefix(v, "1. ") },
  { key: "Tab", run: (v) => tableCell(1)(v) || indentMore(v) },
  { key: "Shift-Tab", run: (v) => tableCell(-1)(v) || indentLess(v) },
]);

function ToolButton({ title, onClick, children }: { title: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="mle-tool" title={title} aria-label={title} onMouseDown={(e) => e.preventDefault()} onClick={onClick}>
      {children}
    </button>
  );
}

export function MarkdownEditor(p: MarkdownEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const onChange = useRef(p.onChange);
  onChange.current = p.onChange;
  const [selection, setSelection] = useState("");
  const [ask, setAsk] = useState<RewriteAsk | null>(null);
  const rewriteRef = useRef(p.rewrite);
  rewriteRef.current = p.rewrite;
  const yaml = p.language === "yaml";
  const [showOutline, setShowOutline] = useState(false);
  const mode = p.mode ?? "source";
  const count = p.countTokens ?? estimateTokens;

  // create once; the doc follows `value` below
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs only when the listed values change, on purpose
  useEffect(() => {
    if (!host.current) return;
    const extensions: Extension[] = [
      history(),
      yaml ? yamlLanguage : markdown({ addKeymap: true }),
      // ⌘K: rewrite the selection (M33); handled here, so the app's own ⌘K (the model picker) stays out
      keymap.of([
        {
          key: "Mod-k",
          run: (v) => {
            const r = v.state.selection.main;
            if (!rewriteRef.current || r.empty || v.state.readOnly) return false;
            setAsk({ from: r.from, to: r.to, text: v.state.sliceDoc(r.from, r.to) });
            return true;
          },
        },
      ]),
      syntaxHighlighting(highlight),
      EditorView.lineWrapping,
      search({ top: true }),
      highlightSelectionMatches(),
      closeBrackets(),
      codeFolding(),
      frontmatterFold,
      pasteLink,
      ...(yaml ? [] : [editingKeys]),
      keymap.of([...(yaml ? [] : markdownKeymap), ...searchKeymap, ...historyKeymap, ...defaultKeymap]),
      theme,
      EditorState.readOnly.of(!!p.readOnly),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) onChange.current(u.state.doc.toString());
        if (u.selectionSet || u.docChanged) {
          const r = u.state.selection.main;
          setSelection(r.empty ? "" : u.state.sliceDoc(r.from, r.to));
        }
      }),
      EditorView.domEventHandlers({
        scroll(_e, v) {
          // split mode: keep the preview at the same relative position
          const pre = previewRef.current;
          if (!pre) return false;
          const s = v.scrollDOM;
          const ratio = s.scrollTop / Math.max(1, s.scrollHeight - s.clientHeight);
          pre.scrollTop = ratio * (pre.scrollHeight - pre.clientHeight);
          return false;
        },
      }),
    ];
    if (p.placeholder) extensions.push(placeholderExt(p.placeholder));
    const v = new EditorView({ parent: host.current, state: EditorState.create({ doc: p.value, extensions }) });
    view.current = v;
    if (p.foldFrontmatter !== false && v.state.doc.line(1).text.trim() === "---") {
      // only the frontmatter block (heading sections are foldable too, but stay open)
      const range = foldable(v.state, 0, v.state.doc.line(1).to);
      if (range && v.state.doc.lineAt(range.to).text.trim() === "---") v.dispatch({ effects: foldEffect.of(range) });
    }
    if (p.autoFocus) v.focus();
    return () => {
      v.destroy();
      view.current = null;
    };
  }, [p.readOnly]);

  // external value changes (file reloaded, conflict resolved, version restored)
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const cur = v.state.doc.toString();
    if (cur === p.value) return;
    const head = Math.min(v.state.selection.main.head, p.value.length);
    v.dispatch({ changes: { from: 0, to: cur.length, insert: p.value }, selection: { anchor: head }, userEvent: "external" });
  }, [p.value]);

  const stats = useMemo(() => {
    const lines = p.value ? p.value.split("\n").length : 0;
    return { words: countWords(p.value), lines, tokens: count(p.value) };
  }, [p.value, count]);
  const outline = useMemo(() => (showOutline ? headings(p.value) : []), [showOutline, p.value]);

  const run = (fn: (v: EditorView) => boolean) => () => {
    if (view.current) fn(view.current);
  };
  const jumpTo = (line: number) => {
    const v = view.current;
    if (!v) return;
    const pos = v.state.doc.line(Math.min(line, v.state.doc.lines)).from;
    v.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "start", yMargin: 24 }) });
    v.focus();
  };

  return (
    <div className={`mle ${p.className ?? ""}`}>
      <div className="mle-toolbar">
        {mode !== "preview" && !p.readOnly && !yaml && (
          <div className="mle-tools">
            <ToolButton title="Heading (⌘⌥1–3)" onClick={run((v) => toggleLinePrefix(v, "## "))}>
              H
            </ToolButton>
            <ToolButton title="Bold (⌘B)" onClick={run((v) => toggleWrap(v, "**"))}>
              <b>B</b>
            </ToolButton>
            <ToolButton title="Italic (⌘I)" onClick={run((v) => toggleWrap(v, "*"))}>
              <i>I</i>
            </ToolButton>
            <ToolButton title="Strikethrough (⌘⇧X)" onClick={run((v) => toggleWrap(v, "~~"))}>
              <s>S</s>
            </ToolButton>
            <span className="mle-sep" />
            <ToolButton title="Bulleted list (⌘⇧8)" onClick={run((v) => toggleLinePrefix(v, "- "))}>
              •
            </ToolButton>
            <ToolButton title="Numbered list (⌘⇧7)" onClick={run((v) => toggleLinePrefix(v, "1. "))}>
              1.
            </ToolButton>
            <ToolButton title="Quote" onClick={run((v) => toggleLinePrefix(v, "> "))}>
              ❝
            </ToolButton>
            <span className="mle-sep" />
            <ToolButton title="Link (⌘⇧L, or paste a URL over selected text)" onClick={run(insertLink)}>
              🔗
            </ToolButton>
            <ToolButton title="Inline code (⌘E)" onClick={run((v) => toggleWrap(v, "`", "code"))}>
              <code>`</code>
            </ToolButton>
            <ToolButton title="Code block" onClick={run(insertCodeBlock)}>
              <code>{"{}"}</code>
            </ToolButton>
            <ToolButton title="Table (Tab moves between cells)" onClick={run((v) => insertTable(v))}>
              ▦
            </ToolButton>
          </div>
        )}
        <div className="mle-spacer" />
        {p.toolbarRight}
        {p.outline !== false && mode !== "preview" && !yaml && (
          <button type="button" className={`mle-tool ${showOutline ? "mle-on" : ""}`} onClick={() => setShowOutline((s) => !s)} title="Outline">
            ☰
          </button>
        )}
        {p.onModeChange && !yaml && (
          <div className="mle-modes" role="group" aria-label="Editor mode">
            {(["source", "split", "preview"] as const).map((m) => (
              <button key={m} type="button" className={mode === m ? "mle-on" : ""} aria-pressed={mode === m} onClick={() => p.onModeChange!(m)}>
                {m === "source" ? "Source" : m === "split" ? "Split" : "Preview"}
              </button>
            ))}
          </div>
        )}
      </div>
      {ask && p.rewrite && (
        <RewritePanel
          ask={ask}
          rewrite={p.rewrite}
          onClose={() => {
            setAsk(null);
            view.current?.focus();
          }}
          onReplace={(text) => {
            const v = view.current;
            // only where the selection still is as it was
            if (v && v.state.sliceDoc(ask.from, ask.to) === ask.text)
              v.dispatch({
                changes: { from: ask.from, to: ask.to, insert: text },
                selection: { anchor: ask.from, head: ask.from + text.length },
                userEvent: "input.rewrite",
              });
            setAsk(null);
            v?.focus();
          }}
        />
      )}
      <div className="mle-body">
        {showOutline && mode !== "preview" && (
          <nav className="mle-outline" aria-label="Outline">
            {outline.length ? (
              outline.map((h, i) => (
                <button key={i} type="button" style={{ paddingLeft: `${(h.level - 1) * 10 + 8}px` }} onClick={() => jumpTo(h.line)}>
                  {h.text}
                </button>
              ))
            ) : (
              <span className="mle-muted">No headings</span>
            )}
          </nav>
        )}
        <div ref={host} className="mle-source" hidden={mode === "preview" && !yaml} />
        {mode !== "source" && !yaml && (
          <div ref={previewRef} className="mle-preview">
            {p.value.trim() ? (
              <Markdown text={p.value.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "")} className="answer" />
            ) : (
              <span className="mle-muted">Nothing to preview</span>
            )}
          </div>
        )}
      </div>
      <div className="mle-status">
        <span>
          {stats.words.toLocaleString()} words · {stats.lines.toLocaleString()} lines · ≈{formatTokens(stats.tokens)} tokens
          {p.tokenNote ? ` ${p.tokenNote}` : ""}
        </span>
        {selection && <span>selection ≈{formatTokens(count(selection))} tokens</span>}
        <span className="mle-spacer" />
        {p.status}
      </div>
    </div>
  );
}

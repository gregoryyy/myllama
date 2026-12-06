// Splits a streaming answer into chat text and canvas documents (DESIGN.md §12.2, models without tools):
//   <document title="…" type="markdown">…</document>            new document
//   <document id="…" base="3">…</document>                       full rewrite of an open document
//   <edit document="…" base="3"><find>…</find><replace>…</replace>…</edit>   targeted edits
// Document bodies stream out as they arrive; edits are applied once complete. Text that only looks
// like a tag (no matching close before the answer ends) falls back to plain text.

export type DocStreamEvent =
  | { type: "text"; text: string }
  | { type: "doc_open"; attrs: Record<string, string> }
  | { type: "doc_delta"; text: string }
  | { type: "doc_close" }
  | { type: "edit"; attrs: Record<string, string>; edits: Array<{ find: string; replace: string }> };

const OPENERS = ["<document", "<edit"] as const;

export function parseAttrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) out[m[1]!.toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? "";
  return out;
}

export function parseEditBody(body: string): Array<{ find: string; replace: string }> {
  const edits: Array<{ find: string; replace: string }> = [];
  for (const m of body.matchAll(/<find>([\s\S]*?)<\/find>\s*<replace>([\s\S]*?)<\/replace>/g)) {
    edits.push({ find: trimOneNewline(m[1]!), replace: trimOneNewline(m[2]!) });
  }
  return edits;
}

/** Drop one leading and one trailing newline (the model's own line breaks around a tag). */
function trimOneNewline(s: string): string {
  return s.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
}

/** Longest suffix of `s` that is a prefix of `tag` (a tag split across chunks). */
function partialSuffix(s: string, tags: readonly string[]): number {
  let best = 0;
  for (const tag of tags) {
    for (let k = Math.min(tag.length - 1, s.length); k > best; k--) {
      if (tag.startsWith(s.slice(-k))) {
        best = k;
        break;
      }
    }
  }
  return best;
}

type State =
  | { mode: "text" }
  | { mode: "header"; kind: "document" | "edit" }
  | { mode: "doc"; started: boolean }
  | { mode: "edit"; attrs: Record<string, string> };

export class DocStreamParser {
  private buf = "";
  private state: State = { mode: "text" };
  /** raw text of the current tag, for the fallback when it never closes */
  private raw = "";
  private headerAttrs: Record<string, string> = {};
  /** drop the newline right after a closing tag, even when it arrives in the next chunk */
  private skipNl = false;

  feed(chunk: string): DocStreamEvent[] {
    this.buf += chunk;
    const out: DocStreamEvent[] = [];
    for (;;) {
      const before = `${this.buf.length}:${this.state.mode}`;
      this.step(out);
      if (`${this.buf.length}:${this.state.mode}` === before) break;
    }
    return merge(out);
  }

  /** Flush at the end of the answer. */
  end(): DocStreamEvent[] {
    const out: DocStreamEvent[] = [];
    if (this.state.mode === "text") {
      if (this.buf) out.push({ type: "text", text: this.buf });
    } else if (this.state.mode === "header") {
      out.push({ type: "text", text: this.raw + this.buf }); // never became a tag
    } else if (this.state.mode === "doc") {
      if (this.buf) out.push({ type: "doc_delta", text: this.buf.replace(/\r?\n$/, "") });
      out.push({ type: "doc_close" }); // keep what was written
    } else {
      out.push({ type: "text", text: this.raw + this.buf });
    }
    this.buf = "";
    this.state = { mode: "text" };
    return merge(out);
  }

  private step(out: DocStreamEvent[]): void {
    const s = this.state;
    if (s.mode === "text") {
      if (this.skipNl) {
        if (!this.buf) return;
        if (this.buf === "\r") return;
        this.buf = this.buf.replace(/^\r?\n/, "");
        this.skipNl = false;
      }
      let at = -1;
      let kind: "document" | "edit" = "document";
      for (const o of OPENERS) {
        // a real opener is followed by whitespace or ">"
        const re = new RegExp(`${o}(?=[\\s>])`);
        const m = re.exec(this.buf);
        if (m && (at < 0 || m.index < at)) {
          at = m.index;
          kind = o === "<edit" ? "edit" : "document";
        }
      }
      if (at >= 0) {
        if (at > 0) out.push({ type: "text", text: this.buf.slice(0, at) });
        this.raw = "";
        this.buf = this.buf.slice(at);
        this.state = { mode: "header", kind };
        return;
      }
      const keep = partialSuffix(
        this.buf,
        OPENERS.map((o) => `${o} `),
      );
      const emit = this.buf.slice(0, this.buf.length - keep);
      if (emit) out.push({ type: "text", text: emit });
      this.buf = this.buf.slice(emit.length);
      return;
    }
    if (s.mode === "header") {
      const end = this.buf.indexOf(">");
      if (end < 0) {
        if (this.buf.length > 600) {
          // not a tag after all
          out.push({ type: "text", text: this.buf });
          this.buf = "";
          this.state = { mode: "text" };
        }
        return;
      }
      const header = this.buf.slice(0, end + 1);
      this.raw = header;
      this.buf = this.buf.slice(end + 1);
      const attrs = parseAttrs(header.replace(/^<\w+/, "").replace(/\/?>$/, ""));
      if (s.kind === "edit") {
        this.state = { mode: "edit", attrs };
      } else {
        this.headerAttrs = attrs;
        this.state = { mode: "doc", started: false };
        out.push({ type: "doc_open", attrs });
      }
      return;
    }
    if (s.mode === "doc") {
      if (!s.started) {
        // skip the newline right after the opening tag
        if (!this.buf.length) return;
        if (this.buf.startsWith("\r\n")) this.buf = this.buf.slice(2);
        else if (this.buf.startsWith("\n")) this.buf = this.buf.slice(1);
        else if (this.buf === "\r") return;
        s.started = true;
      }
      const close = this.buf.indexOf("</document>");
      if (close >= 0) {
        const body = this.buf.slice(0, close).replace(/\r?\n$/, "");
        if (body) out.push({ type: "doc_delta", text: body });
        out.push({ type: "doc_close" });
        this.buf = this.buf.slice(close + "</document>".length);
        this.skipNl = true;
        this.state = { mode: "text" };
        return;
      }
      // hold back a possible partial close tag and a trailing newline (dropped if the tag follows)
      let keep = partialSuffix(this.buf, ["</document>"]);
      if (keep === 0 && /\r?\n$/.test(this.buf)) keep = this.buf.endsWith("\r\n") ? 2 : 1;
      else if (keep > 0 && /\r?\n$/.test(this.buf.slice(0, this.buf.length - keep))) keep += 1;
      const emit = this.buf.slice(0, this.buf.length - keep);
      if (emit) out.push({ type: "doc_delta", text: emit });
      this.buf = this.buf.slice(emit.length);
      return;
    }
    // edit: buffer the whole block
    const close = this.buf.indexOf("</edit>");
    if (close < 0) return;
    out.push({ type: "edit", attrs: s.attrs, edits: parseEditBody(this.buf.slice(0, close)) });
    this.buf = this.buf.slice(close + "</edit>".length);
    this.skipNl = true;
    this.state = { mode: "text" };
  }

  /** attributes of the document being streamed */
  get currentAttrs(): Record<string, string> {
    return this.headerAttrs;
  }
}

/** Merge adjacent text / doc_delta events. */
function merge(events: DocStreamEvent[]): DocStreamEvent[] {
  const out: DocStreamEvent[] = [];
  for (const e of events) {
    const last = out.at(-1);
    if (last && last.type === e.type && (e.type === "text" || e.type === "doc_delta")) (last as { text: string }).text += (e as { text: string }).text;
    else out.push({ ...e });
  }
  return out;
}

/** Instructions added to the system prompt when the canvas is on (DESIGN.md §12.2). */
export const CANVAS_INSTRUCTIONS = `## Documents (canvas)
When the main output of your answer is a standalone deliverable the user will keep, edit or reuse — a report, article, letter, plan, spec, code file, HTML page, CSV table, SVG image or diagram — and it is longer than about 15 lines, write it as a document instead of in the chat:

<document title="Short title" type="markdown">
…the complete content…
</document>

type is one of: markdown, code, html, csv, svg, mermaid. For code add language="python" (or the language). Say a sentence or two in the chat around it, but never repeat the document's content in the chat. Short answers, explanations and small snippets stay in the chat.

To change an open document (listed under "Open documents" with its id and version), use targeted edits:

<edit document="DOCUMENT_ID" base="VERSION">
<find>exact text that is in the document now</find>
<replace>the new text</replace>
</edit>

Use several find/replace pairs for several changes; each find must match the current text exactly and only once. Only when most of the document changes, rewrite it completely with <document id="DOCUMENT_ID" base="VERSION">…</document>.`;

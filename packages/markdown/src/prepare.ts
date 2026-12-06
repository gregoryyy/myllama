// Text preparation for streaming markdown: math delimiter normalization, partial-markdown repair,
// and splitting into top-level blocks so only the growing block re-renders. DESIGN.md §2.6.
import { Lexer } from "marked";

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** Split text into segments that are inside or outside fenced code blocks. */
function segmentsByFence(text: string): Array<{ code: boolean; text: string }> {
  const lines = text.split("\n");
  const out: Array<{ code: boolean; text: string }> = [];
  let cur: string[] = [];
  let inCode = false;
  let fence = "";
  const flush = (code: boolean) => {
    if (cur.length) out.push({ code, text: cur.join("\n") });
    cur = [];
  };
  for (const line of lines) {
    const m = FENCE.exec(line);
    if (!inCode && m) {
      flush(false);
      inCode = true;
      fence = m[1]!;
      cur.push(line);
    } else if (inCode && m && m[1]![0] === fence[0] && m[1]!.length >= fence.length && line.trim() === m[1]) {
      cur.push(line);
      flush(true);
      inCode = false;
    } else cur.push(line);
  }
  flush(inCode);
  // rejoin with the newlines removed by split
  return out.map((s, i) => ({ ...s, text: i < out.length - 1 ? `${s.text}\n` : s.text }));
}

/** Apply fn to the parts of a non-code segment that are outside inline `code`. */
function outsideInlineCode(text: string, fn: (s: string) => string): string {
  return text
    .split(/(`+[^`]*`+)/g)
    .map((part, i) => (i % 2 === 1 ? part : fn(part)))
    .join("");
}

/**
 * A `$` directly followed by an amount and then a space, unit or punctuation is currency ("$5 per
 * month", "$1,000.", "$5k"), not the start of inline math; escape it so "$5 … $10" isn't typeset.
 */
const CURRENCY = /(^|[\s([{"'“])\$(?=\d[\d,]*(?:\.\d+)?(?:[kKmMbB]n?|\s|[.,;:!?)\]}"'”/%-]|$))/gm;

/**
 * Models emit \( \) and \[ \] as well as $ and $$; remark-math only understands dollars.
 * They also write display math on one line (`$$x$$`), which remark-math reads as inline math,
 * so a line holding only `$$…$$` becomes a display block.
 */
export function normalizeMath(text: string): string {
  if (!text.includes("\\(") && !text.includes("\\[") && !text.includes("$")) return text;
  return segmentsByFence(text)
    .map((seg) =>
      seg.code
        ? seg.text
        : outsideInlineCode(seg.text, (s) =>
            s
              .replace(/\\\[([\s\S]*?)\\\]/g, (_m, body: string) => `$$${body}$$`)
              .replace(/\\\(([\s\S]*?)\\\)/g, (_m, body: string) => `$${body.trim()}$`)
              .replace(/^([ \t]*)\$\$([^\n$]+?)\$\$[ \t]*$/gm, (_m, indent: string, body: string) => `${indent}$$\n${indent}${body.trim()}\n${indent}$$`)
              .replace(CURRENCY, (_m, pre: string) => `${pre}\\$`),
          ),
    )
    .join("");
}

function countDisplayMath(text: string): number {
  let n = 0;
  for (const seg of segmentsByFence(text)) {
    if (seg.code) continue;
    const withoutInlineCode = seg.text
      .split(/(`+[^`]*`+)/g)
      .filter((_p, i) => i % 2 === 0)
      .join(" ");
    n += (withoutInlineCode.match(/\$\$/g) ?? []).length;
  }
  return n;
}

/** Close constructs that are still open mid-stream, so the layout doesn't jump. */
export function repairPartial(text: string): string {
  let out = text;
  const segs = segmentsByFence(out);
  const last = segs.at(-1);
  if (last?.code) {
    const open = FENCE.exec(last.text)?.[1] ?? "```";
    out += `${out.endsWith("\n") ? "" : "\n"}${open[0]!.repeat(open.length)}`;
  } else if (countDisplayMath(out) % 2 === 1) {
    out += "$$";
  }
  return out;
}

/** True when fenced code / display math in this text is balanced. */
function balanced(text: string): boolean {
  return !segmentsByFence(text).at(-1)?.code && countDisplayMath(text) % 2 === 0;
}

/**
 * Split into top-level markdown blocks. Falls back to one block when the document uses
 * reference-style links or footnotes, since those resolve across blocks.
 */
export function splitBlocks(text: string): string[] {
  if (/^\s{0,3}\[[^\]]+\]:\s/m.test(text) || /\[\^[^\]]+\]/.test(text)) return [text];
  let tokens: ReturnType<typeof Lexer.lex>;
  try {
    tokens = Lexer.lex(text, { gfm: true });
  } catch {
    return [text];
  }
  const blocks: string[] = [];
  for (const t of tokens) {
    if (t.type === "space" && blocks.length) {
      blocks[blocks.length - 1] += t.raw;
      continue;
    }
    const prev = blocks.at(-1);
    // keep display math that spans blank lines in one block
    if (prev !== undefined && !balanced(prev)) blocks[blocks.length - 1] = prev + t.raw;
    else blocks.push(t.raw);
  }
  return blocks.length ? blocks : [text];
}

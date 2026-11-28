// Chunking for the library index (DESIGN.md §5.4): markdown with `<!-- page N -->` markers → chunks
// of ~800 tokens with ~15% overlap, split at headings and paragraphs, tables kept whole. Each chunk
// knows its pages and the headings above it, so citations can say "report.pdf, p. 3".
import { estimateTokens } from "@myllama/core";

export interface Chunk {
  text: string;
  pageFrom: number | null;
  pageTo: number | null;
  /** "Report › Revenue by region" */
  heading: string | null;
  tokens: number;
}

interface Block {
  text: string;
  page: number | null;
  headings: string[];
  tokens: number;
  table: boolean;
}

/** Split markdown into blocks (paragraphs, list runs, tables, code), tracking page and headings. */
export function blocks(markdown: string): Block[] {
  const out: Block[] = [];
  let page: number | null = null;
  const heads: string[] = [];
  let buf: string[] = [];
  let table = false;
  let fence = false;
  const flush = () => {
    const text = buf.join("\n").trim();
    if (text) out.push({ text, page, headings: [...heads], tokens: estimateTokens(text), table });
    buf = [];
    table = false;
  };
  for (const line of markdown.split("\n")) {
    const pm = /^<!-- page (\d+) -->\s*$/.exec(line.trim());
    if (pm && !fence) {
      flush();
      page = Number(pm[1]);
      continue;
    }
    if (/^\s{0,3}(```|~~~)/.test(line)) {
      if (!fence) flush();
      fence = !fence;
      buf.push(line);
      if (!fence) flush();
      continue;
    }
    if (fence) {
      buf.push(line);
      continue;
    }
    const hm = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (hm) {
      flush();
      const level = hm[1]!.length;
      heads.splice(level - 1);
      heads[level - 1] = hm[2]!.replace(/\*\*|__/g, "").trim();
      // keep the heading text in the chunk too (it often carries the meaning)
      buf.push(line);
      continue;
    }
    const isRow = /^\s*\|.*\|\s*$/.test(line);
    if (isRow !== table && buf.some((l) => l.trim() && !/^\s{0,3}#{1,6}\s/.test(l))) flush();
    if (isRow) table = true;
    if (!line.trim()) {
      if (!table) flush();
      continue;
    }
    buf.push(line);
  }
  flush();
  // heading-only blocks join the block that follows
  const merged: Block[] = [];
  for (const b of out) {
    const prev = merged.at(-1);
    if (prev && /^(\s{0,3}#{1,6}\s.*\n?)+$/.test(prev.text) && prev.page === b.page) {
      prev.text = `${prev.text}\n\n${b.text}`;
      prev.tokens += b.tokens;
      prev.table = prev.table || b.table;
      prev.headings = b.headings;
    } else merged.push({ ...b });
  }
  return merged.map((b) => ({ ...b, headings: b.headings.filter(Boolean) }));
}

/** Split an oversized paragraph by sentences (tables and code are only split by lines). */
function splitBlock(b: Block, size: number): Block[] {
  const unit = b.table || b.text.startsWith("```") ? b.text.split("\n") : b.text.split(/(?<=[.!?])\s+/);
  const joiner = b.table || b.text.startsWith("```") ? "\n" : " ";
  const header = b.table ? unit.slice(0, 2) : [];
  const out: Block[] = [];
  let cur: string[] = [...header];
  for (const u of unit.slice(header.length)) {
    if (cur.length > header.length && estimateTokens([...cur, u].join(joiner)) > size) {
      const text = cur.join(joiner);
      out.push({ ...b, text, tokens: estimateTokens(text) });
      cur = [...header];
    }
    cur.push(u);
  }
  const text = cur.join(joiner);
  if (cur.length > header.length) out.push({ ...b, text, tokens: estimateTokens(text) });
  return out;
}

export function chunkMarkdown(markdown: string, opts: { size?: number; overlap?: number } = {}): Chunk[] {
  const size = opts.size ?? 800;
  const overlap = opts.overlap ?? Math.round(size * 0.15);
  const all: Block[] = [];
  for (const b of blocks(markdown)) {
    // tables up to twice the size stay whole; anything bigger is split
    if (b.tokens > (b.table ? size * 2 : size)) all.push(...splitBlock(b, size));
    else all.push(b);
  }
  const chunks: Chunk[] = [];
  let cur: Block[] = [];
  const emit = () => {
    if (!cur.length) return;
    const text = cur.map((b) => b.text).join("\n\n");
    const pages = cur.map((b) => b.page).filter((p): p is number => p !== null);
    const heads = cur.find((b) => b.headings.length)?.headings ?? [];
    chunks.push({
      text,
      pageFrom: pages.length ? Math.min(...pages) : null,
      pageTo: pages.length ? Math.max(...pages) : null,
      heading: heads.length ? heads.join(" › ") : null,
      tokens: estimateTokens(text),
    });
  };
  let tokens = 0;
  for (const b of all) {
    // a new top-level section starts a new chunk when the current one is reasonably full
    const newSection = b.headings.length && cur.length && b.headings[0] !== cur.at(-1)!.headings[0] && tokens > size * 0.4;
    // a new page starts a new chunk (citations name the page), unless the current one is nearly empty
    const newPage = cur.length && b.page !== null && cur.at(-1)!.page !== null && b.page !== cur.at(-1)!.page && tokens >= 60;
    if (cur.length && (tokens + b.tokens > size || newSection || newPage)) {
      emit();
      // overlap: carry the last blocks (not tables) up to `overlap` tokens into the next chunk
      const carry: Block[] = [];
      let t = 0;
      for (let i = cur.length - 1; i >= 0 && !newSection && !newPage; i--) {
        const c = cur[i]!;
        if (c.table || t + c.tokens > overlap) break;
        carry.unshift(c);
        t += c.tokens;
      }
      cur = carry;
      tokens = t;
    }
    cur.push(b);
    tokens += b.tokens;
  }
  emit();
  return chunks;
}

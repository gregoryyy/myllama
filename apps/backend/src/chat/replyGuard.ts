// Guards on what a model streams (docs/research/memeval.md, failure 4): a reply that only repeats
// itself, or runs past a length cap, is cut off; a literal <think> or </think> some local models write
// into their answer (qwen3.8 after a tool round, with thinking off) never reaches the visible text.

/** Why a reply was cut off. */
export type CutReason = "repeat" | "length";

/** A tail repeats when the same block follows itself this often in a row… */
const MIN_REPEATS = 4;
/** …covering at least this many characters (so a short line written a few times isn't a loop)… */
const MIN_SPAN = 1000;
/** …within the last this many characters (blocks up to TAIL / MIN_REPEATS long are found). */
const TAIL = 8000;
/** how often (in characters) the tail is checked */
const CHECK_EVERY = 100;
const LETTER = /\p{L}/u;

/**
 * The repeated block at the end of `s`, or null: the shortest period p such that a suffix of at least
 * MIN_SPAN characters, MIN_REPEATS × p long, repeats with period p (and the block has a letter, so
 * runs of rules or spaces don't count). One prefix function over the reversed tail, O(length).
 */
export function repeatingTail(s: string): { block: string; span: number } | null {
  const r = [...s.slice(-TAIL)].reverse().join("");
  const pi = new Array<number>(r.length).fill(0);
  for (let i = 1; i < r.length; i++) {
    let k = pi[i - 1]!;
    while (k > 0 && r[i] !== r[k]) k = pi[k - 1]!;
    if (r[i] === r[k]) k++;
    pi[i] = k;
  }
  // the longest suffix wins: it shows the whole repetition
  for (let n = r.length; n >= MIN_SPAN; n--) {
    const period = n - pi[n - 1]!;
    if (n < MIN_REPEATS * period) continue;
    const block = [...r.slice(0, period)].reverse().join("");
    if (LETTER.test(block)) return { block, span: n };
  }
  return null;
}

/** Counts one reply's streamed text and thinking; says when to cut it off. */
export class ReplyGuard {
  private total = 0;
  private readonly tails = { text: "", thinking: "" };
  private readonly unchecked = { text: 0, thinking: 0 };

  constructor(private readonly maxChars: number) {}

  /** Count a streamed piece; returns why the reply must stop now, or null. */
  add(text: string, kind: "text" | "thinking"): CutReason | null {
    this.total += text.length;
    if (this.total > this.maxChars) return "length";
    this.tails[kind] = (this.tails[kind] + text).slice(-TAIL);
    this.unchecked[kind] += text.length;
    if (this.unchecked[kind] < CHECK_EVERY) return null;
    this.unchecked[kind] = 0;
    return repeatingTail(this.tails[kind]) ? "repeat" : null;
  }
}

/** The note on a cut-off answer. */
export function cutNote(reason: CutReason, maxChars: number): string {
  return reason === "repeat"
    ? "Cut off: the reply kept repeating itself"
    : `Cut off: the reply passed ${maxChars.toLocaleString("en-US")} characters (config.yaml defaults.maxReplyChars)`;
}

const TAGS = ["<think>", "</think>"];
const TAG_RE = /<\/?think>/gi;

/**
 * Removes literal <think> and </think> tags from streamed text. A chunk ending in what may become a
 * tag ("<", "</th"…) is held back until the next chunk shows whether it is one.
 */
export class ThinkTagFilter {
  private pending = "";

  feed(chunk: string): string {
    let s = this.pending + chunk;
    for (let prev = ""; prev !== s; ) [prev, s] = [s, s.replace(TAG_RE, "")];
    const lt = s.lastIndexOf("<");
    const end = lt >= 0 ? s.slice(lt).toLowerCase() : "";
    const partial = end && TAGS.some((t) => t.startsWith(end) && t !== end);
    this.pending = partial ? s.slice(lt) : "";
    return partial ? s.slice(0, lt) : s;
  }

  /** The end of the stream: what was held back (it wasn't a tag). */
  flush(): string {
    const rest = this.pending;
    this.pending = "";
    return rest;
  }
}

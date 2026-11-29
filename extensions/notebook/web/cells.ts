// A notebook is Markdown: the ```python fences are its code cells, the text between them its Markdown
// cells. Outputs are kept per version and found again by cell index and a hash of the cell's code.

export interface Cell {
  kind: "markdown" | "code";
  source: string;
  /** code cells: the position among the code cells (0, 1, …) */
  index: number;
  /** code cells: a hash of the code, so an output still matches after cells around it change */
  hash: string;
}

/** What one run of a code cell gave. */
export interface CellOutput {
  index: number;
  hash: string;
  ranAt: string;
  ms?: number;
  stdout?: string;
  stderr?: string;
  error?: string;
  result?: { text?: string; table?: { columns: string[]; rows: string[][]; total: number } };
  /** PNG charts, base64 */
  images?: string[];
}

const OPEN = /^\s*```\s*(python|py|python3)\s*$/i;
const CLOSE = /^\s*```\s*$/;

/** FNV-1a over the code with trailing spaces removed: enough to tell cells apart. */
export function hashCode(code: string): string {
  const s = code.replace(/[ \t]+$/gm, "").trim();
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** Split a notebook into its cells. An unclosed fence runs to the end (a notebook being written). */
export function cellsOf(md: string): Cell[] {
  const out: Cell[] = [];
  let text: string[] = [];
  let code: string[] | null = null;
  let n = 0;
  const flushText = () => {
    const t = text.join("\n").trim();
    if (t) out.push({ kind: "markdown", source: t, index: -1, hash: "" });
    text = [];
  };
  const flushCode = () => {
    const c = code!.join("\n").replace(/\s+$/, "");
    out.push({ kind: "code", source: c, index: n++, hash: hashCode(c) });
    code = null;
  };
  for (const line of md.split("\n")) {
    if (code) {
      if (CLOSE.test(line)) flushCode();
      else code.push(line);
    } else if (OPEN.test(line)) {
      flushText();
      code = [];
    } else text.push(line);
  }
  if (code) flushCode();
  flushText();
  return out;
}

/**
 * The output to show for a cell: this version's own run of it, else a run of the same code in another
 * version (marked as such). Nothing when the cell hasn't run.
 */
export function outputFor(cell: Cell, mine: CellOutput[] | undefined, others: CellOutput[][]): { output: CellOutput; fromOther: boolean } | null {
  const own = mine?.find((o) => o.index === cell.index && o.hash === cell.hash) ?? mine?.find((o) => o.hash === cell.hash);
  if (own) return { output: own, fromOther: false };
  for (const list of others) {
    const o = list.find((x) => x.hash === cell.hash);
    if (o) return { output: o, fromOther: true };
  }
  return null;
}

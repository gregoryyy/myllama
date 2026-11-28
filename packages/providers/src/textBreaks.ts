// Keeps paragraphs apart when a search or tool call interrupts an answer's text. Providers send the
// text before and after it as separate blocks; joined as they come, "…below." and "## Next" run
// together. Text blocks that follow each other directly (Anthropic splits cited text into many) are
// left alone.
export class TextBreaks {
  private last = "";
  private interrupted = false;

  /** A block that isn't text started (a tool call, a search, its results). */
  interrupt(): void {
    if (this.last) this.interrupted = true;
  }

  /** The text to pass on for this delta: a paragraph break first when something interrupted the text. */
  text(t: string): string {
    if (!t) return t;
    const out = this.interrupted && this.last !== "\n" && !t.startsWith("\n") ? `\n\n${t}` : t;
    this.interrupted = false;
    this.last = t.at(-1)!;
    return out;
  }
}

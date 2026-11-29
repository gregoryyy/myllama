// Tool calls that stream in pieces by index (Chat Completions style: OpenAI-compatible servers, Mistral).

export class ToolCallParts {
  private readonly calls = new Map<number, { id: string; name: string; args: string }>();

  /** Add a piece: the id once, the name and the argument JSON in fragments. */
  add(index: number, piece: { id?: string | null; name?: string | null; args?: string | null }): void {
    const cur = this.calls.get(index) ?? { id: "", name: "", args: "" };
    if (piece.id && piece.id !== "null") cur.id = piece.id;
    if (piece.name) cur.name += piece.name;
    if (piece.args) cur.args += piece.args;
    this.calls.set(index, cur);
  }

  get size(): number {
    return this.calls.size;
  }

  /** The finished calls in order; malformed arguments become {} (the tool reports what's missing). */
  done(): Array<{ id: string; name: string; arguments: Record<string, unknown> }> {
    return [...this.calls.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([i, c]) => ({ id: c.id || `call_${i}`, name: c.name, arguments: parseArgs(c.args) }));
  }
}

function parseArgs(json: string): Record<string, unknown> {
  try {
    return (JSON.parse(json || "{}") as Record<string, unknown>) ?? {};
  } catch {
    return {};
  }
}

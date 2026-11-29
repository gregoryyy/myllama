// JSON in a model's reply: models wrap it in code fences or prose, so try the likely spots in turn.

/** Parsed JSON values found in a reply, most likely first: a fenced block, then an object, then an array. */
export function* jsonInReply(reply: string): Generator<unknown> {
  const candidates = [/```(?:json)?\s*([\s\S]*?)```/.exec(reply)?.[1], /\{[\s\S]*\}/.exec(reply)?.[0], /\[[\s\S]*\]/.exec(reply)?.[0]];
  for (const c of candidates) {
    if (!c) continue;
    try {
      yield JSON.parse(c) as unknown;
    } catch {
      /* try the next spot */
    }
  }
}

/** The first JSON value in a reply that `pick` accepts (returns non-undefined for). */
export function firstJson<T>(reply: string, pick: (value: unknown) => T | undefined): T | undefined {
  for (const v of jsonInReply(reply)) {
    const out = pick(v);
    if (out !== undefined) return out;
  }
  return undefined;
}

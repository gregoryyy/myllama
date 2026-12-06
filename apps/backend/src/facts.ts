// Facts for a turn (ROAD.md M45): the knowledge graph part, then what other features add (an
// integration's events, the graphs of projects this one reads), as one block the model cites by
// number. A part whose privacy rule keeps it on this machine is left out when the model runs online,
// and named, so the answer's report can say what wasn't sent.
import type { ContextContribution, FactsPart } from "@myllama/kernel/hooks";

type Graph = NonNullable<ContextContribution["graph"]>;

/** The instructions, with a note on what an online model doesn't get, so it can say so instead of "there is nothing". */
export function withheldNote(instructions: string | null, withheld: string[]): string | null {
  if (!withheld.length) return instructions;
  const note = `Kept from you because you run online (they stay on the user's Mac): ${withheld.join(", ")}. If the question needs them, say so, and that a local model can answer it; don't say they hold nothing.`;
  return [instructions, note].filter(Boolean).join("\n\n");
}

/** The graph part with the facts parts after it, their [[gN]] marks numbered on; and the parts withheld. */
export function mergeFacts(graph: ContextContribution["graph"], facts: FactsPart[] | undefined, online: boolean): { graph: Graph | null; withheld: string[] } {
  const withheld: string[] = [];
  const parts = (facts ?? []).filter((f) => {
    if (f.local && online) withheld.push(f.title);
    return !(f.local && online) && f.text.trim();
  });
  if (!parts.length) return { graph: graph ?? null, withheld };
  const out: Graph = graph
    ? { text: graph.text, items: [...graph.items], sources: [...(graph.sources ?? [])], entities: [...(graph.entities ?? [])] }
    : {
        text: "# Facts\n\nWhat the user's own sources say about this message. Cite the places with their numbers, like other sources ([1]).",
        items: [],
        sources: [],
        entities: [],
      };
  for (const f of parts) {
    const offset = out.sources!.length;
    const text = f.text.replace(/\[\[g(\d+)\]\]/g, (_m, n: string) => `[[g${offset + Number(n)}]]`);
    out.text += `\n\n## ${f.title}\n\n${text}`;
    out.items.push(...f.items);
    out.sources!.push(...f.sources);
    out.entities!.push(...(f.entities ?? []));
  }
  return { graph: out, withheld };
}

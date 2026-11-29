// Claim check (DESIGN.md §5.3 "Review"): does each cited source actually support the sentence citing it?
//
// 1. Deterministic: find the sentences that cite sources (citedClaims) and fetch each cited page.
// 2. One model call per source with every claim that cites it: supported / partial / unsupported / unclear,
//    plus a short quote from the source as evidence.
// 3. Deterministic guard: a "supported"/"partial" verdict whose quote isn't in the source text is
//    downgraded to "unclear" — the model can't vouch with invented evidence.
import { z } from "zod";
import { firstJson } from "@myllama/common/jsonReply";
import {
  citedClaims,
  quoteInSource,
  type ChatEvent,
  type ChatMessage,
  type CitationCheckResult,
  type ClaimCheck,
  type ClaimVerdict,
  type Effort,
  type Usage,
  type WebSource,
} from "@myllama/core";

export const MAX_CLAIMS = 24;
const MAX_SOURCE_CHARS = 20_000;

export interface CheckDeps {
  /** one model call; non-streaming use is fine */
  llm(req: { messages: ChatMessage[]; effort?: Effort }, signal: AbortSignal): AsyncIterable<ChatEvent>;
  fetchPage(url: string, signal: AbortSignal): Promise<{ text: string }>;
  onUsage?(usage: Usage): void;
}

const Verdicts = z.array(
  z.object({
    claim: z.coerce.number().int(),
    verdict: z.enum(["supported", "partial", "unsupported", "unclear"]),
    quote: z.string().optional().nullable(),
    note: z.string().optional().nullable(),
  }),
);

/** Pull the JSON array out of a reply that may wrap it in prose or a code fence. */
export function parseVerdicts(reply: string): z.infer<typeof Verdicts> | null {
  const valid = (v: unknown) => {
    const parsed = Verdicts.safeParse(v);
    return parsed.success ? parsed.data : undefined;
  };
  // the widest [ … ] first (the usual reply), then the other spots models put JSON in
  const start = reply.indexOf("[");
  const end = reply.lastIndexOf("]");
  if (start >= 0 && end > start) {
    try {
      const v = valid(JSON.parse(reply.slice(start, end + 1)));
      if (v) return v;
    } catch {
      /* not JSON as a whole */
    }
  }
  return firstJson(reply, valid) ?? null;
}

export function checkPrompt(n: number, src: WebSource, text: string, claims: string[]): ChatMessage[] {
  return [
    {
      role: "system",
      content:
        "You check whether a source supports claims made in an answer. Judge only by the source text provided, not by what you know. " +
        "Be strict about numbers, dates, names and scope.",
    },
    {
      role: "user",
      content:
        `Source [${n}]: ${src.title || src.url}\nURL: ${src.url}\n<source>\n${text}\n</source>\n\n` +
        `Claims in the answer that cite this source:\n${claims.map((c, i) => `${i + 1}. ${c}`).join("\n")}\n\n` +
        `For each claim decide:\n` +
        `- "supported": the source states it (paraphrase is fine)\n` +
        `- "partial": the source supports only part of it, or a weaker or different version\n` +
        `- "unsupported": the source doesn't say this, or contradicts it\n` +
        `- "unclear": the source text is too short, cut off or off-topic to tell\n` +
        `For "supported" and "partial", quote the source's exact words as evidence (one short excerpt, at most 40 words, copied verbatim). ` +
        `Add a short note when something is missing or different.\n\n` +
        `Reply with JSON only: [{"claim": 1, "verdict": "supported", "quote": "…", "note": "…"}, …]`,
    },
  ];
}

async function collectText(gen: AsyncIterable<ChatEvent>, onUsage?: (u: Usage) => void): Promise<{ text: string; error?: string }> {
  let text = "";
  let error: string | undefined;
  for await (const e of gen) {
    if (e.type === "text_delta") text += e.text;
    else if (e.type === "usage") onUsage?.(e.usage);
    else if (e.type === "done" && e.error) error = e.error;
  }
  return { text, error };
}

async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]!);
    }),
  );
}

const RANK: Record<ClaimVerdict, number> = { unsupported: 0, partial: 1, unclear: 2, supported: 3 };

export async function checkCitationClaims(
  answer: string,
  sources: WebSource[],
  deps: CheckDeps,
  signal: AbortSignal,
  opts: { modelRef?: string; effort?: Effort; now?: () => Date } = {},
): Promise<CitationCheckResult> {
  const now = opts.now ?? (() => new Date());
  const claims = citedClaims(answer, sources.length).slice(0, MAX_CLAIMS);
  const bySource = new Map<number, string[]>();
  for (const c of claims) for (const n of c.numbers) bySource.set(n, [...(bySource.get(n) ?? []), c.claim]);

  const results: ClaimCheck[] = [];
  const unreadable: number[] = [];
  const failures: string[] = [];

  await pool([...bySource.entries()], 3, async ([n, list]) => {
    const src = sources[n - 1]!;
    let text: string;
    try {
      text = (await deps.fetchPage(src.url, signal)).text.slice(0, MAX_SOURCE_CHARS);
      if (text.trim().length < 200) throw new Error("too little text");
    } catch {
      unreadable.push(n);
      text = `${src.title}\n${src.snippet}`.trim();
    }
    const reply = await collectText(deps.llm({ messages: checkPrompt(n, src, text, list), effort: opts.effort }, signal), deps.onUsage);
    const verdicts = reply.error ? null : parseVerdicts(reply.text);
    if (!verdicts) failures.push(reply.error ?? `no usable verdict for source ${n}`);
    list.forEach((claim, i) => {
      const v = verdicts?.find((x) => x.claim === i + 1);
      if (!v) {
        results.push({ claim, source: n, verdict: "unclear", note: verdicts ? "not answered by the checker" : "the check failed for this source" });
        return;
      }
      let verdict: ClaimVerdict = v.verdict;
      let quote = v.quote?.trim() || undefined;
      let note = v.note?.trim() || undefined;
      if (quote && !quoteInSource(quote, text)) quote = undefined;
      if ((verdict === "supported" || verdict === "partial") && !quote) {
        verdict = "unclear";
        note = `the checker said ${v.verdict === "supported" ? "supported" : "partly supported"}, but its quoted evidence isn't in the source`;
      }
      if (unreadable.includes(n) && verdict === "unsupported") {
        verdict = "unclear";
        note = "the page couldn't be read; only its search snippet was checked";
      }
      results.push({ claim, source: n, verdict, ...(quote ? { quote } : {}), ...(note ? { note } : {}) });
    });
  });

  const order = new Map(claims.map((c, i) => [c.claim, i]));
  results.sort((a, b) => (order.get(a.claim)! - order.get(b.claim)!) || a.source - b.source);
  const allFailed = bySource.size > 0 && failures.length === bySource.size;
  return {
    status: allFailed ? "error" : "done",
    ...(opts.modelRef ? { modelRef: opts.modelRef } : {}),
    checkedAt: now().toISOString(),
    claims: results,
    unreadable: unreadable.sort((a, b) => a - b),
    ...(allFailed ? { error: failures[0] } : {}),
  };
}

/** Worst verdict per source, for coloring its citation chips. */
export function verdictBySource(result: CitationCheckResult): Map<number, ClaimVerdict> {
  const out = new Map<number, ClaimVerdict>();
  for (const c of result.claims) {
    const cur = out.get(c.source);
    if (!cur || RANK[c.verdict] < RANK[cur]) out.set(c.source, c.verdict);
  }
  return out;
}

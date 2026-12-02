// Scoring the retrieval eval (M31): a hit answers a question when it is in a gold file and holds the
// gold quote or sits under the gold heading. Recall@k and MRR over the questions, by condition.
import type { LibraryHit } from "@myllama/core";

export interface Gold {
  file: string;
  heading: string;
  quote: string;
}
export interface Question {
  id: string;
  question: string;
  lang: "en" | "de";
  difficulty: "keyword" | "paraphrase" | "hard";
  gold: Gold[];
  answer: string;
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/** The hit is (part of) a section that answers: the gold file, and its quote or its heading. */
export function answers(hit: Pick<LibraryHit, "rel" | "heading" | "text">, gold: Gold[], root = "docs/"): boolean {
  const rel = hit.rel.replace(/^\/+/, "");
  return gold.some((g) => {
    if (rel !== g.file && rel !== `${root}${g.file}`) return false;
    if (norm(hit.text).includes(norm(g.quote))) return true;
    const h = norm(hit.heading ?? "");
    return !!h && (h === norm(g.heading) || h.endsWith(`› ${norm(g.heading)}`));
  });
}

/** 1-based rank of the first hit that answers, or null. */
export function firstRight(hits: Array<Pick<LibraryHit, "rel" | "heading" | "text">>, gold: Gold[]): number | null {
  const i = hits.findIndex((h) => answers(h, gold));
  return i < 0 ? null : i + 1;
}

export interface Result {
  id: string;
  condition: string;
  rank: number | null;
  ms: number;
}

export interface Summary {
  n: number;
  /** share of questions with a right section at rank 1, in the top 5 */
  r1: number;
  r5: number;
  /** mean reciprocal rank (0 when none in the hits) */
  mrr: number;
  ms: number;
}

export function summarize(rs: Result[]): Summary {
  const n = rs.length || 1;
  return {
    n: rs.length,
    r1: rs.filter((r) => r.rank === 1).length / n,
    r5: rs.filter((r) => r.rank !== null && r.rank <= 5).length / n,
    mrr: rs.reduce((s, r) => s + (r.rank ? 1 / r.rank : 0), 0) / n,
    ms: Math.round(rs.reduce((s, r) => s + r.ms, 0) / n),
  };
}

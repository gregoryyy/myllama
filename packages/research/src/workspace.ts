// The research workspace (ROAD.md M17): a project's tree of questions. Each question runs as its own
// deep research run; the model suggests sub-questions and follow-ups; one report is written from the
// answered tree. This file holds what doesn't need the server: the prompts, reading the model's
// suggestions, and merging the answered questions' reports into one set of numbered sources.
import type { ChatMessage, WebSource } from "@myllama/core";
import { firstJson } from "@myllama/common/jsonReply";
import { renumber } from "./research.ts";

/** A question as the prompts see it. */
export interface TreeQuestion {
  question: string;
  notes?: string | null;
  /** the run's short answer, once it has one */
  answer?: string | null;
}

/**
 * Asking for sub-questions (a question not yet answered: what to split it into) or follow-ups (an
 * answered one: what its findings leave open).
 */
export function suggestPrompt(q: TreeQuestion, o: { path: string[]; existing: string[]; max: number; graph?: string[] }): string {
  const answered = !!q.answer?.trim();
  return [
    `You help plan a research project as a tree of questions. Each question is researched on its own (library and web), then one report is written from the answered tree.`,
    o.path.length ? `\nThe question sits under:\n${o.path.map((p, i) => `${"  ".repeat(i)}- ${p}`).join("\n")}` : "",
    `\nThe question: ${q.question}`,
    q.notes?.trim() ? `\nThe user's notes on it: ${q.notes.trim()}` : "",
    answered ? `\nWhat its research found (short answer):\n${q.answer!.trim()}` : "",
    o.graph?.length ? `\nThings the user's knowledge graph knows that it touches: ${o.graph.join(", ")}.` : "",
    o.existing.length ? `\nQuestions already under it (don't repeat them):\n${o.existing.map((e) => `- ${e}`).join("\n")}` : "",
    answered
      ? `\nSuggest up to ${o.max} follow-up questions: what the findings leave open, contradict or only touch on. Each must be researchable on its own.`
      : `\nSuggest up to ${o.max} sub-questions that together answer it, each narrower and researchable on its own.`,
    `\nReply with JSON only, no prose: {"questions":["…","…"]}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** The questions in a model's reply (JSON, or a list as a fallback), without duplicates of `existing`. */
export function parseSuggestions(reply: string, existing: string[], max: number): string[] {
  const got = firstJson(reply, (v) => {
    const list = Array.isArray(v) ? v : v && typeof v === "object" ? (v as Record<string, unknown>).questions : undefined;
    return Array.isArray(list) ? list : undefined;
  });
  const raw = got
    ? got.map((x) => (typeof x === "string" ? x : x && typeof x === "object" ? String((x as Record<string, unknown>).question ?? "") : ""))
    : reply
        .split("\n")
        .map((l) => /^\s*(?:[-*•]|\d+[.)])\s+(.+\?)\s*$/.exec(l)?.[1] ?? "")
        .filter(Boolean);
  const key = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  const seen = new Set(existing.map(key));
  const out: string[] = [];
  for (const r of raw) {
    const q = r.trim().replace(/\s+/g, " ").slice(0, 300);
    if (q.length < 8 || seen.has(key(q))) continue;
    seen.add(key(q));
    out.push(q);
    if (out.length >= max) break;
  }
  return out;
}

/** An answered question's report: its text (citing [n]) and its numbered sources. */
export interface Finding {
  question: string;
  /** how deep in the tree (0: a top question) */
  depth: number;
  text: string;
  sources: WebSource[];
}

/** The report's text without the Sources list the research run appended. */
export function reportBody(markdown: string): string {
  return markdown
    .replace(/\n## Sources\n[\s\S]*$/, "")
    .replace(/^# .*\n+/, "")
    .trim();
}

/**
 * The findings as one set of notes: each question's report under its question, its [n] renumbered to
 * one source list for the whole tree (a page several questions cite gets one number).
 */
export function combineFindings(findings: Finding[]): { notes: string; sources: WebSource[] } {
  const known = new Map(findings.flatMap((f) => f.sources.map((s) => [s.url, s] as const)));
  // only what a report cites gets a number, in the order the reports cite them
  const sources: WebSource[] = [];
  const globalIndex = (url: string) => {
    let i = sources.findIndex((s) => s.url === url);
    if (i < 0) i = sources.push(known.get(url) ?? { title: url, url, snippet: "" }) - 1;
    return i + 1;
  };
  const notes = findings
    .map((f) => {
      const body = renumber(f.text, f.sources, globalIndex).replace(/^(#+) /gm, (_m, h: string) => `${"#".repeat(Math.min(6, h.length + 1 + f.depth))} `);
      return `${"#".repeat(Math.min(6, 2 + f.depth))} ${f.question}\n\n${body}`;
    })
    .join("\n\n");
  return { notes, sources };
}

/** The prompt that writes one report from the answered tree. */
export function synthesisPrompt(o: { title: string; notes: string; sources: WebSource[]; system: string | null; open: string[] }): ChatMessage[] {
  const list = o.sources.map((s, i) => `[${i + 1}] ${s.title} — ${s.url}`).join("\n");
  return [
    { role: "system", content: [o.system, "You write research reports from the findings of a tree of research questions."].filter(Boolean).join("\n\n") },
    {
      role: "user",
      content:
        `Research project: ${o.title}\n\nFindings, one section per question (sub-questions nested under theirs):\n\n${o.notes}\n\nSources:\n${list}\n\n` +
        (o.open.length ? `Questions in the tree that have no findings yet:\n${o.open.map((q) => `- ${q}`).join("\n")}\n\n` : "") +
        `Write one report in Markdown from these findings. Start with a short summary (one paragraph, no heading), then sections with "## " ` +
        `headings that follow the questions, merging what overlaps, then "## Open questions" for what the findings leave open, contradict, ` +
        `or the questions without findings. Use only the findings. Cite with the source numbers from the Sources list in square brackets, like [3] ` +
        `or [1][4]. Don't invent sources or facts, and don't add a sources list (it's added for you). Reply with the report itself, without ` +
        `wrapping it in tags or code fences.`,
    },
  ];
}

/** A finding as one statement: a cited sentence of a report, with the sources it cites. */
export interface Claim {
  text: string;
  sources: WebSource[];
}

/**
 * The claims in a report: each sentence that cites a source, without its citation markers, with the
 * sources it cites (from the report's numbered list). Headings and uncited sentences are left out.
 */
export function claimsOf(text: string, sources: WebSource[]): Claim[] {
  const out: Claim[] = [];
  const seen = new Set<string>();
  for (const line of text.split("\n")) {
    const l = line.trim().replace(/^(?:[-*•]|\d+[.)])\s+/, "");
    if (!l || l.startsWith("#") || l.startsWith("|")) continue;
    // sentences end at . ! ? (and the citations right after), before the next one starts
    for (const sentence of l.split(/(?<=[.!?](?:\s*\[\d+\])*)\s+(?=["“(]?\p{Lu})/u)) {
      const nums = [...sentence.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
      const cited = [...new Set(nums)].map((n) => sources[n - 1]).filter((s): s is WebSource => !!s);
      const plain = sentence
        .replace(/\s*\[\d+\]/g, "")
        .replace(/\*\*/g, "")
        .trim();
      if (!cited.length || plain.length < 20 || seen.has(plain)) continue;
      seen.add(plain);
      out.push({ text: plain, sources: cited });
    }
  }
  return out;
}

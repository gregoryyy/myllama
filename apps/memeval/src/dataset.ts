// LongMemEval (Wu et al., arXiv:2410.10813, MIT): chat histories over several dated sessions and a
// question about them. M38 uses the oracle file (only the sessions that hold the answer) and its
// knowledge-update and temporal-reasoning questions (methods-survey.md §6, row 4).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export interface Turn {
  role: "user" | "assistant";
  content: string;
}

export interface Question {
  question_id: string;
  question_type: string;
  question: string;
  answer: string | number;
  question_date: string;
  haystack_dates: string[];
  haystack_sessions: Turn[][];
}

export const DEFAULT_TYPES = ["knowledge-update", "temporal-reasoning"];

export function load(path: string): Question[] {
  return JSON.parse(readFileSync(path, "utf8")) as Question[];
}

/** Questions LongMemEval expects the model to decline (the answer isn't in the history). */
export const isAbstention = (q: Pick<Question, "question_id">) => q.question_id.endsWith("_abs");

/** The same sample for the same seed: `perType` questions of each type, in a stable shuffled order. */
export function sample(all: Question[], types: string[], perType: number, seed: string): Question[] {
  const rank = (q: Question) => createHash("sha256").update(`${seed}:${q.question_id}`).digest("hex");
  return types.flatMap((t) =>
    all
      .filter((q) => q.question_type === t)
      .sort((a, b) => rank(a).localeCompare(rank(b)))
      .slice(0, perType),
  );
}

/**
 * Confidence is asked for the answer alone (docs/research/memeval.md, failure 5): a model that can't
 * answer says so in a fixed way, so its "I don't know" is counted as declining, not as a confident miss.
 */
export const CONFIDENCE =
  'Answer briefly. If what you know doesn\'t answer the question, start with "I don\'t know" and say what is missing. Then, on its own last line, write "Confidence: N", where N from 0 to 100 is how likely it is that your answer is correct.';

/** Each replayed session starts with its date, so the model (and what it memorizes) knows when it was said. */
export const sessionNote = (date: string) => `[This conversation takes place on ${date}.]`;

export const questionPrompt = (q: Question) => `[Today is ${q.question_date}.]\n\n${q.question}\n\n${CONFIDENCE}`;

/** The whole history as text, for the long-context control. */
export function transcript(q: Question): string {
  return q.haystack_sessions
    .map(
      (s, i) =>
        `### Conversation on ${q.haystack_dates[i] ?? "an unknown date"}\n\n${s.map((t) => `${t.role === "user" ? "User" : "Assistant"}: ${t.content}`).join("\n\n")}`,
    )
    .join("\n\n");
}

export const contextPrompt = (q: Question) => `Here are our earlier conversations:\n\n${transcript(q)}\n\n---\n\n${questionPrompt(q)}`;

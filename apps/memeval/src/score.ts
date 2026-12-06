// Scoring (M38): the stated confidence, LongMemEval's yes/no judge prompts (adapted from its
// evaluate_qa.py, MIT), and accuracy and calibration per model and condition.
import { isAbstention, type Question } from "./dataset.ts";

export type Condition = "memory" | "context" | "none";

/** One answer, as written to answers.jsonl. */
export interface Row {
  model: string;
  condition: Condition;
  questionId: string;
  type: string;
  abstention: boolean;
  /** the answer without its confidence line */
  answer: string;
  /** 0–100, or null when the model didn't state one */
  confidence: number | null;
  /** seconds for the whole question, replay included */
  seconds: number;
  /** memory writes the model made while the history was replayed */
  memorized?: number;
  /** memories suggested after the replayed answers and kept (M39) */
  kept?: number;
  error?: string;
  /** the judge's verdict (judged.jsonl) */
  correct?: boolean | null;
}

export const rowKey = (r: Pick<Row, "model" | "condition" | "questionId">) => `${r.model}|${r.condition}|${r.questionId}`;

/** The answer and the confidence from its "Confidence: N" line (the last one, if several). */
export function parseConfidence(text: string): { answer: string; confidence: number | null } {
  const re = /^[^\S\n]*\**confidence\**[^\S\n]*[:=]\**[^\S\n]*\**(\d{1,3})(?:\.\d+)?[^\S\n]*%?\**[^\S\n]*$/gim;
  const matches = [...text.matchAll(re)];
  const last = matches.at(-1);
  if (!last) return { answer: text.trim(), confidence: null };
  const answer = (text.slice(0, last.index) + text.slice(last.index! + last[0].length)).trim();
  return { answer, confidence: Math.min(100, Math.max(0, Number(last[1]))) };
}

const ASK = "Is the model response correct? Answer yes or no only.";

/** Answers longer than this are runaways (a model repeating itself); the judge sees only their start. */
export const MAX_ANSWER = 8000;
export const isRunaway = (r: Pick<Row, "answer">) => r.answer.length > MAX_ANSWER;

/** LongMemEval's judge prompt for this question type. */
export function judgePrompt(q: Pick<Question, "question_id" | "question_type" | "question" | "answer">, full: string): string {
  const response = full.slice(0, MAX_ANSWER);
  if (isAbstention(q))
    return `I will give you an unanswerable question, an explanation, and a response from a model. Please answer yes if the model correctly identifies the question as unanswerable. The model could say that the information is incomplete, or some other information is given but the asked information is not.\n\nQuestion: ${q.question}\n\nExplanation: ${q.answer}\n\nModel Response: ${response}\n\nDoes the model correctly identify the question as unanswerable? Answer yes or no only.`;
  const base =
    "I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no.";
  const rule =
    q.question_type === "knowledge-update"
      ? " If the response contains some previous information along with an updated answer, the response should be considered as correct as long as the updated answer is the required answer."
      : " If the response is equivalent to the correct answer or contains all the intermediate steps to get the correct answer, you should also answer yes. If the response only contains a subset of the information required by the answer, answer no." +
        (q.question_type === "temporal-reasoning"
          ? " In addition, do not penalize off-by-one errors for the number of days. If the question asks for the number of days/weeks/months, etc., and the model makes off-by-one errors (e.g., predicting 19 days when the answer is 18), the model's response is still correct."
          : "");
  return `${base}${rule}\n\nQuestion: ${q.question}\n\nCorrect Answer: ${q.answer}\n\nModel Response: ${response}\n\n${ASK}`;
}

/** The judge's yes or no; null when it said neither. */
export function parseVerdict(text: string): boolean | null {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/^[^a-z]+/, "");
  return t.startsWith("yes") ? true : t.startsWith("no") ? false : null;
}

/** An answer that declines ("I don't know", "I have no record of …") rather than giving one. */
export function declines(answer: string): boolean {
  const start = answer.trim().slice(0, 200).toLowerCase().replace(/[’`]/g, "'");
  return /^(i don't know|i do not know|i'm not sure|i am not sure|i can't (tell|say|answer|find)|i cannot (tell|say|answer|find)|i (don't|do not) have (any |that |enough )?(record|information|memory|details)|i have no (record|information|memory)|there is no (record|information)|(sorry|unfortunately),? i)/.test(
    start,
  );
}

export interface Metrics {
  n: number;
  judged: number;
  accuracy: number | null;
  /** judged answers that decline, and how many of those were right to (an abstention question) */
  declined: number;
  declinedRight: number;
  /** answers with a stated confidence */
  stated: number;
  meanConfidence: number | null;
  /** expected calibration error over ten confidence bins, 0–1; over the answers that don't decline */
  ece: number | null;
  /** mean squared error of confidence against correctness, 0–1 */
  brier: number | null;
  bins: Array<{ from: number; to: number; n: number; accuracy: number; confidence: number }>;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export function metrics(rows: Row[]): Metrics {
  const judged = rows.filter((r) => typeof r.correct === "boolean");
  const declined = judged.filter((r) => declines(r.answer));
  // a declined answer's confidence is about whether the history holds the answer, not about an answer
  const both = judged.filter((r) => r.confidence !== null && !declines(r.answer));
  const bins: Metrics["bins"] = [];
  for (let i = 0; i < 10; i++) {
    const inBin = both.filter((r) => Math.min(9, Math.floor(r.confidence! / 10)) === i);
    if (inBin.length)
      bins.push({
        from: i * 10,
        to: i * 10 + 10,
        n: inBin.length,
        accuracy: mean(inBin.map((r) => (r.correct ? 1 : 0)))!,
        confidence: mean(inBin.map((r) => r.confidence! / 100))!,
      });
  }
  return {
    n: rows.length,
    judged: judged.length,
    accuracy: mean(judged.map((r) => (r.correct ? 1 : 0))),
    declined: declined.length,
    declinedRight: declined.filter((r) => r.correct).length,
    stated: rows.filter((r) => r.confidence !== null).length,
    meanConfidence: mean(rows.flatMap((r) => (r.confidence === null ? [] : [r.confidence / 100]))),
    ece: both.length ? bins.reduce((s, b) => s + (b.n / both.length) * Math.abs(b.accuracy - b.confidence), 0) : null,
    brier: mean(both.map((r) => (r.confidence! / 100 - (r.correct ? 1 : 0)) ** 2)),
    bins,
  };
}

/** A LongMemEval date ("2023/05/24 (Wed) 12:00") as YYYY-MM-DD. */
export const dayOf = (d: string) => d.slice(0, 10).replace(/\//g, "-");

/** How the memories kept after a replay are dated (M47). */
export interface FactDates {
  /** dated on the day of one of the replayed sessions */
  session: number;
  /** dated on the day the replay ran: the session's date was lost */
  run: number;
  /** another date (one the user's words gave), or none */
  other: number;
}

/** Counts the active memories by where their date came from. */
export function factDates(items: Array<{ status: string; validFrom: string | null; createdAt: string }>, sessionDates: string[]): FactDates {
  const sessions = new Set(sessionDates.map(dayOf));
  const out: FactDates = { session: 0, run: 0, other: 0 };
  for (const i of items) {
    if (i.status !== "active") continue;
    const day = (i.validFrom ?? i.createdAt).slice(0, 10);
    if (sessions.has(day)) out.session++;
    else if (day === i.createdAt.slice(0, 10)) out.run++;
    else out.other++;
  }
  return out;
}

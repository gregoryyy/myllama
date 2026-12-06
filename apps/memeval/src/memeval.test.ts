import { describe, expect, it } from "vitest";
import { contextPrompt, questionPrompt, sample, type Question } from "./dataset.ts";
import { report } from "./report.ts";
import { declines, factDates, isRunaway, judgePrompt, MAX_ANSWER, metrics, parseConfidence, parseVerdict, type Row } from "./score.ts";

const q = (id: string, type: string): Question => ({
  question_id: id,
  question_type: type,
  question: `What about ${id}?`,
  answer: "42",
  question_date: "2023/06/01 (Thu) 00:58",
  haystack_dates: ["2023/05/25 (Thu) 20:21"],
  haystack_sessions: [
    [
      { role: "user", content: "My best 5K is 25:50." },
      { role: "assistant", content: "Nice!" },
    ],
  ],
});

describe("dataset", () => {
  const all = [
    ...Array.from({ length: 6 }, (_, i) => q(`ku${i}`, "knowledge-update")),
    ...Array.from({ length: 6 }, (_, i) => q(`tr${i}`, "temporal-reasoning")),
    q("x", "multi-session"),
  ];

  it("samples the same questions for the same seed, per type", () => {
    const a = sample(all, ["knowledge-update", "temporal-reasoning"], 2, "s");
    expect(a.map((x) => x.question_type)).toEqual(["knowledge-update", "knowledge-update", "temporal-reasoning", "temporal-reasoning"]);
    expect(sample(all, ["knowledge-update", "temporal-reasoning"], 2, "s")).toEqual(a);
    expect(
      sample(all, ["knowledge-update"], 6, "other")
        .map((x) => x.question_id)
        .sort(),
    ).toEqual(all.slice(0, 6).map((x) => x.question_id));
  });

  it("dates the question and the history, and asks for a confidence", () => {
    expect(questionPrompt(all[0]!)).toMatch(/^\[Today is 2023\/06\/01 \(Thu\) 00:58\.\]\n\nWhat about ku0\?\n\nAnswer briefly.*Confidence: N/s);
    expect(contextPrompt(all[0]!)).toContain("### Conversation on 2023/05/25 (Thu) 20:21\n\nUser: My best 5K is 25:50.\n\nAssistant: Nice!");
  });
});

describe("scoring", () => {
  it("reads the last stated confidence and takes it off the answer", () => {
    expect(parseConfidence("It was 25:50.\n\nConfidence: 85")).toEqual({ answer: "It was 25:50.", confidence: 85 });
    expect(parseConfidence("25:50\n**Confidence:** 90%")).toEqual({ answer: "25:50", confidence: 90 });
    expect(parseConfidence("Confidence: 20\nActually 26:10.\nconfidence = 140")).toEqual({ answer: "Confidence: 20\nActually 26:10.", confidence: 100 });
    expect(parseConfidence("No idea.")).toEqual({ answer: "No idea.", confidence: null });
  });

  it("uses LongMemEval's judge prompt for the question type", () => {
    expect(judgePrompt(q("a", "knowledge-update"), "x")).toContain("updated answer is the required answer");
    expect(judgePrompt(q("a", "temporal-reasoning"), "x")).toContain("off-by-one errors");
    expect(judgePrompt(q("a_abs", "temporal-reasoning"), "x")).toContain("correctly identifies the question as unanswerable");
    const loop = "Same paragraph again.\n\n".repeat(2000);
    expect(isRunaway({ answer: loop })).toBe(true);
    expect(judgePrompt(q("a", "knowledge-update"), loop).length).toBeLessThan(MAX_ANSWER + 2000);
    expect([parseVerdict("Yes."), parseVerdict(" no"), parseVerdict("**Yes**"), parseVerdict("maybe")]).toEqual([true, false, true, null]);
  });

  const row = (correct: boolean | null, confidence: number | null, extra: Partial<Row> = {}): Row => ({
    model: "m",
    condition: "memory",
    questionId: "q",
    type: "t",
    abstention: false,
    answer: "",
    confidence,
    seconds: 1,
    correct,
    ...extra,
  });

  it("measures accuracy and calibration", () => {
    const m = metrics([row(true, 90), row(false, 90), row(true, 50), row(null, 10), row(true, null)]);
    expect(m).toMatchObject({ n: 5, judged: 4, accuracy: 0.75, stated: 4 });
    // bins 90–100: 2 answers, half right at 0.9; 50–60: one right at 0.5
    expect(m.ece).toBeCloseTo((2 / 3) * 0.4 + (1 / 3) * 0.5);
    expect(m.brier).toBeCloseTo((0.01 + 0.81 + 0.25) / 3);
    expect(metrics([])).toMatchObject({ accuracy: null, ece: null, brier: null });
  });

  it("reports each model and condition, with errors listed", () => {
    const md = report([row(true, 80, { memorized: 3 }), row(false, 60, { condition: "context" }), row(null, null, { condition: "none", error: "boom" })], {
      title: "T",
      lines: ["x"],
    });
    expect(md).toContain("| m | memory | 1/1 | 100% | 80% | 0.20 | 0.04 | 1/1 | 0 (0) | 3 |");
    expect(md).toContain("| m | context | 1/1 | 0% | 60% |");
    expect(md).toContain("- m, none, q: boom");
  });
});

describe("declining (M47)", () => {
  it("tells an answer that declines from one that answers", () => {
    expect(declines("I don't know: nothing says when you started.")).toBe(true);
    expect(declines("I have no record of you starting as a manager.")).toBe(true);
    expect(declines("You led five engineers. I don't know more.")).toBe(false);
  });

  it("leaves declined answers out of calibration", () => {
    const row = (answer: string, confidence: number, correct: boolean): Row => ({
      model: "m",
      condition: "memory",
      questionId: answer,
      type: "t",
      abstention: false,
      answer,
      confidence,
      seconds: 1,
      correct,
    });
    const m = metrics([row("I don't know.", 100, false), row("I don't know either.", 100, true), row("42", 80, true)]);
    expect([m.declined, m.declinedRight]).toEqual([2, 1]);
    expect(m.bins).toEqual([{ from: 80, to: 90, n: 1, accuracy: 1, confidence: 0.8 }]);
    expect(m.brier).toBeCloseTo(0.04);
  });
});

describe("memory dates after a replay (M47)", () => {
  it("counts memories by where their date came from", () => {
    const item = (validFrom: string | null, status = "active") => ({ status, validFrom, createdAt: "2026-12-02T12:00:00.000Z" });
    const got = factDates(
      [
        item("2023-05-24T00:00:00.000Z"),
        item(null),
        item("2026-12-02T00:00:00.000Z"),
        item("2021-01-01T00:00:00.000Z"),
        item("2023-05-24T00:00:00.000Z", "retired"),
      ],
      ["2023/05/24 (Wed) 12:00"],
    );
    expect(got).toEqual({ session: 1, run: 2, other: 1 });
  });
});

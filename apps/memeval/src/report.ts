// The report (M38): accuracy and calibration per model and condition, by question type.
import { isRunaway, MAX_ANSWER, metrics, type Condition, type Row } from "./score.ts";

const pct = (x: number | null) => (x === null ? "–" : `${Math.round(x * 100)}%`);
const num = (x: number | null) => (x === null ? "–" : x.toFixed(2));

export const CONDITIONS: Record<Condition, string> = {
  memory: "memory: the history replayed as chats, the question in a new chat with agent memory on",
  context: "long context: memory off, the whole history in the question's message",
  none: "no history: memory off, the question alone",
};

export function report(rows: Row[], meta: { title: string; lines: string[] }): string {
  const out = [`# ${meta.title}`, "", ...meta.lines, ""];
  out.push(
    "| Model | Condition | Answers | Accuracy | Mean confidence | ECE | Brier | Stated | Declined (right) | Memory writes | Suggestions kept |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
  );
  const groups = new Map<string, Row[]>();
  for (const r of rows) groups.set(`${r.model}|${r.condition}`, [...(groups.get(`${r.model}|${r.condition}`) ?? []), r]);
  for (const [key, rs] of groups) {
    const [model, condition] = key.split("|");
    const m = metrics(rs);
    const writes = rs.some((r) => r.memorized !== undefined) ? String(rs.reduce((s, r) => s + (r.memorized ?? 0), 0)) : "–";
    const kept = rs.some((r) => r.kept !== undefined) ? String(rs.reduce((s, r) => s + (r.kept ?? 0), 0)) : "–";
    out.push(
      `| ${model} | ${condition} | ${m.judged}/${m.n} | ${pct(m.accuracy)} | ${pct(m.meanConfidence)} | ${num(m.ece)} | ${num(m.brier)} | ${m.stated}/${m.n} | ${m.declined} (${m.declinedRight}) | ${writes} | ${kept} |`,
    );
  }
  out.push("", "## By question type", "", "| Model | Condition | Type | Answers | Accuracy |", "|---|---|---|---|---|");
  for (const [key, rs] of groups) {
    const [model, condition] = key.split("|");
    for (const type of [...new Set(rs.map((r) => r.type))]) {
      const m = metrics(rs.filter((r) => r.type === type));
      out.push(`| ${model} | ${condition} | ${type} | ${m.judged} | ${pct(m.accuracy)} |`);
    }
  }
  out.push(
    "",
    "## Calibration",
    "",
    "Accuracy of the answers in each confidence band (stated confidence → share correct); answers that decline aren't in a band, nor in ECE and Brier.",
    "",
  );
  for (const [key, rs] of groups) {
    const m = metrics(rs);
    if (m.bins.length) out.push(`- **${key.replace("|", ", ")}:** ${m.bins.map((b) => `${b.from}–${b.to}: ${pct(b.accuracy)} of ${b.n}`).join("; ")}`);
  }
  const runaways = rows.filter(isRunaway);
  if (runaways.length)
    out.push(
      "",
      "## Runaway answers",
      "",
      `Answers that kept going past ${MAX_ANSWER} characters, usually one paragraph repeated; the judge saw only the start.`,
      "",
      ...runaways.map((r) => `- ${r.model}, ${r.condition}, ${r.questionId}: ${r.answer.length} characters, ${r.seconds}s`),
    );
  const errors = rows.filter((r) => r.error);
  if (errors.length) out.push("", "## Errors", "", ...errors.map((r) => `- ${r.model}, ${r.condition}, ${r.questionId}: ${r.error}`));
  return `${out.join("\n")}\n`;
}

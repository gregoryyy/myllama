// The eval's report: a table per condition, then by difficulty and language, then each question's rank.
import { summarize, type Question, type Result } from "./score.ts";

const pct = (x: number) => `${Math.round(x * 100)}%`;
const row = (label: string, rs: Result[]) => {
  const s = summarize(rs);
  return `| ${label} | ${s.n} | ${pct(s.r1)} | ${pct(s.r5)} | ${s.mrr.toFixed(2)} | ${s.ms} |`;
};

export function report(questions: Question[], results: Result[], o: { ref: string; embed: string; k: number }): string {
  const conditions = [...new Set(results.map((r) => r.condition))];
  const byQ = new Map(questions.map((q) => [q.id, q]));
  const head = "| Condition | n | Right at 1 | Right in top 5 | MRR | ms per query |\n|---|---|---|---|---|---|";
  const out = [`# Retrieval eval`, ``, `Library: docs/ at ${o.ref}; embeddings ${o.embed}; ${o.k} hits per query.`, ``, head];
  for (const c of conditions)
    out.push(
      row(
        c,
        results.filter((r) => r.condition === c),
      ),
    );
  for (const [title, key] of [
    ["By difficulty", "difficulty"],
    ["By language", "lang"],
  ] as const) {
    out.push("", `## ${title}`, "", head);
    for (const c of conditions)
      for (const v of [...new Set(questions.map((q) => q[key]))])
        out.push(
          row(
            `${c} · ${v}`,
            results.filter((r) => r.condition === c && byQ.get(r.id)?.[key] === v),
          ),
        );
  }
  out.push(
    "",
    "## Each question (rank of the first right section; – when not in the hits)",
    "",
    `| Question | ${conditions.join(" | ")} |`,
    `|---|${conditions.map(() => "---").join("|")}|`,
  );
  for (const q of questions)
    out.push(
      `| ${q.id} ${q.difficulty} ${q.lang}: ${q.question.replace(/\|/g, "/")} | ${conditions.map((c) => results.find((r) => r.id === q.id && r.condition === c)?.rank ?? "–").join(" | ")} |`,
    );
  return `${out.join("\n")}\n`;
}

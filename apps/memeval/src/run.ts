// M38: LongMemEval questions through myllama's API, with memory on against a long-context control
// and no history, then judged and reported. Resumable: answers.jsonl and judged.jsonl grow as it goes.
//   pnpm --filter @myllama/memeval start -- --models ollama:qwen3.8:27b-mlx,ollama:llama3.1:8b
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { contextPrompt, DEFAULT_TYPES, isAbstention, load, questionPrompt, sample, sessionNote, type Question } from "./dataset.ts";
import { send } from "./client.ts";
import { withInstance } from "./instance.ts";
import { CONDITIONS, report } from "./report.ts";
import { factDates, judgePrompt, parseConfidence, parseVerdict, rowKey, type Condition, type Row } from "./score.ts";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const { values: a } = parseArgs({
  options: {
    models: { type: "string" },
    data: { type: "string", default: join(homedir(), ".cache/longmemeval/longmemeval_oracle.json") },
    types: { type: "string", default: DEFAULT_TYPES.join(",") },
    "per-type": { type: "string", default: "15" },
    seed: { type: "string", default: "m38" },
    conditions: { type: "string", default: "memory,context,none" },
    judge: { type: "string", default: "gemma4:31b-mlx" },
    out: { type: "string", default: join(ROOT, ".instances/memeval/run") },
    port: { type: "string", default: "7431" },
    "num-ctx": { type: "string", default: "32768" },
    /** memory suggestions after each answer (M39), kept without asking; off: only what the model saves */
    suggest: { type: "string", default: "on" },
    /** replay the history and count how the kept memories are dated; no question, no judge (M47) */
    "replay-only": { type: "boolean", default: false },
  },
});
if (!a.models) throw new Error("--models is required, e.g. --models ollama:llama3.1:8b");
const OLLAMA = process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434";
const models = a.models.split(",");
const conditions = a.conditions!.split(",") as Condition[];
const questions = sample(load(a.data!), a.types!.split(","), Number(a["per-type"]), a.seed!);
mkdirSync(a.out!, { recursive: true });
const answersFile = join(a.out!, "answers.jsonl");
const judgedFile = join(a.out!, "judged.jsonl");
const readRows = (f: string) =>
  existsSync(f)
    ? readFileSync(f, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Row)
    : [];

/** Replay the history as chats (one per session), then ask in a new chat. */
/** What memory holds after the replay, kept next to the answers (out/memory/<question>.json). */
async function settleAndDump(base: string, model: string, q: Question): Promise<number | undefined> {
  if (a.suggest !== "on") return undefined;
  await fetch(`${base}/api/ext/agent-memory/extraction?wait=1`);
  const [mem, sug] = await Promise.all([
    fetch(`${base}/api/ext/agent-memory`).then((r) => r.json()),
    fetch(`${base}/api/ext/agent-memory/proposals`).then((r) => r.json()),
  ]);
  mkdirSync(join(a.out!, "memory"), { recursive: true });
  writeFileSync(join(a.out!, "memory", `${model.replace(/[^\w.-]+/g, "_")}-${q.question_id}.json`), JSON.stringify({ memory: mem, suggestions: sug }, null, 1));
  return (sug as { proposals: Array<{ status: string }> }).proposals.filter((p) => p.status === "accepted").length;
}

/** Replay only: the history in, memory settled, and how what it kept is dated. */
async function replayOnly(model: string, q: Question) {
  const started = Date.now();
  const opts = { home: join(a.out!, "home"), port: Number(a.port), model, memory: true, suggest: a.suggest === "on", numCtx: Number(a["num-ctx"]) };
  return withInstance(opts, async (base) => {
    await replay(base, model, q);
    await settleAndDump(base, model, q);
    const mem = (await fetch(`${base}/api/ext/agent-memory`).then((r) => r.json())) as {
      items: Array<{ status: string; validFrom: string | null; createdAt: string }>;
    };
    return {
      model,
      questionId: q.question_id,
      type: q.question_type,
      ...factDates(mem.items, q.haystack_dates),
      seconds: Math.round((Date.now() - started) / 1000),
    };
  });
}

if (a["replay-only"]) {
  const file = join(a.out!, "replay.jsonl");
  const rows = existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Awaited<ReturnType<typeof replayOnly>>)
    : [];
  const have = new Set(rows.map((r) => `${r.model}|${r.questionId}`));
  for (const model of models)
    for (const [i, q] of questions.entries()) {
      if (have.has(`${model}|${q.question_id}`)) continue;
      const r = await replayOnly(model, q);
      rows.push(r);
      appendFileSync(file, `${JSON.stringify(r)}\n`);
      console.log(
        `${model} replay ${i + 1}/${questions.length} ${q.question_id}: ${r.session} dated by session, ${r.run} by the run, ${r.other} other; ${r.seconds}s`,
      );
    }
  const sum = (k: "session" | "run" | "other") => rows.reduce((t, r) => t + r[k], 0);
  const md = [
    "# Memory dates after a replay (M47)",
    "",
    `LongMemEval oracle (${a.types}), ${a["per-type"]} questions per type (seed "${a.seed}"), replayed without asking the question; ${new Date().toISOString().slice(0, 10)}.`,
    "",
    "| Model | Question | Type | Dated by session | Dated by the run | Other | Seconds |",
    "|---|---|---|---|---|---|---|",
    ...rows.map((r) => `| ${r.model} | ${r.questionId} | ${r.type} | ${r.session} | ${r.run} | ${r.other} | ${r.seconds} |`),
    `| **all** | | | **${sum("session")}** | **${sum("run")}** | **${sum("other")}** | |`,
    "",
  ].join("\n");
  writeFileSync(join(a.out!, "replay.md"), md);
  console.log(`report: ${join(a.out!, "replay.md")}`);
  process.exit(0);
}

/** The history replayed as chats (one per session), every turn dated; the number of memory writes the model made. */
async function replay(base: string, model: string, q: Question): Promise<number> {
  let memorized = 0;
  for (const [i, session] of q.haystack_sessions.entries()) {
    let conversationId: string | undefined;
    for (const turn of session.filter((t) => t.role === "user")) {
      // every turn, not just the first: a turn's facts are dated by what its own conversation states
      const text = `${sessionNote(q.haystack_dates[i] ?? "an unknown date")}\n\n${turn.content}`;
      const r = await send(base, { conversationId, text, modelRef: model, effort: "off", tools: [] });
      if (r.error && !r.text) throw new Error(`replay: ${r.error}`);
      conversationId = r.conversationId;
      memorized += r.tools.filter((t) => t === "memorize" || t === "remember").length;
    }
  }
  return memorized;
}

async function withMemory(base: string, model: string, q: Question): Promise<{ text: string; memorized: number; kept?: number }> {
  const memorized = await replay(base, model, q);
  const kept = await settleAndDump(base, model, q);
  const r = await send(base, { text: questionPrompt(q), modelRef: model, effort: "off", tools: [] });
  if (r.error && !r.text) throw new Error(r.error);
  return { text: r.text, memorized, kept };
}

async function answer(model: string, q: Question, condition: Condition): Promise<Row> {
  const started = Date.now();
  const row = { model, condition, questionId: q.question_id, type: q.question_type, abstention: isAbstention(q) };
  try {
    const opts = {
      home: join(a.out!, "home"),
      port: Number(a.port),
      model,
      memory: condition === "memory",
      suggest: condition === "memory" && a.suggest === "on",
      numCtx: Number(a["num-ctx"]),
    };
    const got = await withInstance(opts, async (base) => {
      if (condition === "memory") return withMemory(base, model, q);
      const r = await send(base, { text: condition === "context" ? contextPrompt(q) : questionPrompt(q), modelRef: model, effort: "off", tools: [] });
      if (r.error && !r.text) throw new Error(r.error);
      return { text: r.text, memorized: undefined, kept: undefined };
    });
    return {
      ...row,
      ...parseConfidence(got.text),
      seconds: Math.round((Date.now() - started) / 1000),
      ...(got.memorized !== undefined ? { memorized: got.memorized } : {}),
      ...(got.kept !== undefined ? { kept: got.kept } : {}),
    };
  } catch (err) {
    return { ...row, answer: "", confidence: null, seconds: Math.round((Date.now() - started) / 1000), error: (err as Error).message };
  }
}

async function judge(q: Question, r: Row): Promise<boolean | null> {
  if (r.error) return null;
  const body = {
    model: a.judge,
    stream: false,
    think: false,
    options: { temperature: 0, num_predict: 8 },
    messages: [{ role: "user", content: judgePrompt(q, r.answer) }],
  };
  // loading the judge next to the answering model can take longer than fetch waits for headers
  let res: Response | undefined;
  for (let i = 0; !res; i++) {
    try {
      res = await fetch(`${OLLAMA}/api/chat`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    } catch (err) {
      if (i >= 2) throw err;
    }
  }
  if (!res.ok) throw new Error(`judge: HTTP ${res.status} ${await res.text()}`);
  return parseVerdict(((await res.json()) as { message: { content: string } }).message.content);
}

const done = new Set(readRows(answersFile).map(rowKey));
for (const model of models)
  for (const [i, q] of questions.entries())
    for (const condition of conditions) {
      if (done.has(rowKey({ model, condition, questionId: q.question_id }))) continue;
      const r = await answer(model, q, condition);
      appendFileSync(answersFile, `${JSON.stringify(r)}\n`);
      console.log(
        `${model} ${condition} ${i + 1}/${questions.length} ${q.question_id}: ${r.error ? `error: ${r.error}` : `${r.seconds}s, confidence ${r.confidence ?? "–"}`}`,
      );
    }

// judging after all answers, so the judge model isn't swapped in and out with the others
const byId = new Map(questions.map((q) => [q.question_id, q]));
const judged = new Map(readRows(judgedFile).map((r) => [rowKey(r), r]));
for (const r of readRows(answersFile)) {
  if (judged.has(rowKey(r)) || !byId.has(r.questionId)) continue;
  const j = { ...r, correct: await judge(byId.get(r.questionId)!, r) };
  judged.set(rowKey(j), j);
  appendFileSync(judgedFile, `${JSON.stringify(j)}\n`);
}

const rows = [...judged.values()].filter((r) => byId.has(r.questionId) && models.includes(r.model) && conditions.includes(r.condition));
const meta = {
  title: "Memory evaluation (M38)",
  lines: [
    `LongMemEval oracle (${a.types}), ${a["per-type"]} questions per type (seed "${a.seed}"); judged by ${a.judge} with LongMemEval's prompts; ${new Date().toISOString().slice(0, 10)}.`,
    "",
    ...Object.entries(CONDITIONS)
      .filter(([c]) => conditions.includes(c as Condition))
      .map(([c, d]) => `- **${c}:** ${d.split(": ")[1]}`),
  ],
};
writeFileSync(join(a.out!, "report.md"), report(rows, meta));
console.log(`report: ${join(a.out!, "report.md")}`);

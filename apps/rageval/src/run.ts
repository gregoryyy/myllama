// Retrieval eval (ROAD.md M31): 30 questions about myllama, asked of its own docs (pinned at a git
// ref) through the library search, with the fused ranks alone and with each reranker. A question
// counts when a section that answers it (gold file, and its quote or heading) comes back.
//   just rageval [--ref v0.8.0] [--rerank off,BAAI/bge-reranker-v2-m3,...] [--k 10] [--out DIR]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { LibraryHit } from "@myllama/core";
import { waitIndexed, withInstance } from "./instance.ts";
import { report } from "./report.ts";
import { firstRight, type Question, type Result } from "./score.ts";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const { values: a } = parseArgs({
  options: {
    ref: { type: "string", default: "v0.8.0" },
    rerank: { type: "string", default: "off,cross-encoder/mmarco-mMiniLMv2-L12-H384-v1" },
    embed: { type: "string", default: "ollama:qwen3-embedding:0.6b" },
    k: { type: "string", default: "10" },
    port: { type: "string", default: "7395" },
    out: { type: "string", default: resolve(HERE, "../../../.instances/rageval/run") },
    /** also save each question's 30 fused candidates (for trying rerankers offline) */
    dump: { type: "boolean", default: false },
  },
});

const questions = JSON.parse(readFileSync(join(HERE, "questions.json"), "utf8")) as Question[];
const conditions = a.rerank
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const k = Number(a.k);
mkdirSync(a.out, { recursive: true });

const results: Result[] = [];
const hitsOf: Record<string, Record<string, Array<Pick<LibraryHit, "rel" | "heading">>>> = {};
await withInstance(
  { home: join(a.out, "home"), port: Number(a.port), ref: a.ref, embedModel: a.embed, rerank: conditions.find((c) => c !== "off") ?? "off" },
  async (base) => {
    const status = await waitIndexed(base);
    console.log(`indexed ${status.indexed} files, ${status.chunks} chunks (${status.embedModel ?? "no vectors"})`);
    if (a.dump) {
      const cands: Record<string, LibraryHit[]> = {};
      for (const q of questions) cands[q.id] = await query(base, q.question, "off", 30);
      writeFileSync(join(a.out, "candidates.json"), JSON.stringify(cands));
    }
    for (const condition of conditions) {
      // the first query loads the reranker: not counted
      await query(base, "warm up", condition);
      for (const q of questions) {
        const t = Date.now();
        const hits = await query(base, q.question, condition);
        results.push({ id: q.id, condition, rank: firstRight(hits, q.gold), ms: Date.now() - t });
        (hitsOf[condition] ??= {})[q.id] = hits.slice(0, 5).map((h) => ({ rel: h.rel, heading: h.heading }));
      }
      console.log(`${condition}: done`);
    }
  },
);

async function query(base: string, text: string, rerank: string, n = k): Promise<LibraryHit[]> {
  const r = await fetch(`${base}/api/library/query`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: text, k: n, rerank }),
  });
  if (!r.ok) throw new Error(`query failed: ${r.status} ${await r.text()}`);
  return (await r.json()) as LibraryHit[];
}

writeFileSync(join(a.out, "results.json"), JSON.stringify({ ref: a.ref, embed: a.embed, k, results, hits: hitsOf }, null, 1));
writeFileSync(join(a.out, "report.md"), report(questions, results, { ref: a.ref, embed: a.embed, k }));
console.log(`report: ${join(a.out, "report.md")}`);

// Finds "slop" in Markdown: headings shaped like "LABEL: tagline" or "Topic: catchy summary", and
// stock phrases of generated text. `just unslop [FILES]` (default: README.md and docs/*.md).
// The writing rules behind it are in .claude/skills/unslop/SKILL.md. Exit code 1 when something is found.
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";

/** Headings the owner chose this way on purpose (path:heading). */
const ALLOWED = new Set(["docs/user-guide.md:# Myllama: User Guide"]);

const PHRASES = [
  "seamless",
  "seamlessly",
  "robust",
  "leverage",
  "leveraging",
  "delve",
  "unlock",
  "empower",
  "cutting-edge",
  "game-changer",
  "game changer",
  "in today's",
  "it's worth noting",
  "it is worth noting",
  "key takeaways",
  "in conclusion",
  "elevate",
  "supercharge",
  "revolutionize",
  "harness the power",
  "a testament to",
  "navigate the complexities",
  "dive into",
  "deep dive",
  "rich tapestry",
  "plethora",
  "best-in-class",
  "next-level",
  "world-class",
  "effortless",
  "effortlessly",
];

export function check(path, text) {
  const out = [];
  let fence = false;
  text.split("\n").forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) return;
    const where = `${path}:${i + 1}`;
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h && !ALLOWED.has(`${path}:${line.trim()}`)) {
      const title = h[2].replace(/^v\d+\.\d+\.\d+ — /, "").replace(/^(\d+(\.\d+)*[a-z]?|[A-Z]\d+)\.?\s+/, "");
      if (/^[A-Z]{2,}:\s/.test(title)) out.push(`${where}  heading with an all-caps label: "${h[2]}"`);
      else if (/^[^:`]{2,40}:\s+\S/.test(title)) out.push(`${where}  heading as "topic: tagline": "${h[2]}"`);
      if (/!\s*$/.test(title)) out.push(`${where}  heading ends with "!": "${h[2]}"`);
    }
    const lower = line.toLowerCase();
    for (const p of PHRASES)
      if (new RegExp(`(^|[^a-z])${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z]|$)`).test(lower)) out.push(`${where}  stock phrase "${p}"`);
  });
  return out;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  const files = process.argv.slice(2).length ? process.argv.slice(2) : ["README.md", ...execSync("ls docs/*.md").toString().trim().split("\n")];
  const found = files.flatMap((f) => check(f, readFileSync(f, "utf8")));
  for (const f of found) console.log(f);
  console.log(found.length ? `${found.length} finding(s)` : "no slop found");
  process.exit(found.length ? 1 : 0);
}

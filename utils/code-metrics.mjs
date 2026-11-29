// Static code metrics for myllama: cyclomatic complexity per function, function and file sizes,
// folder sizes, how often files import each other, and import cycles. `pnpm metrics` prints a
// report; `code-metrics.test.ts` uses `analyze()` to keep complexity and cycles from growing back.
// docs/code-metrics.md explains the numbers and records the current state.
//
// The parser is the one Vite already brings (rolldown's oxc parser), so nothing extra is installed.
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const fromVite = createRequire(createRequire(join(ROOT, "apps/web/package.json")).resolve("vite"));
const { parseAst } = await import(fromVite.resolve("rolldown/parseAst"));

const FUNCTION = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const NESTING = new Set(["IfStatement", "ForStatement", "ForOfStatement", "ForInStatement", "WhileStatement", "DoWhileStatement", "SwitchStatement", "TryStatement"]);
const BRANCH = new Set(["IfStatement", "ConditionalExpression", "ForStatement", "ForInStatement", "ForOfStatement", "WhileStatement", "DoWhileStatement", "CatchClause"]);

// The source files measured: everything in apps/<app>/src and packages/<package>/src except tests.
export function sourceFiles(root = ROOT) {
  return execSync("git ls-files 'apps/*/src/**' 'packages/*/src/**'", { cwd: root })
    .toString()
    .trim()
    .split("\n")
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
}

/** A function's name from where it's defined (declaration, variable, method, property). */
function nameOf(node, parent) {
  if (node.id?.name) return node.id.name;
  if (parent?.type === "VariableDeclarator") return parent.id?.name;
  if (parent?.type === "MethodDefinition" || parent?.type === "PropertyDefinition" || parent?.type === "Property") return parent.key?.name ?? parent.key?.value;
  return undefined;
}

/**
 * Measure the codebase. Complexity is McCabe's: 1 + one per if, ternary, loop, catch, case and
 * &&/||/?? inside the function (nested functions count on their own).
 */
export function analyze(root = ROOT) {
  const files = sourceFiles(root);
  const functions = [];
  const fileStats = [];
  const imports = [];
  for (const file of files) {
    const src = readFileSync(join(root, file), "utf8");
    const ast = parseAst(src, { lang: file.endsWith("x") ? "tsx" : "ts" });
    const lineStarts = [0];
    for (let i = 0; i < src.length; i++) if (src[i] === "\n") lineStarts.push(i + 1);
    const lineOf = (pos) => {
      let lo = 0;
      let hi = lineStarts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (lineStarts[mid] <= pos) lo = mid;
        else hi = mid - 1;
      }
      return lo + 1;
    };
    const stack = [];
    let fileComplexity = 0;
    let fileFunctions = 0;
    const walk = (node, parent) => {
      if (!node || typeof node.type !== "string") return;
      const isFn = FUNCTION.has(node.type);
      if (isFn) stack.push({ file, name: nameOf(node, parent) ?? "(anonymous)", line: lineOf(node.start), endLine: lineOf(node.end), complexity: 1, depth: 0, maxDepth: 0 });
      const fn = stack.at(-1);
      if (fn) {
        if (BRANCH.has(node.type) || (node.type === "SwitchCase" && node.test) || (node.type === "LogicalExpression" && ["&&", "||", "??"].includes(node.operator))) fn.complexity++;
      }
      if (node.type === "ImportDeclaration" || (node.type === "ExportNamedDeclaration" && node.source) || node.type === "ExportAllDeclaration")
        if (node.source?.value) imports.push([file, node.source.value]);
      const nests = fn && NESTING.has(node.type);
      if (nests) fn.maxDepth = Math.max(fn.maxDepth, ++fn.depth);
      for (const key of Object.keys(node)) {
        const v = node[key];
        if (Array.isArray(v)) for (const c of v) c && typeof c === "object" && walk(c, node);
        else if (v && typeof v === "object" && typeof v.type === "string") walk(v, node);
      }
      if (nests) fn.depth--;
      if (isFn) {
        const done = stack.pop();
        done.lines = done.endLine - done.line + 1;
        delete done.depth;
        functions.push(done);
        fileComplexity += done.complexity;
        fileFunctions++;
      }
    };
    walk(ast.program ?? ast);
    fileStats.push({ file, lines: src.split("\n").length, functions: fileFunctions, complexity: fileComplexity });
  }
  return { functions, files: fileStats, cycles: cycles(fileStats.map((f) => f.file), imports), fan: fan(fileStats.map((f) => f.file), imports) };
}

/** Relative imports resolved to files: file → files it imports. */
function graph(files, imports) {
  const known = new Set(files);
  const edges = new Map();
  for (const [from, spec] of imports) {
    if (!spec.startsWith(".")) continue;
    let to = normalize(join(dirname(from), spec));
    if (!known.has(to)) to = [".ts", ".tsx"].map((e) => to.replace(/\.(m?js|tsx?)$/, "") + e).find((f) => known.has(f)) ?? to;
    if (!known.has(to)) continue;
    if (!edges.has(from)) edges.set(from, new Set());
    edges.get(from).add(to);
  }
  return edges;
}

/** Import cycles (strongly connected groups of more than one file), each sorted. */
function cycles(files, imports) {
  const edges = graph(files, imports);
  let index = 0;
  const stack = [];
  const onStack = new Set();
  const idx = new Map();
  const low = new Map();
  const out = [];
  const visit = (v) => {
    idx.set(v, index);
    low.set(v, index++);
    stack.push(v);
    onStack.add(v);
    for (const w of edges.get(v) ?? []) {
      if (!idx.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (onStack.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
    }
    if (low.get(v) === idx.get(v)) {
      const group = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        group.push(w);
      } while (w !== v);
      if (group.length > 1) out.push(group.sort());
    }
  };
  for (const f of files) if (!idx.has(f)) visit(f);
  return out.sort((a, b) => a[0].localeCompare(b[0]));
}

/** How many files import each file (fan-in) and how many each imports (fan-out). */
function fan(files, imports) {
  const edges = graph(files, imports);
  const fanIn = new Map();
  for (const [, tos] of edges) for (const t of tos) fanIn.set(t, (fanIn.get(t) ?? 0) + 1);
  return files.map((f) => ({ file: f, in: fanIn.get(f) ?? 0, out: edges.get(f)?.size ?? 0 }));
}

/** The report `pnpm metrics` prints. */
export function report(m) {
  const cx = m.functions.map((f) => f.complexity).sort((a, b) => a - b);
  const at = (p) => cx[Math.min(cx.length - 1, Math.floor(cx.length * p))];
  const band = (lo, hi) => m.functions.filter((f) => f.complexity >= lo && f.complexity <= hi).length;
  const short = (f) => f.replace(/^(apps|packages)\//, "");
  const out = [];
  const lines = m.files.reduce((n, f) => n + f.lines, 0);
  out.push(`${m.files.length} files, ${lines} lines, ${m.functions.length} functions`);
  out.push(`complexity: median ${at(0.5)}, p90 ${at(0.9)}, p99 ${at(0.99)}, max ${cx.at(-1)}`);
  out.push(`functions by complexity: 1-10 ${band(1, 10)} · 11-20 ${band(11, 20)} · 21-50 ${band(21, 50)} · over 50 ${band(51, Infinity)}`);
  out.push("", "MOST COMPLEX (complexity, lines, nesting, where)");
  for (const f of [...m.functions].sort((a, b) => b.complexity - a.complexity).slice(0, 25))
    out.push(`${String(f.complexity).padStart(4)} ${String(f.lines).padStart(5)} lines  depth ${f.maxDepth}  ${short(f.file)}:${f.line} ${f.name}`);
  out.push("", "LONGEST FUNCTIONS");
  for (const f of [...m.functions].sort((a, b) => b.lines - a.lines).slice(0, 10)) out.push(`${String(f.lines).padStart(5)} lines  cx ${f.complexity}  ${short(f.file)}:${f.line} ${f.name}`);
  out.push("", "LARGEST FILES");
  for (const f of [...m.files].sort((a, b) => b.lines - a.lines).slice(0, 15)) out.push(`${String(f.lines).padStart(5)} lines  ${String(f.functions).padStart(4)} fns  cx ${f.complexity}  ${f.file}`);
  out.push("", "FOLDERS (files directly inside, lines)");
  const folders = new Map();
  for (const f of m.files) {
    const d = dirname(f.file);
    const cur = folders.get(d) ?? { files: 0, lines: 0 };
    folders.set(d, { files: cur.files + 1, lines: cur.lines + f.lines });
  }
  for (const [d, s] of [...folders].sort((a, b) => b[1].files - a[1].files)) out.push(`${String(s.files).padStart(4)} files ${String(s.lines).padStart(6)} lines  ${d}`);
  out.push("", "MOST IMPORTED (fan-in) / IMPORTING MOST (fan-out)");
  out.push(`  in:  ${[...m.fan].sort((a, b) => b.in - a.in).slice(0, 10).map((f) => `${short(f.file)} ${f.in}`).join(" · ")}`);
  out.push(`  out: ${[...m.fan].sort((a, b) => b.out - a.out).slice(0, 10).map((f) => `${short(f.file)} ${f.out}`).join(" · ")}`);
  out.push("", `IMPORT CYCLES: ${m.cycles.length}`);
  for (const c of m.cycles) out.push(`  ${c.map(short).join(" ↔ ")}`);
  return out.join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) console.log(report(analyze()));

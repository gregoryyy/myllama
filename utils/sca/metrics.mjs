// Static code metrics for myllama: cyclomatic complexity per function, function and file sizes,
// folder sizes, how often files import each other, and import cycles. `pnpm metrics` prints a
// report; `metrics.test.ts` uses `analyze()` to keep complexity and cycles from growing back.
// docs/static-analysis.md explains the numbers and records the current state.
//
// The parser is the one Vite already brings (rolldown's oxc parser), so nothing extra is installed.
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "../..");
/** the checkout to measure (METRICS_ROOT: another checkout, e.g. an older version in a worktree) */
const ROOT = process.env.METRICS_ROOT ?? REPO;
const fromVite = createRequire(createRequire(join(REPO, "apps/frontend/package.json")).resolve("vite"));
const { parseAst } = await import(fromVite.resolve("rolldown/parseAst"));

const FUNCTION = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const NESTING = new Set([
  "IfStatement",
  "ForStatement",
  "ForOfStatement",
  "ForInStatement",
  "WhileStatement",
  "DoWhileStatement",
  "SwitchStatement",
  "TryStatement",
]);
const BRANCH = new Set([
  "IfStatement",
  "ConditionalExpression",
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "WhileStatement",
  "DoWhileStatement",
  "CatchClause",
]);

// The source files measured: everything in apps/<app>/src, packages/<package>/src and the extensions'
// server/ and web/ folders (extensions/<name>, extensions/optional/<name>), except tests.
export function sourceFiles(root = ROOT) {
  return execSync(
    "git ls-files 'apps/*/src/**' 'packages/*/src/**' 'extensions/*/server/**' 'extensions/*/web/**' 'extensions/optional/*/server/**' 'extensions/optional/*/web/**'",
    { cwd: root },
  )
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
  /** per file: exported types and interfaces (abstract) and other exports (concrete) */
  const exported = new Map();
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
      if (isFn)
        stack.push({
          file,
          name: nameOf(node, parent) ?? "(anonymous)",
          line: lineOf(node.start),
          endLine: lineOf(node.end),
          complexity: 1,
          depth: 0,
          maxDepth: 0,
        });
      const fn = stack.at(-1);
      if (fn) {
        if (
          BRANCH.has(node.type) ||
          (node.type === "SwitchCase" && node.test) ||
          (node.type === "LogicalExpression" && ["&&", "||", "??"].includes(node.operator))
        )
          fn.complexity++;
      }
      if (node.type === "ImportDeclaration" || (node.type === "ExportNamedDeclaration" && node.source) || node.type === "ExportAllDeclaration")
        if (node.source?.value) imports.push([file, node.source.value]);
      if (node.type === "ExportNamedDeclaration" && node.declaration && !stack.length) {
        const e = exported.get(file) ?? { abstract: 0, concrete: 0 };
        const d = node.declaration;
        if (d.type === "TSInterfaceDeclaration" || d.type === "TSTypeAliasDeclaration") e.abstract++;
        else e.concrete += d.type === "VariableDeclaration" ? d.declarations.length : 1;
        exported.set(file, e);
      }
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
  const names = fileStats.map((f) => f.file);
  return {
    functions,
    files: fileStats,
    cycles: cycles(names, imports),
    fan: fan(names, imports),
    propagation: propagation(fileStats, imports),
    modularity: modularity(names, imports),
    packages: packages(fileStats, functions, imports, exported),
  };
}

/** The workspace package a file belongs to: apps/backend, packages/store, extensions/voice, extensions/optional/codex… */
const packageOf = (file) =>
  file
    .split("/")
    .slice(0, file.startsWith("extensions/optional/") ? 3 : 2)
    .join("/");

/** "@myllama/store/db" → "packages/store"; apps are named @myllama/backend and @myllama/frontend. */
function workspaceTarget(spec) {
  const m = /^@myllama\/([a-z-]+)/.exec(spec);
  if (!m) return null;
  return m[1] === "backend" || m[1] === "frontend" ? `apps/${m[1]}` : `packages/${m[1]}`;
}

/**
 * Package metrics (Robert C. Martin's): efferent couplings Ce (workspace packages it uses), afferent
 * couplings Ca (packages that use it), instability I = Ce / (Ca + Ce), abstractness A = exported
 * types / all exports, and the distance from the main sequence D = |A + I − 1| (0 is ideal: stable
 * packages abstract, unstable ones concrete). Also size and complexity per package, and package cycles.
 */
function packages(fileStats, functions, imports, exported) {
  const pk = new Map();
  for (const f of fileStats) {
    const p = packageOf(f.file);
    const cur = pk.get(p) ?? {
      name: p,
      files: 0,
      lines: 0,
      functions: 0,
      complexity: 0,
      maxComplexity: 0,
      uses: new Set(),
      usedBy: new Set(),
      abstract: 0,
      concrete: 0,
    };
    cur.files++;
    cur.lines += f.lines;
    const e = exported.get(f.file);
    if (e) {
      cur.abstract += e.abstract;
      cur.concrete += e.concrete;
    }
    pk.set(p, cur);
  }
  for (const fn of functions) {
    const cur = pk.get(packageOf(fn.file));
    cur.functions++;
    cur.complexity += fn.complexity;
    cur.maxComplexity = Math.max(cur.maxComplexity, fn.complexity);
  }
  for (const [from, spec] of imports) {
    const to = workspaceTarget(spec);
    const p = packageOf(from);
    if (!to || to === p || !pk.has(to)) continue;
    pk.get(p).uses.add(to);
    pk.get(to).usedBy.add(p);
  }
  // File-level imports inside a package and to other packages (cohesion and coupling)
  for (const p of pk.values()) (p.internal = 0), (p.external = 0), (p.entries = new Set()), (p.importers = new Set());
  const fileEdges = graph(
    fileStats.map((f) => f.file),
    imports,
  );
  for (const [from, tos] of fileEdges)
    for (const to of tos) {
      const inside = packageOf(to) === packageOf(from);
      pk.get(packageOf(from))[inside ? "internal" : "external"]++;
      if (!inside) pk.get(packageOf(to)).entries.add(to), pk.get(packageOf(to)).importers.add(from);
    }
  // Parts: groups of a package's files connected by imports among themselves. One part is a module;
  // several are a bundle of unrelated files that happen to share a folder.
  const parts = new Map();
  for (const p of pk.keys()) {
    const files = fileStats.map((f) => f.file).filter((f) => packageOf(f) === p);
    const root = new Map(files.map((f) => [f, f]));
    const find = (f) => (root.get(f) === f ? f : find(root.get(f)));
    for (const f of files) for (const to of fileEdges.get(f) ?? []) if (root.has(to)) root.set(find(f), find(to));
    parts.set(p, new Set(files.map(find)).size);
  }
  // Layer: 0 for a package that uses no other, else 1 + the highest layer it uses. With no cycles every
  // import between packages points to a lower layer, so the layering holds by construction.
  const layer = new Map();
  const layerOf = (p) => {
    if (!layer.has(p)) layer.set(p, Math.max(-1, ...[...pk.get(p).uses].map(layerOf)) + 1);
    return layer.get(p);
  };
  return [...pk.values()].map((p) => {
    const ce = p.uses.size;
    const ca = p.usedBy.size;
    const i = ce + ca ? ce / (ce + ca) : 0;
    const a = p.abstract + p.concrete ? p.abstract / (p.abstract + p.concrete) : 0;
    return {
      name: p.name,
      files: p.files,
      lines: p.lines,
      functions: p.functions,
      meanComplexity: p.functions ? Math.round((p.complexity / p.functions) * 100) / 100 : 0,
      maxComplexity: p.maxComplexity,
      ce,
      ca,
      instability: Math.round(i * 100) / 100,
      abstractness: Math.round(a * 100) / 100,
      distance: Math.round(Math.abs(a + i - 1) * 100) / 100,
      internal: p.internal,
      external: p.external,
      internalRatio: p.internal + p.external ? Math.round((p.internal / (p.internal + p.external)) * 100) / 100 : 1,
      cohesion: Math.round(((p.internal + 1) / p.files) * 100) / 100,
      parts: parts.get(p.name),
      layer: layerOf(p.name),
      entries: p.entries.size,
      importers: p.importers.size,
      uses: [...p.uses].sort(),
    };
  });
}

/** Relative imports resolved to files: file → files it imports. */
function graph(files, imports) {
  const known = new Set(files);
  const edges = new Map();
  for (const [from, spec] of imports) {
    const ws = workspaceTarget(spec);
    if (!spec.startsWith(".") && !ws) continue;
    let to = ws ? `${ws}/src/${spec.split("/").slice(2).join("/") || "index"}` : normalize(join(dirname(from), spec));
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

/**
 * Propagation cost: for each file, the share of the code's lines it depends on directly or through
 * other files, averaged over all files. Weighted by lines so that splitting a file doesn't count the
 * same code twice. `reach` is each file's dependency closure in lines.
 */
function propagation(fileStats, imports) {
  const lines = new Map(fileStats.map((f) => [f.file, f.lines]));
  const total = fileStats.reduce((n, f) => n + f.lines, 0);
  const edges = graph([...lines.keys()], imports);
  const reach = new Map();
  for (const f of lines.keys()) {
    const seen = new Set();
    const stack = [f];
    while (stack.length) for (const t of edges.get(stack.pop()) ?? []) if (!seen.has(t)) seen.add(t), stack.push(t);
    reach.set(
      f,
      [...seen].reduce((n, t) => n + lines.get(t), 0),
    );
  }
  const values = [...reach.values()];
  return {
    cost: values.reduce((n, v) => n + v / total, 0) / values.length,
    meanReachLines: Math.round(values.reduce((n, v) => n + v, 0) / values.length),
    top: [...reach]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([file, r]) => ({ file, lines: r })),
  };
}

/**
 * Newman's modularity Q of the package split, over file-level imports: the share of imports inside a
 * package minus the share a random split with the same package sizes (by import degree) would give.
 * Above about 0.3 the split follows real structure. `partition` maps a file to its group; by default
 * its package, but any proposed grouping can be passed to compare it before moving code.
 */
export function modularity(files, imports, partition = packageOf) {
  const edges = graph(files, imports);
  let total = 0;
  const inside = new Map();
  const degree = new Map();
  const add = (m, k) => m.set(k, (m.get(k) ?? 0) + 1);
  for (const [from, tos] of edges)
    for (const to of tos) {
      total++;
      const a = partition(from);
      const b = partition(to);
      add(degree, a);
      add(degree, b);
      if (a === b) add(inside, a);
    }
  if (!total) return { q: 0, internalShare: 1 };
  let q = 0;
  for (const [g, d] of degree) q += (inside.get(g) ?? 0) / total - (d / (2 * total)) ** 2;
  const within = [...inside.values()].reduce((n, v) => n + v, 0);
  return { q: Math.round(q * 100) / 100, internalShare: Math.round((within / total) * 100) / 100 };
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
  const short = (f) => f.replace(/^(apps|packages|extensions)\//, "");
  const out = [];
  const lines = m.files.reduce((n, f) => n + f.lines, 0);
  out.push(`${m.files.length} files, ${lines} lines, ${m.functions.length} functions`);
  out.push(`complexity: median ${at(0.5)}, p90 ${at(0.9)}, p99 ${at(0.99)}, max ${cx.at(-1)}`);
  out.push(`functions by complexity: 1-10 ${band(1, 10)} · 11-20 ${band(11, 20)} · 21-50 ${band(21, 50)} · over 50 ${band(51, Infinity)}`);
  out.push("", "MOST COMPLEX (complexity, lines, nesting, where)");
  for (const f of [...m.functions].sort((a, b) => b.complexity - a.complexity).slice(0, 25))
    out.push(`${String(f.complexity).padStart(4)} ${String(f.lines).padStart(5)} lines  depth ${f.maxDepth}  ${short(f.file)}:${f.line} ${f.name}`);
  out.push("", "LONGEST FUNCTIONS");
  for (const f of [...m.functions].sort((a, b) => b.lines - a.lines).slice(0, 10))
    out.push(`${String(f.lines).padStart(5)} lines  cx ${f.complexity}  ${short(f.file)}:${f.line} ${f.name}`);
  out.push("", "LARGEST FILES");
  for (const f of [...m.files].sort((a, b) => b.lines - a.lines).slice(0, 15))
    out.push(`${String(f.lines).padStart(5)} lines  ${String(f.functions).padStart(4)} fns  cx ${f.complexity}  ${f.file}`);
  out.push("", "FOLDERS (files directly inside, lines)");
  const folders = new Map();
  for (const f of m.files) {
    const d = dirname(f.file);
    const cur = folders.get(d) ?? { files: 0, lines: 0 };
    folders.set(d, { files: cur.files + 1, lines: cur.lines + f.lines });
  }
  for (const [d, s] of [...folders].sort((a, b) => b[1].files - a[1].files))
    out.push(`${String(s.files).padStart(4)} files ${String(s.lines).padStart(6)} lines  ${d}`);
  out.push("", "MOST IMPORTED (fan-in) / IMPORTING MOST (fan-out)");
  out.push(
    `  in:  ${[...m.fan]
      .sort((a, b) => b.in - a.in)
      .slice(0, 10)
      .map((f) => `${short(f.file)} ${f.in}`)
      .join(" · ")}`,
  );
  out.push(
    `  out: ${[...m.fan]
      .sort((a, b) => b.out - a.out)
      .slice(0, 10)
      .map((f) => `${short(f.file)} ${f.out}`)
      .join(" · ")}`,
  );
  const pr = m.propagation;
  out.push("", `PROPAGATION COST: ${(pr.cost * 100).toFixed(1)}% (a file depends on ${pr.meanReachLines} lines on average, directly or indirectly)`);
  out.push(`  widest: ${pr.top.map((t) => `${short(t.file)} ${t.lines}`).join(" · ")}`);
  out.push("", `MODULARITY: Q ${m.modularity.q}, ${Math.round(m.modularity.internalShare * 100)}% of imports stay inside their package`);
  out.push(
    "",
    "PACKAGES (files, lines, mean/max complexity, Ce uses, Ca used by, I instability, A abstractness, D distance, in/out imports, internal ratio, cohesion H, layer L, parts P, entry files E / files importing it)",
  );
  for (const p of [...m.packages].sort((a, b) => b.lines - a.lines))
    out.push(
      `  ${p.name.padEnd(20)} ${String(p.files).padStart(4)} ${String(p.lines).padStart(6)}  cx ${p.meanComplexity.toFixed(2).padStart(5)}/${String(p.maxComplexity).padStart(2)}  Ce ${p.ce} Ca ${String(p.ca).padStart(2)}  I ${p.instability.toFixed(2)} A ${p.abstractness.toFixed(2)} D ${p.distance.toFixed(2)}  ${String(p.internal).padStart(3)}/${String(p.external).padEnd(3)} ${p.internalRatio.toFixed(2)} H ${p.cohesion.toFixed(2)}  L ${p.layer} P ${p.parts} E ${p.entries}/${p.importers}`,
    );
  out.push("", `IMPORT CYCLES: ${m.cycles.length}`);
  for (const c of m.cycles) out.push(`  ${c.map(short).join(" ↔ ")}`);
  return out.join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const m = analyze();
  // --json: the raw numbers (for comparing two states)
  console.log(process.argv.includes("--json") ? JSON.stringify(m) : report(m));
}

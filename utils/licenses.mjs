// The licenses of the installed npm packages, for a third-party notice (docs/research/open-source-licensing.md).
// `just licenses` prints a summary; `just licenses --notice > THIRD-PARTY-NOTICES.md` writes the notice.
// Packages of the subscription extensions are listed apart: they are not part of the core.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const store = join(import.meta.dirname, "..", "node_modules", ".pnpm");
const PERMISSIVE =
  /^(MIT|ISC|Apache-2\.0|BSD-[23]-Clause|0BSD|Unlicense|BlueOak-1\.0\.0|CC0-1\.0|Python-2\.0|\(MIT OR Apache-2\.0\)|MIT OR Apache-2\.0|\(MIT AND Zlib\))$/;

function licenseOf(pkg) {
  const l = pkg.license ?? (Array.isArray(pkg.licenses) ? pkg.licenses.map((x) => x.type).join(" OR ") : undefined);
  return typeof l === "object" && l ? l.type : (l ?? "none declared");
}

const packages = new Map();
for (const entry of existsSync(store) ? readdirSync(store) : []) {
  const nm = join(store, entry, "node_modules");
  if (!existsSync(nm)) continue;
  for (const name of readdirSync(nm)) {
    const dirs = name.startsWith("@") ? readdirSync(join(nm, name)).map((n) => join(name, n)) : [name];
    for (const d of dirs) {
      const file = join(nm, d, "package.json");
      if (!existsSync(file)) continue;
      try {
        const pkg = JSON.parse(readFileSync(file, "utf8"));
        if (pkg.name && !packages.has(`${pkg.name}@${pkg.version}`))
          packages.set(`${pkg.name}@${pkg.version}`, { name: pkg.name, version: pkg.version, license: licenseOf(pkg) });
      } catch {
        /* a broken package.json: skip */
      }
    }
  }
}

const EXTENSION_ONLY = /^@anthropic-ai\/claude-agent-sdk|^@openai\/codex(-sdk)?$|^@openai\/codex-/;
const all = [...packages.values()].sort((a, b) => a.name.localeCompare(b.name));
const core = all.filter((p) => !EXTENSION_ONLY.test(p.name));
const ext = all.filter((p) => EXTENSION_ONLY.test(p.name));

if (process.argv.includes("--notice")) {
  console.log("# Third-party notices\n\nnpm packages installed with myllama, with the license each declares.\n");
  console.log("| Package | Version | License |\n|---|---|---|");
  for (const p of core) console.log(`| ${p.name} | ${p.version} | ${p.license} |`);
  console.log("\nOnly with the subscription extensions (`extensions/optional/`, added by the user at their own risk):\n");
  console.log("| Package | Version | License |\n|---|---|---|");
  for (const p of ext) console.log(`| ${p.name} | ${p.version} | ${p.license} |`);
} else {
  const by = new Map();
  for (const p of core) by.set(p.license, [...(by.get(p.license) ?? []), p.name]);
  console.log(`${core.length} packages in the core, ${ext.length} only in the subscription extensions\n`);
  for (const [l, names] of [...by].sort((a, b) => b[1].length - a[1].length))
    console.log(`${String(names.length).padStart(4)}  ${l}${PERMISSIVE.test(l) ? "" : `   ← check: ${[...new Set(names)].slice(0, 6).join(", ")}`}`);
  console.log(`\nextensions only: ${ext.map((p) => `${p.name} (${p.license})`).join(", ")}`);
}

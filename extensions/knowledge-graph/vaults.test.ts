import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { LibraryFileInfo } from "@myllama/core";
import { describe, expect, it } from "vitest";
import { GraphStore } from "./server/store.ts";
import { frontMatter, MANAGED, proposeNotes, readNotes, vaultFolder, writeNotes } from "./server/vault.ts";

describe("Obsidian vaults (M16)", () => {
  const note = (id: number, rel: string): LibraryFileInfo => ({ id, root: "/v", path: `/v/${rel}`, rel, size: 1, status: "indexed" });

  it("read notes, links, tags, aliases and typed properties without a model", () => {
    const texts: Record<number, string> = {
      1: '---\naliases: [RRF]\ntype: method\ntags:\n  - retrieval\nused-in: "[[Hybrid search]]"\n---\n# Reciprocal Rank Fusion\n\nMerges lists; see [[BM25|the BM25 note]] and #ranking.\nextends:: [[Borda count]]\n',
      2: "# Hybrid search\n\nUses [[BM25]] and [[Reciprocal Rank Fusion]].\n",
    };
    expect(frontMatter(texts[1]!).data).toMatchObject({ aliases: ["RRF"], type: ["method"], tags: ["retrieval"] });
    const s = new GraphStore(new DatabaseSync(":memory:"));
    const r = readNotes(s, [note(1, "Reciprocal Rank Fusion.md"), note(2, "notes/Hybrid search.md")], (id) => texts[id] ?? null);
    expect(r.notes).toBe(2);
    const rrf = s.findByName("RRF")!;
    expect(rrf).toMatchObject({ label: "Reciprocal Rank Fusion", type: "method" });
    const rels = s.neighbors(rrf.id).map((x) => `${x.direction} ${x.predicate} ${x.other.label}`);
    expect(rels).toEqual(
      expect.arrayContaining([
        "out links_to BM25",
        "out used_in Hybrid search",
        "out extends Borda count",
        "out tagged #retrieval",
        "out tagged #ranking",
        "in links_to Hybrid search",
      ]),
    );
    expect(s.files().map((f) => f.sha.startsWith("vault:"))).toEqual([true, true]);
    // reading again replaces what a note gave before
    texts[2] = "# Hybrid search\n\nUses [[BM25]].\n";
    readNotes(s, [note(2, "notes/Hybrid search.md")], (id) => texts[id] ?? null);
    expect(s.neighbors(rrf.id).some((x) => x.direction === "in")).toBe(false);
  });

  it("write notes back only into the chosen folder, only over its own notes, and only unchanged", () => {
    const root = mkdtempSync(join(tmpdir(), "myllama-vault-"));
    mkdirSync(join(root, ".obsidian"));
    mkdirSync(join(root, "graph"));
    writeFileSync(join(root, "graph", "BM25.md"), "# BM25\n\nmy own note\n");
    const s = new GraphStore(new DatabaseSync(":memory:"));
    const hybrid = s.resolve("hybrid search", { type: "method", description: "Keyword and vector search together." });
    const bm25 = s.resolve("BM25", { type: "method" });
    const rrf = s.resolve("Reciprocal Rank Fusion", { type: "method", aliases: ["RRF"] });
    s.relate(hybrid.id, "uses", bm25.id);
    s.mention({ kind: "entity", targetId: hybrid.id, fileId: 7, start: 0, end: 5, page: 2, quote: "x" });

    expect(() => vaultFolder(root, "../elsewhere")).toThrow(/inside the vault/);
    expect(() => vaultFolder(root, ".obsidian")).toThrow(/hidden/);
    const ps = proposeNotes(s, root, "graph", [hybrid, bm25, rrf], () => "report.pdf", new Map([[9, "Reciprocal Rank Fusion"]]));
    const by = Object.fromEntries(ps.map((p) => [p.label, p]));
    expect(by["hybrid search"]!.after).toContain(MANAGED);
    expect(by["hybrid search"]!.after).toContain("- uses [[BM25]]");
    expect(by["hybrid search"]!.after).toContain("- report.pdf, p. 2");
    expect(by.BM25!.blocked).toMatch(/didn't write/);
    expect(by["Reciprocal Rank Fusion"]!.blocked).toMatch(/already has a note/);

    const ok = writeNotes(root, "graph", [
      { path: by["hybrid search"]!.path, before: null, after: by["hybrid search"]!.after },
      { path: by.BM25!.path, before: by.BM25!.before, after: "overwritten" },
      { path: "../outside.md", before: null, after: "x" },
    ]);
    expect(ok.written).toEqual(["graph/hybrid search.md"]);
    expect(ok.skipped.map((x) => x.why)).toEqual(["a note myllama didn't write is there", "not in the chosen folder"]);
    expect(readFileSync(join(root, "graph", "BM25.md"), "utf8")).toBe("# BM25\n\nmy own note\n");
    // its own note is updated only when unchanged since the proposal
    writeFileSync(join(root, "graph", "hybrid search.md"), `${by["hybrid search"]!.after}\nmy addition\n`);
    expect(writeNotes(root, "graph", [{ path: "graph/hybrid search.md", before: by["hybrid search"]!.after, after: "new" }]).skipped[0]!.why).toMatch(
      /changed since/,
    );
  });
});

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { Graphs, LIBRARY } from "./server/graphs.ts";
import { fromCsv } from "./server/ontology.ts";
import { GraphStore } from "./server/store.ts";

describe("named graphs and snapshots (M16)", () => {
  it("keep each graph in its own file, freeze snapshots read-only, and keep the library's graph", () => {
    const dir = mkdtempSync(join(tmpdir(), "myllama-kg-"));
    const main = new DatabaseSync(":memory:");
    const g = new Graphs(main, dir, new GraphStore(main));
    expect(g.list().map((x) => [x.id, x.isDefault])).toEqual([[LIBRARY, true]]);
    const deal = g.create("Deal room 2026");
    expect(deal.id).toBe("deal-room-2026");
    expect(g.create("Deal room 2026").id).toBe("deal-room-2026-2");
    const s = g.store(deal.id);
    s.resolve("Acme GmbH", { type: "organization" });
    const v = g.addOntology("Deal terms", "csv", "terms.csv", fromCsv("name\nwarranty\n"));
    expect(v).toMatchObject({ id: "deal-terms", version: 1 });
    expect(g.addOntology("Deal terms", "csv", "terms.csv", fromCsv("name\nwarranty\nindemnity\n")).version).toBe(2);
    g.usesOntology(deal.id, { id: "deal-terms", version: 2 });
    g.usedModel(deal.id, "ollama:qwen");

    const snap = g.snapshot(deal.id, "before the call");
    expect(snap).toMatchObject({
      label: "before the call",
      ontology: { id: "deal-terms", version: 2, name: "Deal terms" },
      model: "ollama:qwen",
      stats: { entities: 1 },
    });
    // the graph goes on changing; the snapshot doesn't, and can't be written
    s.resolve("Beta AG", { type: "organization" });
    const frozen = g.store(deal.id, snap.id);
    expect(frozen.stats().entities).toBe(1);
    expect(() => frozen.resolve("Gamma", {})).toThrow();
    // the library's graph snapshots too, from myllama's own database
    g.store(LIBRARY).resolve("BM25", {});
    expect(g.store(LIBRARY, g.snapshot(LIBRARY).id).findByName("bm25")).not.toBeNull();

    g.setDefault(deal.id);
    expect(g.defaultId()).toBe(deal.id);
    g.remove(deal.id);
    expect(g.defaultId()).toBe(LIBRARY);
    expect(() => g.remove(LIBRARY)).toThrow(/can't be deleted/);
    g.closeAll();
  });
});

import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { AgentMemory, ftsQuery, isoDate, typedValue } from "./server/store.ts";
import { memoryTools } from "./server/index.ts";

const chatA = { projectId: "trip", conversationId: "c1" };
const chatB = { projectId: null, conversationId: "c2" };
const fresh = () => new AgentMemory(new DatabaseSync(":memory:"));

describe("agent memory store", () => {
  it("resolves entities by alias across chats, and keeps scopes apart", () => {
    const m = fresh();
    const g = m.resolve("Gregor", chatA, { type: "person", aliases: ["the user"] });
    expect(m.resolve("gregor", chatB).id).toBe(g.id);
    expect(m.find("THE USER", chatB)?.id).toBe(g.id);
    const local = m.resolve("Hotel Adlon", chatA, { type: "place", scope: "project" });
    expect(local.scope).toBe("project");
    expect(m.find("Hotel Adlon", chatB)).toBeNull();
    // a project write from a chat without a project lands in the user's memory
    expect(m.resolve("Lisbon", chatB, { scope: "project" }).scope).toBe("user");
  });

  it("memorizes once, links what it is about, supersedes corrections", () => {
    const m = fresh();
    const a = m.memorize({ text: "Gregor prefers trains over planes", about: ["Gregor"], kind: "preference", validFrom: "2020-01-01" }, chatA);
    expect(a.added).toBe(true);
    expect(m.memorize({ text: "gregor prefers trains over planes" }, chatA).added).toBe(false);
    const b = m.memorize({ text: "Gregor prefers night trains", about: ["Gregor"], replaces: a.item.id }, chatA);
    expect(m.item(a.item.id)?.status).toBe("superseded");
    expect(m.item(a.item.id)?.supersededBy).toBe(b.item.id);
    const g = m.find("Gregor", chatA)!;
    expect(m.itemsAbout(g.id, chatA).map((i) => i.text)).toEqual(["Gregor prefers night trains"]);
    expect(m.recall("trains", chatA).items.map((i) => i.text)).toEqual(["Gregor prefers night trains"]);
    // as of before the correction, the old one was true
    const before = "2021-01-01T00:00:00.000Z";
    expect(m.recall("trains", chatA, { asOf: before }).items.map((i) => i.id)).toEqual([a.item.id]);
  });

  it("keeps relation and attribute history", () => {
    const m = fresh();
    m.relate({ src: "Gregor", rel: "Works At", dst: "Acme", dstType: "org", single: true, validFrom: "2024-01-01" }, chatB);
    const r = m.relate({ src: "Gregor", rel: "works_at", dst: "Initech", dstType: "org", single: true, validFrom: "2026-02-01" }, chatB);
    expect(r.closed).toBe(1);
    expect(m.query({ entity: "Gregor" }, chatB).text).toContain("works_at → Initech");
    expect(m.query({ entity: "Gregor", asOf: "2025-06-01" }, chatB).text).toContain("works_at → Acme");
    expect(m.query({ rel: "works_at", target: "Acme", asOf: "2025-06-01" }, chatB).rows).toHaveLength(1);
    expect(m.query({ rel: "works_at", target: "Acme" }, chatB).rows).toHaveLength(0);

    m.setAttr({ entity: "Acme contract", entityType: "contract", key: "end date", value: "2026-12-31", validFrom: "2025-01-01" }, chatB);
    m.setAttr({ entity: "Globex contract", entityType: "contract", key: "end_date", value: "2028-06-30" }, chatB);
    const ch = m.setAttr({ entity: "Acme contract", key: "end_date", value: "2027-03-31" }, chatB);
    expect(ch.previous).toBe("2026-12-31");
    const soon = m.query({ type: "contract", attr: "end_date", op: "lt", value: "2028-01-01" }, chatB);
    expect(soon.text).toContain("Acme contract");
    expect(soon.text).toContain("2027-03-31");
    expect(soon.text).not.toContain("Globex");
    expect(m.query({ entity: "Acme contract", asOf: "2025-06-01" }, chatB).text).toContain("end_date: 2026-12-31");
    m.setAttr({ entity: "Trip", key: "budget", value: "2,000 EUR" }, chatB);
    expect(m.query({ attr: "budget", op: "ge", value: "1500" }, chatB).rows).toHaveLength(1);
  });

  it("forgets by archiving, closing what hangs on it", () => {
    const m = fresh();
    const r = m.relate({ src: "myllama", rel: "depends_on", dst: "Ollama" }, chatB);
    expect(m.forget(r.edge.dst, chatB)).toBe("Ollama");
    expect(m.find("Ollama", chatB)).toBeNull();
    expect(m.query({ entity: "myllama" }, chatB).text).not.toContain("Ollama");
    expect(m.forget("i_00000000", chatB)).toBeNull();
  });

  it("builds a card within budget from what the message names", () => {
    const m = fresh();
    m.relate({ src: "myllama", srcType: "project", rel: "depends_on", dst: "Ollama" }, chatB);
    m.memorize({ text: "myllama keeps extensions as packages so the core stays small", about: ["myllama"], kind: "decision" }, chatB);
    for (let i = 0; i < 500; i++) m.memorize({ text: `Unrelated note number ${i} about gardening tomatoes`, about: [`Plant ${i % 200}`] }, chatB);
    const card = m.card("What does myllama depend on?", chatB, 400)!;
    expect(card.text).toContain("myllama (project)");
    expect(card.text).toContain("depends_on → Ollama");
    expect(card.text).toContain("extensions as packages");
    expect(card.text).not.toContain("gardening");
    const big = m.card("tomatoes gardening", chatB, 1500)!;
    expect(big.items.reduce((s, i) => s + i.tokens, 0)).toBeLessThanOrEqual(1500);
    expect(m.card("", chatB)).toBeNull();
    expect(m.card("quantum chromodynamics", chatB)).toBeNull();
  });

  it("parses dates, typed values and search words", () => {
    expect(isoDate("2026-03")).toBe("2026-03-01T00:00:00.000Z");
    expect(isoDate("soon")).toBeNull();
    expect(typedValue("2026-12-31").type).toBe("date");
    expect(typedValue("€2,000")).toEqual({ type: "money", num: 2000 });
    expect(typedValue("42").type).toBe("number");
    expect(typedValue("blue")).toEqual({ type: "text", num: null });
    expect(ftsQuery("What is the budget?")).toBe('"budget"*');
    expect(ftsQuery("a an")).toBeNull();
  });
});

describe("agent memory tools", () => {
  it("run through the backend and report what they did", async () => {
    const m = fresh();
    const tools = Object.fromEntries(memoryTools(() => m, () => true).map((t) => [t.def.name, t]));
    expect(Object.keys(tools).sort()).toEqual(["forget", "memorize", "query_memory", "recall", "relate", "set_attr"]);
    const tc = { projectId: null, conversationId: "c9" } as never;
    expect((await tools.memorize!.run({ text: "Prefers metric units", about: ["the user"] }, tc)).content).toMatch(/^Saved \[i_/);
    expect((await tools.set_attr!.run({ entity: "Acme contract", key: "end_date", value: "2026-12-31" }, tc)).summary).toBe("Acme contract: end_date = 2026-12-31");
    expect((await tools.query_memory!.run({ attr: "end_date", op: "lt", value: "2027-01-01" }, tc)).content).toContain("Acme contract");
    expect((await tools.recall!.run({ query: "metric" }, tc)).content).toContain("Prefers metric units");
    expect((await tools.query_memory!.run({}, tc)).isError).toBe(true);
    const offTools = memoryTools(() => m, () => false);
    expect(offTools[0]!.unavailable?.()).toMatch(/turned off/);
  });
});

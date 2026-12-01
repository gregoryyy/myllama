import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { QuestionTree } from "./server/tree.ts";

describe("the question tree (M17)", () => {
  it("keeps questions nested and ordered, moves and deletes them, and records runs and the report", () => {
    const t = new QuestionTree(new DatabaseSync(":memory:"));
    const root = t.add("deal", { question: "Is the Acme deal safe?" });
    const a = t.add("deal", { question: "What does the clause allow?", parentId: root.id });
    const b = t.add("deal", { question: "Who advises whom?", parentId: root.id, notes: "  look at overview.md " });
    const c = t.add("deal", { question: "Which penalties apply?", parentId: root.id, suggested: true });
    t.add("other", { question: "Elsewhere" });
    const order = () => t.list("deal").map((q) => q.question);
    expect(order()).toEqual(["Is the Acme deal safe?", "What does the clause allow?", "Who advises whom?", "Which penalties apply?"]);
    expect(t.get(b.id)).toMatchObject({ notes: "look at overview.md", suggested: false });
    expect(t.get(c.id)!.suggested).toBe(true);
    expect(() => t.add("other", { question: "x", parentId: root.id })).toThrow(/no such parent/);

    t.move(c.id, "up");
    t.move(c.id, "up");
    expect(order().slice(1)).toEqual(["Which penalties apply?", "What does the clause allow?", "Who advises whom?"]);
    t.move(b.id, "in");
    expect(t.get(b.id)!.parentId).toBe(a.id);
    expect(t.path(b.id).map((q) => q.question)).toEqual(["Is the Acme deal safe?", "What does the clause allow?"]);
    t.move(b.id, "out");
    expect(t.get(b.id)!.parentId).toBe(root.id);
    expect(order()).toEqual(["Is the Acme deal safe?", "Which penalties apply?", "What does the clause allow?", "Who advises whom?"]);
    t.move(root.id, "out"); // at the top already: nothing happens
    expect(t.get(root.id)!.parentId).toBeNull();

    t.update(c.id, { suggested: false, budget: { maxMinutes: 5 }, modelRef: "ollama:llama3.1:8b" });
    expect(t.get(c.id)).toMatchObject({ suggested: false, budget: { maxMinutes: 5 }, modelRef: "ollama:llama3.1:8b" });
    t.update(c.id, { budget: {} });
    expect(t.get(c.id)!.budget).toBeNull();
    expect(t.setRun(a.id, "conv1", "node1")).toMatchObject({ conversationId: "conv1", nodeId: "node1" });

    expect(t.report("deal")).toBeNull();
    t.setReport("deal", { status: "writing", modelRef: "m" });
    expect(t.setReport("deal", { status: "done", documentId: "doc1" })).toMatchObject({ status: "done", documentId: "doc1", modelRef: "m" });

    expect(t.remove(root.id)).toBe(4);
    expect(order()).toEqual([]);
    expect(t.list("other")).toHaveLength(1);
  });
});

import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { AgentMemory } from "./server/store.ts";

describe("memory across projects (M45)", () => {
  it("a project sees the memory of the projects it reads, and changes only its own", () => {
    const m = new AgentMemory(new DatabaseSync(":memory:"));
    const work = { projectId: "work", conversationId: "c-work" };
    const atlas = { projectId: "atlas", conversationId: "c-atlas" };
    const hobby = { projectId: "hobby", conversationId: "c-hobby" };
    m.memorize({ text: "The Atlas launch is on 15 January", scope: "project", about: ["Atlas"] }, atlas);
    m.memorize({ text: "Work reviews are on Fridays", scope: "project" }, work);
    m.memorize({ text: "The climbing gym closes at 22:00", scope: "project" }, hobby);
    m.memorize({ text: "The user prefers short answers", scope: "user" }, hobby);

    const me = { projectId: "me", conversationId: "c-me", reads: ["work", "atlas"] };
    const seen = m.recall("Atlas launch Work reviews climbing gym short answers", me, { limit: 20 }).items.map((i) => i.text);
    expect(seen).toEqual(expect.arrayContaining(["The Atlas launch is on 15 January", "Work reviews are on Fridays", "The user prefers short answers"]));
    expect(seen).not.toContain("The climbing gym closes at 22:00");
    expect(m.card("When is the Atlas launch?", me, 800)?.text).toContain("The Atlas launch is on 15 January");

    // read-only: the reading project can't forget another project's memory, and its own writes stay its own
    const launch = m.recall("Atlas launch", atlas).items[0]!;
    expect(m.forget(launch.id, me)).toBeNull();
    expect(m.item(launch.id)!.status).toBe("active");
    m.memorize({ text: "Lunch with Anna on Tuesday", scope: "project" }, me);
    expect(m.recall("Lunch with Anna", work).items).toEqual([]);
    // without reads, nothing changes
    expect(m.recall("Atlas launch", { projectId: "me", conversationId: "c-me" }).items).toEqual([]);
  });
});

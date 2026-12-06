import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { aboutIn, graphPart, namedIn } from "./server/context.ts";
import { GraphStore } from "./server/store.ts";

describe("the graph for the assistant (M45)", () => {
  it("finds what a question is about by its words too, not only by name", () => {
    const s = new GraphStore(new DatabaseSync(":memory:"));
    s.resolve("Atlas", { type: "project", description: "The new billing system, launching in January" });
    s.resolve("Anna Muller", { type: "person", description: "Leads the billing team" });
    s.resolve("Climbing gym", { type: "place", description: "Open until 22:00" });
    const q = "Who leads the team behind the billing launch?";
    expect(namedIn(s, q)).toEqual([]);
    expect(
      aboutIn(s, q)
        .map((e) => e.label)
        .sort(),
    ).toEqual(["Anna Muller", "Atlas"]);
    // what it names comes first
    expect(aboutIn(s, "Is Atlas about billing?")[0]!.label).toBe("Atlas");
    // a question of small words finds nothing extra
    expect(aboutIn(s, "What is it?")).toEqual([]);
  });

  it("writes a part without its heading, for a project another one reads", () => {
    const s = new GraphStore(new DatabaseSync(":memory:"));
    const e = s.resolve("Atlas", { type: "project", description: "The billing system" });
    const part = graphPart(s, [e], () => "plan.md", 800, false)!;
    expect(part.text).toBe("- **Atlas** (project): The billing system.");
    expect(graphPart(s, [e], () => "plan.md")!.text).toMatch(/^# From the knowledge graph/);
    // with quotes (the assistant), what the place says comes along
    s.mention({ kind: "entity", targetId: e.id, fileId: 1, start: 0, end: 10, page: null, quote: "Its budget is 120,000 EUR." });
    expect(graphPart(s, [e], () => "plan.md", 800, false, true)!.text).toContain("Found in plan.md: “Its budget is 120,000 EUR.” [[g1]].");
    expect(graphPart(s, [e], () => "plan.md", 800, false)!.text).toContain("Found in plan.md [[g1]].");
  });
});

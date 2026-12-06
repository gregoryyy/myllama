import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mergeFacts, withheldNote } from "./facts.ts";
import { Projects } from "./projects.ts";

describe("project reads and the assistant switch (M45)", () => {
  it("reads other projects in a hierarchy, without itself, loops or missing ones", () => {
    const projects = new Projects(join(mkdtempSync(join(tmpdir(), "myllama-m45-")), "projects"));
    const me = projects.create({ name: "Me" }).id;
    const work = projects.create({ name: "Work" }).id;
    const atlas = projects.create({ name: "Atlas" }).id;
    projects.create({ name: "Hobby" });
    projects.update(me, { reads: [work, me] });
    projects.update(work, { reads: [atlas] });
    projects.update(atlas, { reads: [me] });
    expect(projects.get(me).reads).toEqual([work]);
    expect(projects.reads(me)).toEqual([work, atlas]);
    expect(projects.reads(atlas)).toEqual([me, work]);
    expect(() => projects.update(me, { reads: ["nope"] })).toThrow(/no project nope/);
    projects.update(me, { reads: null });
    expect(projects.reads(me)).toEqual([]);
  });

  it("turns assistant mode on, and allowing online models turns masking on", () => {
    const dir = join(mkdtempSync(join(tmpdir(), "myllama-m45-")), "projects");
    const projects = new Projects(dir);
    const id = projects.create({ name: "Life" }).id;
    expect(projects.get(id).assistant).toBeUndefined();
    projects.update(id, { assistant: { on: true, online: false } });
    expect(projects.get(id)).toMatchObject({ assistant: { on: true, online: false }, pseudonymize: false, mask: false });
    // the sidebar lists it under Assistants; there may be several
    const other = projects.create({ name: "Health" }).id;
    projects.update(other, { assistant: { on: true, online: false } });
    projects.create({ name: "Garden" });
    expect(projects.list().map((p) => [p.name, p.kind ?? null])).toEqual([
      ["Garden", null],
      ["Health", "assistant"],
      ["Life", "assistant"],
    ]);
    projects.update(id, { assistant: { on: true, online: true } });
    expect(projects.get(id)).toMatchObject({ assistant: { on: true, online: true }, pseudonymize: true, mask: true });
    projects.update(id, { assistant: null });
    expect(projects.get(id).assistant).toBeUndefined();
    expect(readFileSync(join(dir, id, "project.yaml"), "utf8")).not.toContain("assistant");
  });
});

describe("facts for a turn (M45)", () => {
  const graph = {
    text: "# From the knowledge graph\n\n- **Atlas** (project). Found in plan.md [[g1]].",
    items: [{ label: "Atlas", tokens: 10 }],
    sources: [{ title: "plan.md", url: "#", snippet: "" }],
    entities: ["Atlas"],
  };
  const cal = {
    title: "Calendar (me)",
    text: "- Fri: Dentist [[g1]]\n- Sat: Market [[g2]]",
    items: [{ label: "me calendar", tokens: 8 }],
    sources: [
      { title: "Dentist", url: "#c", snippet: "" },
      { title: "Market", url: "#c", snippet: "" },
    ],
    local: true,
  };
  const work = {
    title: 'Knowledge graph of the project "Work"',
    text: "- **Anna** (person) [[g1]].",
    items: [{ label: "Anna", tokens: 5 }],
    sources: [{ title: "team.md", url: "#", snippet: "" }],
    entities: ["Anna"],
  };

  it("adds the facts after the graph part, numbering their sources on", () => {
    const r = mergeFacts(graph, [cal, work], false);
    expect(r.withheld).toEqual([]);
    expect(r.graph!.text).toContain(
      'Found in plan.md [[g1]].\n\n## Calendar (me)\n\n- Fri: Dentist [[g2]]\n- Sat: Market [[g3]]\n\n## Knowledge graph of the project "Work"\n\n- **Anna** (person) [[g4]].',
    );
    expect(r.graph!.sources!.map((s) => s.title)).toEqual(["plan.md", "Dentist", "Market", "team.md"]);
    expect(r.graph!.entities).toEqual(["Atlas", "Anna"]);
    expect(graph.sources).toHaveLength(1);
  });

  it("leaves facts kept on this Mac out for an online model, and names them", () => {
    const r = mergeFacts(null, [cal, work], true);
    expect(r.withheld).toEqual(["Calendar (me)"]);
    expect(r.graph!.text).toMatch(/^# Facts/);
    expect(r.graph!.text).toContain("[[g1]]");
    expect(r.graph!.text).not.toContain("Dentist");
    expect(mergeFacts(null, [], true)).toEqual({ graph: null, withheld: [] });
    expect(withheldNote("Rules.", ["Calendar (me)"])).toBe(
      "Rules.\n\nKept from you because you run online (they stay on the user's Mac): Calendar (me). If the question needs them, say so, and that a local model can answer it; don't say they hold nothing.",
    );
    expect(withheldNote(null, [])).toBeNull();
  });
});

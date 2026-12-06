import { describe, expect, it } from "vitest";
import { combineFindings, parseSuggestions, reportBody, suggestPrompt, synthesisPrompt } from "./workspace.ts";

describe("the research workspace (M17)", () => {
  it("asks for sub-questions before a run and follow-ups after it", () => {
    const before = suggestPrompt({ question: "Is the Acme deal safe?" }, { path: [], existing: ["Who are the parties?"], max: 5, graph: ["Acme Corp"] });
    expect(before).toContain("Suggest up to 5 sub-questions");
    expect(before).toContain("- Who are the parties?");
    expect(before).toContain("knowledge graph knows that it touches: Acme Corp.");
    const after = suggestPrompt(
      { question: "What does the clause allow?", answer: "Northwind may end it within 90 days." },
      { path: ["Is the Acme deal safe?"], existing: [], max: 3 },
    );
    expect(after).toContain("Suggest up to 3 follow-up questions");
    expect(after).toContain("found (short answer):\nNorthwind may end it within 90 days.");
    expect(after).toContain("The question sits under:\n- Is the Acme deal safe?");
  });

  it("reads suggestions from JSON or a list, without repeats or what exists", () => {
    expect(
      parseSuggestions(
        '```json\n{"questions":["Who advises Beta Holding?","who advises beta holding?","short","What is the notice period?"]}\n```',
        ["What is the notice period"],
        5,
      ),
    ).toEqual(["Who advises Beta Holding?"]);
    expect(parseSuggestions("Here you go:\n1. What penalties apply to late delivery?\n- Who signed the agreement?\nnot a question", [], 1)).toEqual([
      "What penalties apply to late delivery?",
    ]);
    expect(parseSuggestions('[{"question":"What changed in 2025?"}]', [], 5)).toEqual(["What changed in 2025?"]);
  });

  it("merges the answered questions' reports with one numbered source list", () => {
    const a = { title: "contract.pdf", url: "/library/f/2", snippet: "" };
    const b = { title: "news", url: "https://news", snippet: "" };
    const c = { title: "unused", url: "https://unused", snippet: "" };
    expect(reportBody("# Title\n\nShort answer [1].\n\n## Details\nMore [2].\n\n## Sources\n\n1. [x](y)\n")).toBe("Short answer [1].\n\n## Details\nMore [2].");
    const { notes, sources } = combineFindings([
      { question: "What does the clause allow?", depth: 0, text: "Northwind may end it [2].\n\n## Details\nWithin 90 days [2][1].", sources: [b, a] },
      { question: "Who advises whom?", depth: 1, text: "Dunmore advises Beta [1]. Unknown [3].", sources: [a, c] },
    ]);
    expect(sources.map((s) => s.url)).toEqual(["/library/f/2", "https://news"]);
    expect(notes).toBe(
      "## What does the clause allow?\n\nNorthwind may end it [1].\n\n### Details\nWithin 90 days [1][2].\n\n### Who advises whom?\n\nDunmore advises Beta [1]. Unknown.",
    );
    const m = synthesisPrompt({ title: "Acme deal", notes, sources, system: "Be brief.", open: ["Is the deal safe?"] });
    expect(m[0]!.content).toContain("Be brief.");
    expect(m[1]!.content).toContain("[2] news — https://news");
    expect(m[1]!.content).toContain("no findings yet:\n- Is the deal safe?");
  });
});

describe("claims (M17)", () => {
  it("splits a report into cited sentences with their sources", async () => {
    const { claimsOf } = await import("./workspace.ts");
    const a = { title: "contract.pdf", url: "/library/f/2", snippet: "" };
    const b = { title: "news", url: "https://news", snippet: "" };
    const text = [
      "Northwind may end the agreement within 90 days [1]. The sale is a change of control [1][2]. Nobody knows more.",
      "",
      "## Details",
      "- **Acme Corp** must deliver 4,000 units a month [2].",
      "- A cited sentence with a source that isn't listed [9].",
      "Short [1].",
    ].join("\n");
    expect(claimsOf(text, [a, b])).toEqual([
      { text: "Northwind may end the agreement within 90 days.", sources: [a] },
      { text: "The sale is a change of control.", sources: [a, b] },
      { text: "Acme Corp must deliver 4,000 units a month.", sources: [b] },
    ]);
  });
});

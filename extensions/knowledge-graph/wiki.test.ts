import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { GraphStore } from "./server/store.ts";
import { excerptKey, excerptsOf } from "./server/wiki.ts";
import { addToPage, newPage, parseParagraphs, wholeSentences, wikiPrompt, type Excerpt } from "./server/wikiText.ts";

const ex = (n: number): Excerpt => ({ title: `file${n}.md`, url: `/library/f/${n}`, quote: `quote ${n}` });
const keller = { label: "Tomas Keller", type: "person", aliases: [], description: null };

describe("the wiki's pages (M44)", () => {
  it("go to entities found in at least two sources, most mentioned first", () => {
    const store = new GraphStore(new DatabaseSync(":memory:"));
    const a = store.resolve("Nordlicht Design", { type: "organization" });
    const b = store.resolve("Lena Brandt", { type: "person" });
    const c = store.resolve("Zurich", { type: "place" });
    const m = (id: string, file: number, q: string) =>
      store.mention({ kind: "entity", targetId: id, fileId: file, start: q.length, end: q.length + 1, page: null, quote: q });
    m(a.id, 1, "Nordlicht Design, a studio");
    m(a.id, 2, "founded Nordlicht Design");
    m(a.id, 2, "Nordlicht Design lights");
    m(b.id, 1, "Lena Brandt leads");
    m(b.id, -1, "the user met Lena Brandt");
    m(c.id, 1, "in Zurich");
    m(c.id, 1, "Zurich again");
    expect(store.important(25, 2).map((e) => e.label)).toEqual(["Nordlicht Design", "Lena Brandt"]);
    expect(store.important(1, 2).map((e) => e.label)).toEqual(["Nordlicht Design"]);
    // the same text from the same source is one excerpt, whatever its id or spacing
    const rel = store.relate(b.id, "works_at", a.id)!;
    store.mention({ kind: "relation", targetId: rel.id, fileId: 1, start: 0, end: 1, page: null, quote: "Lena Brandt  leads" });
    expect(excerptsOf(store, b.id).map((x) => x.quote.replace(/\s+/g, " "))).toEqual(["the user met Lena Brandt", "Lena Brandt leads"]);
    // two windows on one passage of a source are one excerpt (the longer one)
    m(b.id, 3, "…led by Lena Brandt, a lighting designer who works for the studio Nordlicht Design in Zurich. Nordlicht…");
    m(b.id, 3, "…Lena Brandt, a lighting designer who works for the studio Nordlicht Design in Zurich. Nordlicht Design was founded in 2019…");
    m(b.id, 3, "Lena Brandt opened the festival in May.");
    expect(
      excerptsOf(store, b.id)
        .filter((x) => x.fileId === 3)
        .map((x) => x.quote.slice(0, 12)),
    ).toEqual(["Lena Brandt ", "…Lena Brandt"]);
    expect(excerptKey({ fileId: 1, quote: "a  b" })).toBe(excerptKey({ fileId: 1, quote: " a b" }));
  });

  it("ask for new paragraphs only, with the page so far", () => {
    const first = wikiPrompt(keller, null, [ex(1)], ["Tomas Keller founded Nordlicht Design"]);
    expect(first).toContain("doesn't exist yet");
    expect(first).toContain("[1] (file1.md) quote 1");
    const next = wikiPrompt(keller, "# Tomas Keller\n\nHe founded a studio.[^1]", [ex(2)], []);
    expect(next).toContain("never repeat or reword");
    expect(next).toContain("He founded a studio.");
  });

  it("cut excerpts to whole sentences, else whole words", () => {
    expect(wholeSentences("…h, under the guidance. Nordlicht Design was founded in 2019. The project is funded by the Elb…")).toBe(
      "Nordlicht Design was founded in 2019.",
    );
    expect(wholeSentences("…randt, a lighting designer who works for the studio Nordlicht Design in Zuri…")).toBe(
      "a lighting designer who works for the studio Nordlicht Design in …",
    );
    expect(wholeSentences("Lena Brandt leads it.")).toBe("Lena Brandt leads it.");
    expect(wholeSentences("# Nordlicht wins Oslo Nordlicht Design, the **Zurich** studio, won.")).toBe(
      "Nordlicht wins Oslo Nordlicht Design, the Zurich studio, won.",
    );
  });

  it("keep only paragraphs that cite an excerpt", () => {
    const reply =
      'Sure: {"paragraphs":[{"section":"Overview","text":"He founded Nordlicht Design in 2019. [1]"},{"section":"Work","text":"## He designs lamps [2][9]"},{"section":"","text":"No source here."},{"section":"x","text":"Only a wrong one [7]"}]}';
    expect(parseParagraphs(reply, 2)).toEqual([
      { section: "", text: "He founded Nordlicht Design in 2019. [1]" },
      { section: "Work", text: "He designs lamps [2][9]" },
    ]);
    expect(parseParagraphs("no json", 2)).toEqual([]);
  });

  it("write a new page with footnotes to the sources", () => {
    const page = newPage(
      keller,
      [
        { section: "", text: "He founded Nordlicht Design. [2]" },
        { section: "Work", text: "He designs lamps [1][2]." },
      ],
      [ex(1), ex(2)],
    );
    expect(page).toBe(
      [
        "# Tomas Keller",
        "",
        "*person*",
        "",
        "He founded Nordlicht Design.[^1]",
        "",
        "## Work",
        "",
        "He designs lamps[^2][^1].",
        "",
        "[^1]: [file2.md](/library/f/2) “quote 2”",
        "[^2]: [file1.md](/library/f/1) “quote 1”",
        "",
      ].join("\n"),
    );
  });

  it("add to a page without changing a line of it (your edits stay)", () => {
    const mine = [
      "# Tomas Keller",
      "",
      "*person*",
      "",
      "He founded Nordlicht Design.[^1] I met him in Basel.",
      "",
      "## Work",
      "",
      "He designs lamps.[^2]",
      "",
      "## My notes",
      "",
      "Call him in spring.",
      "",
      "[^1]: [file2.md](/library/f/2) “quote 2”",
      "[^2]: [file1.md](/library/f/1) “quote 1”",
      "",
    ].join("\n");
    const out = addToPage(
      mine,
      [
        { section: "work", text: "He lit the Hamburg harbour. [1]" },
        { section: "", text: "He was born in Zurich. [2]" },
        { section: "Funding", text: "The Elbe Culture Fund pays. [1]" },
      ],
      [ex(3), ex(4)],
    );
    // every line of the page is still there, in order
    const lines = out.split("\n");
    let at = 0;
    for (const l of mine.trimEnd().split("\n")) {
      at = lines.indexOf(l, at);
      expect(at).toBeGreaterThanOrEqual(0);
    }
    expect(out).toContain("He designs lamps.[^2]\n\nHe lit the Hamburg harbour.[^3]\n\n## My notes");
    expect(out).toContain("I met him in Basel.\n\nHe was born in Zurich.[^4]\n\n## Work");
    expect(out).toContain("Call him in spring.\n\n## Funding\n\nThe Elbe Culture Fund pays.[^3]\n\n[^1]:");
    expect(out.trimEnd().endsWith("[^3]: [file3.md](/library/f/3) “quote 3”\n[^4]: [file4.md](/library/f/4) “quote 4”")).toBe(true);
  });
});

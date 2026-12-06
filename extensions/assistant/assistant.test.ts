import { describe, expect, it } from "vitest";
import type { ContentPart } from "@myllama/core";
import { checkAnswer, sentencesOf, strictInstructions } from "./server/check.ts";
import { reportFor, sendRule } from "./server/index.ts";

const SOURCES = [
  { title: "Some web page", url: "https://example.test", snippet: "" },
  { title: "notes.md", url: "#", snippet: "" },
  { title: "me calendar: Dentist, Fri, 4 Dec 2026", url: "#calendar", snippet: "" },
];
const FACTS = { first: 2, last: 3 };

describe("the assistant's check (M45)", () => {
  it("splits an answer into sentences, keeping a citation after a full stop with its sentence", () => {
    expect(sentencesOf("## Tomorrow\n\n- **Dentist** at 10:00 in Lyon. [3]\n- Then nothing else is planned for the day [2].\n\n```\ncode. here\n```")).toEqual([
      "Tomorrow",
      "Dentist at 10:00 in Lyon [3].",
      "Then nothing else is planned for the day [2].",
    ]);
  });

  it("counts what cites the user's facts, the web, memory, or nothing", () => {
    const text = [
      "You see the dentist tomorrow at 10:00 in Lyon [3].",
      "Anna works on the Atlas project (memory).",
      "Lyon is the third largest city of France [1].",
      "You should probably leave by half past nine.",
      "Here is what I found:",
      "Is there anything else?",
    ].join(" ");
    const r = checkAnswer(text, { sources: SOURCES, facts: FACTS, entities: ["Lyon", "Atlas", "Paris"] });
    expect(r).toMatchObject({ sentences: 4, web: 1, declined: false, unbacked: ["You should probably leave by half past nine."] });
    expect(r.used).toEqual({ entities: ["Lyon", "Atlas"], sources: [{ n: 3, title: "me calendar: Dentist, Fri, 4 Dec 2026" }], memory: true });
    // a number past the sources isn't a citation
    expect(checkAnswer("The meeting is on Friday morning [9].", { sources: SOURCES, facts: FACTS }).unbacked).toHaveLength(1);
  });

  it("doesn't count offers or what the facts lack as claims, and reads [memory] and accents", () => {
    const text = [
      "Anna Müller wants written updates every Monday [memory].",
      "There's no budget figure recorded anywhere I can see.",
      "What's missing is any record of a Rome trip.",
      "If you have the figure, tell me and I can save it.",
    ].join(" ");
    const r = checkAnswer(text, { sources: SOURCES, facts: FACTS, entities: ["Anna Muller"] });
    expect(r).toMatchObject({ sentences: 1, unbacked: [], used: { entities: ["Anna Muller"], memory: true } });
    expect(checkAnswer("There's no meeting on Sunday, 6 December [3].", { sources: SOURCES, facts: FACTS })).toMatchObject({ sentences: 1, unbacked: [] });
    expect(checkAnswer("I can't see your calendar from here. A local model would be able to check that.", { sources: SOURCES, facts: FACTS })).toMatchObject({
      declined: true,
      sentences: 0,
    });
  });

  it("knows an answer that says the facts don't answer", () => {
    const r = checkAnswer("I can't answer that from your facts: nothing in your calendar mentions a flight.", { sources: SOURCES, facts: FACTS });
    expect(r).toMatchObject({ declined: true, sentences: 0, unbacked: [] });
  });

  it("keeps assistant chats on local models unless the project allows online ones, then masked", () => {
    const p = { assistant: { on: true, online: false }, pseudonymize: false, mask: false };
    expect(sendRule(p, {}, "local")).toBeNull();
    expect(sendRule(p, {}, "api")).toMatch(/local models only/);
    const online = { assistant: { on: true, online: true }, pseudonymize: true, mask: true };
    expect(sendRule(online, {}, "api")).toBeNull();
    expect(sendRule(online, { mask: false }, "subscription")).toMatch(/turn Mask on/);
    expect(sendRule({ assistant: null, pseudonymize: false, mask: false }, {}, "api")).toBeNull();
    expect(sendRule(null, {}, "api")).toBeNull();
  });

  it("reports what an answer used and what left this Mac", () => {
    const parts: ContentPart[] = [{ type: "sources", query: "", results: SOURCES }];
    const local = reportFor(
      { text: "The dentist is tomorrow at 10:00 [3].", parts, params: { facts: FACTS, graph: ["Dentist"] } },
      { ref: "ollama:qwen3.8:27b-mlx", provider: "ollama", local: true },
    );
    expect(local).toMatchObject({
      model: { ref: "ollama:qwen3.8:27b-mlx", local: true },
      sent: null,
      withheld: [],
      sentences: 1,
      unbacked: [],
      used: { entities: ["Dentist"] },
    });
    const online = reportFor(
      { text: "Nothing is planned.", parts: [], params: { withheld: ["Calendar (me)"], privacy: { names: true, mask: true } } },
      { ref: "anthropic:claude-sonnet-5-5", provider: "anthropic", local: false },
    );
    expect(online).toMatchObject({ sent: { provider: "anthropic", masked: { names: true, identifiers: true } }, withheld: ["Calendar (me)"] });
  });

  it("tells the model the day and to cite or decline", () => {
    const s = strictInstructions(new Date(2026, 11, 3));
    expect(s).toContain("Today is Thursday, 3 December 2026.");
    expect(s).toContain("I can't answer that from your facts");
  });
});

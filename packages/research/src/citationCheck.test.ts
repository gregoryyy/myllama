import { describe, expect, it } from "vitest";
import type { ChatEvent, ChatMessage, WebSource } from "@myllama/core";
import { checkCitationClaims, parseVerdicts, verdictBySource, type CheckDeps } from "./citationCheck.ts";

const PAGE_A =
  "Paris is the capital and most populous city of France. " +
  "As of January 2023 the city had an estimated population of 2,102,650 residents. " +
  "The Seine river flows through the city. ".repeat(3);
const PAGE_B = "The Eiffel Tower was completed in 1889 for the World's Fair. ".repeat(6);

const sources: WebSource[] = [
  { title: "Paris – Wikipedia", url: "https://a.example/paris", snippet: "Paris is the capital of France." },
  { title: "Eiffel Tower", url: "https://b.example/eiffel", snippet: "Completed in 1889." },
  { title: "Blocked", url: "https://c.example/blocked", snippet: "Paris has 3 million people (snippet)." },
];

async function* reply(text: string): AsyncGenerator<ChatEvent> {
  yield { type: "text_delta", text };
  yield { type: "usage", usage: { inputTokens: 100, outputTokens: 20 } };
  yield { type: "done", stopReason: "end" };
}

function deps(answers: Record<string, string>, seen: ChatMessage[][] = []): CheckDeps {
  return {
    llm: (req) => {
      seen.push(req.messages);
      const src = Object.keys(answers).find((k) => req.messages.at(-1)!.content.includes(k))!;
      return reply(answers[src]!);
    },
    fetchPage: async (url) => {
      if (url.includes("a.example")) return { text: PAGE_A };
      if (url.includes("b.example")) return { text: PAGE_B };
      throw new Error("HTTP 403");
    },
  };
}

const answer =
  "Paris is the capital of France [1]. Its population is about 2.1 million [1][3]. " +
  "The Eiffel Tower opened in 1900 [2].";

describe("checkCitationClaims", () => {
  it("checks each source's claims and keeps quotes only when they are in the source", async () => {
    const seen: ChatMessage[][] = [];
    const result = await checkCitationClaims(
      answer,
      sources,
      deps(
        {
          "a.example": JSON.stringify([
            { claim: 1, verdict: "supported", quote: "Paris is the capital and most populous city of France" },
            // invented evidence: not in the page
            { claim: 2, verdict: "supported", quote: "Paris has about 2.1 million inhabitants" },
          ]),
          "b.example": '```json\n[{"claim": 1, "verdict": "unsupported", "note": "the source says 1889"}]\n```',
          "c.example": JSON.stringify([{ claim: 1, verdict: "unsupported" }]),
        },
        seen,
      ),
      new AbortController().signal,
      { modelRef: "x:y", now: () => new Date("2026-11-27T00:00:00Z") },
    );

    expect(result.status).toBe("done");
    expect(result.unreadable).toEqual([3]);
    expect(result.claims).toEqual([
      { claim: "Paris is the capital of France.", source: 1, verdict: "supported", quote: "Paris is the capital and most populous city of France" },
      {
        claim: "Its population is about 2.1 million.",
        source: 1,
        verdict: "unclear",
        note: "the checker said supported, but its quoted evidence isn't in the source",
      },
      // page 3 couldn't be read: an "unsupported" from its snippet alone isn't trusted
      { claim: "Its population is about 2.1 million.", source: 3, verdict: "unclear", note: "the page couldn't be read; only its search snippet was checked" },
      { claim: "The Eiffel Tower opened in 1900.", source: 2, verdict: "unsupported", note: "the source says 1889" },
    ]);
    // one call per source, each with only the claims that cite it
    expect(seen).toHaveLength(3);
    const toA = seen.find((m) => m.at(-1)!.content.includes("a.example"))!.at(-1)!.content;
    expect(toA).toContain("1. Paris is the capital of France.\n2. Its population is about 2.1 million.");
    expect(toA).toContain(`<source>\n${PAGE_A.slice(0, 40)}`);
  });

  it("marks claims unclear when the checker's reply can't be parsed, and errors when every source fails", async () => {
    const result = await checkCitationClaims(
      "Paris is the capital of France [1].",
      sources,
      deps({ "a.example": "I think it's fine." }),
      new AbortController().signal,
    );
    expect(result.status).toBe("error");
    expect(result.claims).toEqual([{ claim: "Paris is the capital of France.", source: 1, verdict: "unclear", note: "the check failed for this source" }]);
  });

  it("reports the worst verdict per source for its chips", async () => {
    const r = {
      status: "done" as const,
      checkedAt: "",
      unreadable: [],
      claims: [
        { claim: "a", source: 1, verdict: "supported" as const },
        { claim: "b", source: 1, verdict: "partial" as const },
        { claim: "c", source: 2, verdict: "unclear" as const },
      ],
    };
    expect([...verdictBySource(r)]).toEqual([
      [1, "partial"],
      [2, "unclear"],
    ]);
  });
});

describe("parseVerdicts", () => {
  it("accepts fenced or prose-wrapped JSON and rejects junk", () => {
    expect(parseVerdicts('Here:\n```json\n[{"claim":"1","verdict":"partial","quote":"x"}]\n```')).toEqual([{ claim: 1, verdict: "partial", quote: "x" }]);
    expect(parseVerdicts('[{"claim":1,"verdict":"maybe"}]')).toBeNull();
    expect(parseVerdicts("no json")).toBeNull();
  });
});

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NameMap, parseNameList, privacyParts, Pseudonyms } from "@myllama/privacy/pseudonyms";

const map = new NameMap([
  { name: "Anna Schmidt", aliases: ["Anna", "Frau Schmidt"], kind: "person", placeholder: "PERSON_1" },
  { name: "Acme GmbH", aliases: ["Acme"], kind: "org", placeholder: "ORG_1" },
  { name: "Jörg Müller", kind: "person", placeholder: "PERSON_2" },
]);

describe("NameMap", () => {
  it("replaces names and aliases, longest first, whole words only, any case", () => {
    expect(map.pseudonymize("Anna Schmidt from Acme GmbH met anna and Frau  Schmidt. Annabel stays; Acme's office too.")).toBe(
      "[PERSON_1] from [ORG_1] met [PERSON_1] and [PERSON_1]. Annabel stays; [ORG_1]'s office too.",
    );
    expect(map.pseudonymize("Jörg Müller, jörg müller")).toBe("[PERSON_2], [PERSON_2]");
  });

  it("translates placeholders back to the real names, with or without brackets", () => {
    expect(map.restore("[PERSON_1] works at ORG_1 with [PERSON_2]; PERSON_12 is unknown.")).toBe(
      "Anna Schmidt works at Acme GmbH with Jörg Müller; PERSON_12 is unknown.",
    );
  });

  it("restores across streamed chunks, holding back a tail that may become a placeholder", () => {
    const r = map.restorer();
    const out = ["Ask [PERS", "ON_1] and ", "PERSON", "_2 about [O", "RG_1]."].map((c) => r.feed(c)).join("") + r.end();
    expect(out).toBe("Ask Anna Schmidt and Jörg Müller about Acme GmbH.");
  });

  it("pseudonymizes messages and tool arguments", () => {
    const m = map.messages([
      { role: "assistant", content: "Anna?", toolCalls: [{ id: "1", name: "library_search", arguments: { query: "Anna Schmidt contract", n: 3 } }] },
    ]);
    // a note for the model comes first when placeholders were used
    expect(m[0]!.role).toBe("system");
    expect(m[1]!.content).toBe("[PERSON_1]?");
    expect(m[1]!.toolCalls![0]!.arguments).toEqual({ query: "[PERSON_1] contract", n: 3 });
    expect(map.messages([{ role: "user", content: "no names" }])).toEqual([{ role: "user", content: "no names" }]);
  });
});

describe("Pseudonyms file", () => {
  it("adds names with stable placeholders per kind, merges aliases, and keeps the file's comments", () => {
    const file = join(mkdtempSync(join(tmpdir(), "myllama-ps-")), "pseudonyms.yaml");
    writeFileSync(file, "# my names\nnames:\n  - name: Anna Schmidt\n");
    const p = new Pseudonyms(file);
    expect(p.list()).toEqual([{ name: "Anna Schmidt", aliases: [], kind: "person", placeholder: "PERSON_1" }]);
    p.add([{ name: "Bob Brown" }, { name: "Acme", kind: "org" }, { name: "anna schmidt", aliases: ["Anna", "anna schmidt"] }]);
    expect(p.list().map((e) => `${e.name}:${e.placeholder}:${(e.aliases ?? []).join("|")}`)).toEqual([
      "Anna Schmidt:PERSON_1:Anna",
      "Bob Brown:PERSON_2:",
      "Acme:ORG_1:",
    ]);
    expect(readFileSync(file, "utf8")).toMatch(/^# my names/);
    // removing one keeps the others' placeholders
    p.remove("Bob Brown");
    p.add([{ name: "Carla" }]);
    expect(p.list().map((e) => e.placeholder)).toEqual(["PERSON_1", "ORG_1", "PERSON_2"]);
    expect(p.nameMap().pseudonymize("Anna and Carla")).toBe("[PERSON_1] and [PERSON_2]");
    // a new kind gets a placeholder of that kind
    p.update("Carla", { kind: "org" });
    expect(p.list().find((e) => e.name === "Carla")!.placeholder).toBe("ORG_2");
  });

  it("hides names, identifiers or both, as the chat's switches say", () => {
    const file = join(mkdtempSync(join(tmpdir(), "myllama-ps-")), "pseudonyms.yaml");
    writeFileSync(file, "names:\n  - name: Anna Schmidt\n");
    const p = new Pseudonyms(file);
    const text = "Anna Schmidt <anna@example.com>";
    expect(p.nameMap({ names: true, mask: true }).pseudonymize(text)).toBe("[PERSON_1] <[EMAIL_1]>");
    expect(p.nameMap({ names: true, mask: false }).pseudonymize(text)).toBe("[PERSON_1] <anna@example.com>");
    expect(p.nameMap({ names: false, mask: true }).pseudonymize(text)).toBe("Anna Schmidt <[EMAIL_1]>");
    expect(p.nameMap({ names: false, mask: false }).size).toBe(0);
    expect(p.nameMap({ names: false, mask: true }).parts).toEqual({ names: false, mask: true });
    // a chat's own switch wins; null takes the project's
    expect(privacyParts({ pseudonymize: null, mask: false }, { pseudonymize: true, mask: true })).toEqual({ names: true, mask: false });
    expect(privacyParts({}, null)).toEqual({ names: false, mask: false });
  });

  it("reads a pasted list", () => {
    expect(parseNameList('# team\nAnna Schmidt; Anna, Frau Schmidt\nBob Brown\n"Acme GmbH"\tAcme\nx')).toEqual([
      { name: "Anna Schmidt", aliases: ["Anna", "Frau Schmidt"] },
      { name: "Bob Brown", aliases: [] },
      { name: "Acme GmbH", aliases: ["Acme"] },
    ]);
  });
});

describe("pseudonymized model calls", () => {
  it("sends placeholders and streams the answer back with the names", async () => {
    const { pseudonymizedChat, stripPlaceholders } = await import("@myllama/privacy/pseudonyms");
    const seen: string[] = [];
    const chat = pseudonymizedChat(async function* (req) {
      seen.push(...req.messages.map((m) => m.content));
      yield { type: "thinking_delta" as const, text: "about [PERS" };
      yield { type: "thinking_delta" as const, text: "ON_1]" };
      for (const t of ["[PERSON_1] works for [O", "RG_1", "]."]) yield { type: "text_delta" as const, text: t };
      yield { type: "tool_call" as const, call: { id: "1", name: "web_search", arguments: { query: "[ORG_1] news" } } };
      yield { type: "done" as const, stopReason: "end" as const };
    }, map);
    const out: string[] = [];
    let thinking = "";
    let args: unknown;
    for await (const ev of chat(
      {
        model: "m",
        messages: [
          { role: "system", content: "You help Anna." },
          { role: "user", content: "Where does Anna Schmidt work?" },
        ],
      },
      new AbortController().signal,
    )) {
      if (ev.type === "text_delta") out.push(ev.text);
      if (ev.type === "thinking_delta") thinking += ev.text;
      if (ev.type === "tool_call") args = ev.call.arguments;
    }
    expect(seen[0]).toMatch(/^You help \[PERSON_1\]\.\n\nSome names and identifiers/);
    expect(seen[1]).toBe("Where does [PERSON_1] work?");
    expect(out.join("")).toBe("Anna Schmidt works for Acme GmbH.");
    expect(thinking).toBe("about Anna Schmidt");
    // tool calls stay as the model wrote them; the host decides per tool
    expect(args).toEqual({ query: "[ORG_1] news" });
    expect(stripPlaceholders("[ORG_1] news about [PERSON_1] 2026")).toBe("news about 2026");
  });

  it("reads names a model found, keeping only usable entries", async () => {
    const { parseFoundNames } = await import("./routes/pseudonymRoutes.ts");
    expect(
      parseFoundNames(
        'Here:\n```json\n{"names":[{"name":"Anna  Schmidt","kind":"person","aliases":["Anna","Anna  Schmidt"]},{"name":"Acme","kind":"organization"},{"name":"x"}]}\n```',
      ),
    ).toEqual([
      { name: "Anna Schmidt", kind: "person", aliases: ["Anna", "Anna  Schmidt"] },
      { name: "Acme", kind: "org", aliases: [] },
    ]);
    expect(parseFoundNames("no json")).toEqual([]);
  });
});

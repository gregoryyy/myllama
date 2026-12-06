import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cleanDetected, isPartOf, MemoryFoundStore, NameFinder, pickDetectionModel, pieces, workerDetector, type Detector } from "./nameFinder.ts";
import { Pseudonyms } from "./pseudonyms.ts";
import { MemoryRegistry } from "./masking.ts";
import type { ModelInfo } from "@myllama/core";

/** A detector that "finds" every capitalized word pair or word from a fixed list. */
function fake(names: Array<{ name: string; kind: "person" | "org" }>, calls: string[] = []): Detector {
  return {
    engine: "model",
    model: "ollama:tiny",
    detect: async (text) => {
      calls.push(text);
      return names.filter((n) => text.includes(n.name));
    },
  };
}

function setup(listed = "names: []\n") {
  const dir = mkdtempSync(join(tmpdir(), "myllama-ner-"));
  const file = join(dir, "pseudonyms.yaml");
  writeFileSync(file, listed);
  const found: Array<string | null> = [];
  const p = new Pseudonyms(file, undefined, new MemoryRegistry(), new MemoryFoundStore(), (c) => found.push(c));
  return { p, found };
}

describe("name detection", () => {
  it("masks names it finds, keeps their placeholders apart from the list's, and restores them", async () => {
    const { p, found } = setup("names:\n  - name: Anna Schmidt\n    kind: person\n    placeholder: PERSON_1\n");
    const calls: string[] = [];
    p.finder = new NameFinder({
      detector: async () =>
        fake(
          [
            { name: "Paul Weber", kind: "person" },
            { name: "Northwind GmbH", kind: "org" },
            { name: "Anna Schmidt", kind: "person" },
          ],
          calls,
        ),
      known: () => p.knownNames(),
      add: (n, c, e) => p.addFound(n, c, e),
    });
    const map = p.nameMap({ names: true, mask: false }).scoped("c1");
    expect(map.detects).toBe(true);
    const msgs = [{ role: "user" as const, content: "Anna Schmidt und Paul Weber von Northwind GmbH. Pauls Notiz folgt." }];
    const m = await map.prepare(msgs);
    const sent = m.messages(msgs).at(-1)!.content;
    expect(sent).toBe("[PERSON_1] und [PERSON_2] von [ORG_1]. Pauls Notiz folgt.");
    expect(found).toEqual(["c1"]);
    expect(p.foundNames().map((f) => [f.name, f.placeholder, f.conversationId, f.reviewed])).toEqual([
      ["Paul Weber", "PERSON_2", "c1", false],
      ["Northwind GmbH", "ORG_1", "c1", false],
    ]);
    // the old map restores names found after it was made
    expect(map.restore("[PERSON_2] schreibt an [ORG_1]")).toBe("Paul Weber schreibt an Northwind GmbH");
    // the same text isn't scanned twice
    const n = calls.length;
    await map.prepare(msgs);
    expect(calls.length).toBe(n);
    // a name added to the list later doesn't take a found name's placeholder
    p.add([{ name: "Eva Braun", kind: "person" }]);
    expect(p.list().find((e) => e.name === "Eva Braun")?.placeholder).toBe("PERSON_3");
  });

  it("never masks a name you turned off, doesn't find it again, and moves names to the list with their placeholder", async () => {
    const { p } = setup();
    p.finder = new NameFinder({
      detector: async () =>
        fake([
          { name: "Lisbon Tours", kind: "org" },
          { name: "Maria Silva", kind: "person" },
        ]),
      known: () => p.knownNames(),
      add: (n, c, e) => p.addFound(n, c, e),
    });
    const m = await p
      .nameMap({ names: true, mask: false })
      .scoped("c2")
      .prepare([{ role: "user", content: "Maria Silva booked with Lisbon Tours." }]);
    expect(m.pseudonymize("Maria Silva booked with Lisbon Tours.")).toBe("[PERSON_1] booked with [ORG_1].");
    p.setFoundStatus("Lisbon Tours", "ignored");
    const again = await p.nameMap({ names: true, mask: false }).prepare([{ role: "user", content: "Lisbon Tours again, new text." }]);
    expect(again.pseudonymize("Lisbon Tours and Maria Silva")).toBe("Lisbon Tours and [PERSON_1]");
    expect(p.foundNames().filter((f) => f.name === "Lisbon Tours")).toHaveLength(1);
    p.promoteFound("Maria Silva", ["Maria"]);
    expect(p.list()).toEqual([{ name: "Maria Silva", aliases: ["Maria"], kind: "person", placeholder: "PERSON_1" }]);
    expect(p.foundNames().some((f) => f.name === "Maria Silva")).toBe(false);
    expect(p.nameMap({ names: true, mask: false }).pseudonymize("Marias Plan")).toBe("[PERSON_1]s Plan");
  });

  it("masks the genitive s of listed names, but not short or lower-case forms", () => {
    const { p } = setup("names:\n  - name: Anna\n    kind: person\n  - name: Al\n    kind: person\n");
    const m = p.nameMap({ names: true, mask: false });
    expect(m.pseudonymize("Annas Bericht, Anna's notes, als Al kam")).toBe("[PERSON_1]s Bericht, [PERSON_1]'s notes, als [PERSON_2] kam");
  });

  it("skips parts of names it knows, including names you chose not to mask", async () => {
    const { p } = setup("names:\n  - name: Petra Vogt\n    kind: person\n");
    p.finder = new NameFinder({
      detector: async () =>
        fake([
          { name: "Kesselring Bau", kind: "org" },
          { name: "Bau", kind: "person" },
          { name: "Vogt", kind: "person" },
          { name: "Jonas Brenner", kind: "person" },
          { name: "Jonas", kind: "person" },
        ]),
      known: () => p.knownNames(),
      add: (n, c, e) => p.addFound(n, c, e),
    });
    await p.nameMap({ names: true, mask: false }).prepare([{ role: "user", content: "Kesselring Bau, Jonas Brenner, Petra Vogt: Jonas, Vogt, Bau." }]);
    expect(
      p
        .foundNames()
        .map((f) => f.name)
        .sort(),
    ).toEqual(["Jonas Brenner", "Kesselring Bau"]);
    expect(isPartOf("Bau", ["kesselring bau"])).toBe(true);
    expect(isPartOf("Kessel", ["kesselring bau"])).toBe(false);
  });

  it("goes on with the list alone when the engine fails", async () => {
    const { p } = setup();
    let err: string | null = "";
    p.finder = new NameFinder({
      detector: async () => ({ engine: "model", model: "ollama:x", detect: async () => Promise.reject(new Error("model not loaded")) }),
      known: () => p.knownNames(),
      add: (n, c, e) => p.addFound(n, c, e),
      onError: (e) => (err = e),
    });
    const m = await p.nameMap({ names: true, mask: false }).prepare([{ role: "user", content: "Hello Paul Weber" }]);
    expect(m.pseudonymize("Hello Paul Weber")).toBe("Hello Paul Weber");
    expect(err).toContain("model not loaded");
  });

  it("cleans up what an engine returns", () => {
    const text = "Paul Weber met [PERSON_1] and ich; „Northwind“ too, von der Firma Kesselring Bau and Ursula von der Leyen.";
    expect(
      cleanDetected(
        [
          { name: "Paul Weber", kind: "person" },
          { name: "[PERSON_1]", kind: "person" },
          { name: "ich", kind: "person" },
          { name: "„Northwind“", kind: "org" },
          { name: "Nobody Here", kind: "person" },
          { name: "paul weber", kind: "person" },
          { name: "der Firma Kesselring Bau", kind: "org" },
          { name: "von der Leyen", kind: "person" },
          { name: "Herr Okonkwo", kind: "person" },
          { name: "Dr. Prof. Ines Kraft", kind: "person" },
          { name: "Firma Kesselring Bau", kind: "org" },
        ],
        `${text} Herr Okonkwo, Dr. Prof. Ines Kraft, Firma Kesselring Bau.`,
      ),
    ).toEqual([
      { name: "Paul Weber", kind: "person" },
      { name: "Northwind", kind: "org" },
      { name: "von der Leyen", kind: "person" },
      { name: "Okonkwo", kind: "person" },
      { name: "Ines Kraft", kind: "person" },
      { name: "Kesselring Bau", kind: "org" },
    ]);
  });

  it("asks more confidence of organizations from GLiNER", async () => {
    const d = workerDetector(
      async () => ({
        entities: [
          { text: "Schule", label: "organization", score: 0.63 },
          { text: "Brightline AG", label: "organization", score: 0.96 },
          { text: "Tomas", label: "person", score: 0.59 },
          { text: "Kirchzarten", label: "location", score: 0.97 },
          { text: "Ada", label: "person", score: 0.35 },
          { text: "Bob", label: "person", score: 0.2 },
        ],
      }),
      false,
    );
    expect(await d.detect("x", AbortSignal.timeout(1000))).toEqual([
      { name: "Brightline AG", kind: "org" },
      { name: "Tomas", kind: "person" },
      { name: "Ada", kind: "person" },
    ]);
  });

  it("splits long text at paragraphs and picks the smallest local model", () => {
    const t = `${"a".repeat(3000)}\n\n${"b".repeat(3000)}`;
    expect(pieces(t, 4000).map((x) => x.length)).toEqual([3002, 3000]);
    const m = (ref: string, size: number, params: string, embedding = false) =>
      ({
        ref,
        provider: "ollama",
        model: ref,
        displayName: ref,
        capabilities: { chat: !embedding, embedding },
        details: { sizeBytes: size, parameterSize: params },
      }) as unknown as ModelInfo;
    const models = [
      m("ollama:big", 9e9, "9.0B"),
      m("ollama:huge", 2e10, "32B"),
      m("ollama:emb", 1e8, "600M", true),
      m("ollama:tiny", 2e9, "3.2B"),
      m("ollama:mid", 5e9, "8.0B"),
      m("anthropic:x", 0, ""),
    ];
    const local = (x: ModelInfo) => x.ref.startsWith("ollama:");
    // the smallest of 7–15B: small ones mistake ordinary words for names
    expect(pickDetectionModel(models, local, null)?.ref).toBe("ollama:mid");
    expect(pickDetectionModel([models[3]!, models[1]!], local, null)?.ref).toBe("ollama:tiny");
    expect(pickDetectionModel(models, local, "ollama:big")?.ref).toBe("ollama:big");
    expect(pickDetectionModel(models, local, "anthropic:x")).toBeNull();
  });
});

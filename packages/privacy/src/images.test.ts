import { describe, expect, it } from "vitest";
import { boxesFor, ImageRedactor, textOf, type ImageWorker, type OcrWord } from "./images.ts";
import { compileRules, DEFAULT_PATTERNS, MemoryRegistry } from "./masking.ts";
import { NameMap, pseudonymizedChat } from "./pseudonyms.ts";

// a scanned letter as text recognition reads it: a word per box, a line per row
const LETTER = [
  "Anna Schmidt",
  "Musterstraße 12",
  "79098 Freiburg",
  "Stadtwerke Freiburg GmbH",
  "Sehr geehrte Frau Schmidt,",
  "IBAN DE89 3704 0044 0532 0130 00, Mail anna.schmidt@example.de",
  "Peter Wagner",
];
const words: OcrWord[] = LETTER.flatMap((l, line) =>
  l.split(" ").map((text, i) => ({ text, line, box: [i * 100, line * 50, i * 100 + 90, line * 50 + 40] as [number, number, number, number] })),
);
const at = (t: string) => words.find((w) => w.text === t)!.box;

function fakeWorker(o: { readable?: boolean } = {}) {
  const calls = { words: 0, paint: 0, boxes: [] as Array<[number, number, number, number]> };
  const worker: ImageWorker = {
    available: () => o.readable !== false,
    words: async () => {
      calls.words++;
      return { width: 800, height: 400, unit: "word", words };
    },
    blackOut: async (_data, boxes) => {
      calls.paint++;
      calls.boxes = boxes;
      return { mime: "image/png", data: "REDACTED" };
    },
  };
  return { worker, calls };
}

const map = (redactor: ImageRedactor | null, found: string[] = []) => {
  const base = (extra: string[]): NameMap =>
    new NameMap(
      [
        { name: "Anna Schmidt", aliases: ["Frau Schmidt"], kind: "person", placeholder: "PERSON_1" },
        ...extra.map((n, i) => ({ name: n, aliases: [], kind: "person" as const, placeholder: `PERSON_${i + 2}` })),
      ],
      { rules: compileRules(DEFAULT_PATTERNS), registry: new MemoryRegistry() },
      { names: true, mask: true },
      {
        images: () => redactor,
        detect: found.length ? async (texts) => (texts.some((t) => found.some((f) => t.includes(f))) ? base(found) : null) : undefined,
      },
    );
  return base([]);
};

describe("images in chats that mask (M30)", () => {
  it("lay out the recognized words as text and find the boxes a span touches", () => {
    const { text, at: pos } = textOf(words);
    expect(text.split("\n")[0]).toBe("Anna Schmidt");
    const s = text.indexOf("Peter Wagner");
    expect(boxesFor(words, pos, [[s, s + "Peter Wagner".length]])).toEqual([at("Peter"), at("Wagner")]);
  });

  it("black out names on the list, names found in the image, addresses and identifiers", async () => {
    const { worker, calls } = fakeWorker();
    const r = new ImageRedactor(worker);
    const got = await r.redact({ mime: "image/jpeg", data: "LETTER", name: "letter.jpg" }, map(r, ["Peter Wagner"]));
    expect(got).toEqual({ image: { mime: "image/png", data: "REDACTED", name: "letter.jpg" }, covered: expect.any(Number) });
    const covered = new Set(calls.boxes.map((b) => words.find((w) => w.box === b)!.text));
    for (const w of ["Anna", "Schmidt", "Musterstraße", "12", "79098", "Frau", "Schmidt,", "DE89", "0532", "anna.schmidt@example.de", "Peter", "Wagner"])
      expect(covered).toContain(w);
    for (const w of ["Stadtwerke", "GmbH", "Sehr", "IBAN", "Mail"]) expect(covered).not.toContain(w);
    // the next turn sends the same image again: read and painted once
    await r.redact({ mime: "image/jpeg", data: "LETTER", name: "letter.jpg" }, map(r, ["Peter Wagner"]));
    expect([calls.words, calls.paint]).toEqual([1, 1]);
  });

  it("send an image with nothing to hide as it is", async () => {
    const { worker, calls } = fakeWorker();
    const r = new ImageRedactor(worker);
    const plain = new NameMap([], { rules: [], registry: new MemoryRegistry() }, { names: true, mask: false }, { images: () => r });
    expect(await r.redact({ mime: "image/png", data: "X" }, plain)).toEqual({ image: { mime: "image/png", data: "X" }, covered: 0 });
    expect(calls.paint).toBe(0);
  });

  it("hold back an image that can't be read, and say so in the message", async () => {
    const { worker } = fakeWorker({ readable: false });
    const sent: Array<{ content: string; images?: unknown[] }> = [];
    const chat = pseudonymizedChat(
      async function* (req) {
        sent.push(...req.messages.map((m) => ({ content: m.content, images: m.images })));
        yield { type: "done", stopReason: "end" } as const;
      },
      map(new ImageRedactor(worker)),
    );
    for await (const _ of chat(
      {
        model: "x",
        messages: [{ role: "user", content: "What does Anna Schmidt's letter say?", images: [{ mime: "image/png", data: "LETTER", name: "scan.png" }] }],
      } as never,
      new AbortController().signal,
    ));
    const user = sent.find((m) => m.content.includes("letter say"))!;
    expect(user.images).toEqual([]);
    expect(user.content).toBe(
      "What does [PERSON_1]'s letter say?\n\n[Image “scan.png” held back for privacy: text recognition isn't available (the Python worker on macOS).]",
    );
  });
});

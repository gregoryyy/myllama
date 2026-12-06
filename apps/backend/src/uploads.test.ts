import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { userMessage } from "./context/attachments.ts";
import { Store } from "@myllama/store/db";
import { Uploads } from "@myllama/retrieval/uploads";
import type { Worker } from "@myllama/retrieval/worker";

const FIXTURE = join(import.meta.dirname, "../../../services/py-worker/tests/fixtures/report.pdf");
const noWorker = { handles: () => false, settled: async () => undefined } as unknown as Worker;

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "myllama-up-"));
  const store = new Store(join(dir, "t.db"));
  return new Uploads(store.db, dir, noWorker);
}

describe("Uploads", () => {
  it("stores a file once per content and extracts text files", async () => {
    const up = setup();
    const a = up.add("notes.md", new TextEncoder().encode("# Notes\n\nhello"));
    const b = up.add("copy.md", new TextEncoder().encode("# Notes\n\nhello"));
    expect(b.sha).toBe(a.sha);
    const ready = await up.ready(a.sha);
    expect(ready).toMatchObject({ status: "ready", extractor: "text", kind: "document" });
    expect(up.text(a.sha)).toContain("hello");
  });

  it("reads a PDF's text layer without the worker (pdfjs fallback)", async () => {
    const up = setup();
    const info = up.add("report.pdf", new Uint8Array(readFileSync(FIXTURE)));
    const ready = await up.ready(info.sha);
    expect(ready).toMatchObject({ status: "ready", extractor: "pdfjs", pages: 2, title: "Northwind Quarterly Report 2026" });
    const text = up.text(info.sha)!;
    expect(text).toContain("<!-- page 2 -->");
    expect(text).toContain("1,655");
  });

  it("keeps images as they are and reports unreadable files", async () => {
    const up = setup();
    const png = up.add("pixel.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), "image/png");
    expect(png).toMatchObject({ kind: "image", status: "ready" });
    expect(up.image(png.sha)?.mime).toBe("image/png");
    const bin = up.add("thing.bin", new Uint8Array([0, 1, 2]));
    expect((await up.ready(bin.sha))?.status).toBe("error");
    const pptx = up.add("deck.pptx", new Uint8Array([80, 75, 3, 4]));
    expect((await up.ready(pptx.sha))?.error).toMatch(/extraction worker/);
  });

  it("keeps sound files as they are, without extracting text (M25)", () => {
    const up = setup();
    const wav = up.add("speech-hello.wav", new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0]), "audio/wav");
    expect(wav).toMatchObject({ kind: "audio", status: "ready", mime: "audio/wav" });
    expect(up.text(wav.sha)).toBeNull();
    expect(up.ref(wav.sha, "speech-hello.wav")).toMatchObject({ kind: "audio", name: "speech-hello.wav" });
    // an audio type with an unknown extension stays a document
    expect(up.add("x.bin", new Uint8Array([1]), "audio/x-thing").kind).toBe("document");
  });
});

describe("userMessage", () => {
  const files = {
    text: (sha: string) =>
      sha === "big"
        ? Array.from({ length: 10 }, (_, i) => `<!-- page ${i + 1} -->\n\n${"word ".repeat(400)}`).join("\n\n")
        : sha === "w"
          ? null
          : sha === "t"
            ? "We meet on Friday at nine."
            : "small text",
    image: () => ({ mime: "image/png", data: "AAAA" }),
  };
  it("puts documents before the text and images as image parts for models that can see", () => {
    const m = userMessage(
      "What does it say?",
      [
        { sha: "s", name: "a.txt", mime: "text/plain", size: 10, kind: "document" },
        { sha: "i", name: "p.png", mime: "image/png", size: 4, kind: "image" },
      ],
      { files, vision: true },
    ).message;
    expect(m.content).toBe('<attachment name="a.txt">\nsmall text\n</attachment>\n\nWhat does it say?');
    expect(m.images).toEqual([{ mime: "image/png", data: "AAAA", name: "p.png" }]);
    const blind = userMessage("Look", [{ sha: "i", name: "p.png", mime: "image/png", size: 4, kind: "image" }], { files, vision: false }).message;
    expect(blind.images).toBeUndefined();
    expect(blind.content).toContain("can't see images");
    const heard = userMessage("Transcribe?", [{ sha: "w", name: "talk.wav", mime: "audio/wav", size: 4, kind: "audio" }], { files }).message;
    expect(heard.content).toContain("[Audio file attached: talk.wav (the model can't listen to it, and it couldn't be transcribed)]");
    // a transcribed sound file goes as its words (M31)
    const said = userMessage("Summarize", [{ sha: "t", name: "memo.m4a", mime: "audio/mp4", size: 4, kind: "audio" }], { files }).message;
    expect(said.content).toContain('<attachment file="memo.m4a" kind="transcript">\nTranscript of the audio file memo.m4a');
    expect(said.content).toContain("We meet on Friday at nine.");
  });

  it("cuts long documents at a page boundary with a note", () => {
    const m = userMessage("Q", [{ sha: "big", name: "big.pdf", mime: "application/pdf", size: 1, kind: "document", pages: 10 }], { files, inlineLimit: 2000 });
    expect(m.message.content).toContain("<!-- page 3 -->");
    expect(m.message.content).not.toContain("<!-- page 9 -->");
    expect(m.message.content).toMatch(/Truncated: this is the first \d of 10 pages/);
  });
});

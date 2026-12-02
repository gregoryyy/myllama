// Images in chats that mask (ROAD.md M30). Before an image goes to an online model, the Python worker
// reads its words (with their boxes); the words masking would hide in text (names on the list and
// found by detection, identifiers by pattern) are painted black, and the copy goes instead. An image
// that can't be read is held back: it never goes out unchecked. Results are cached by the image and
// what was covered, since every turn sends the chat's images again.
import { createHash } from "node:crypto";

export interface ImagePart {
  mime: string;
  data: string;
  name?: string;
}

export interface OcrWord {
  text: string;
  /** x1, y1, x2, y2 in pixels from the top left */
  box: [number, number, number, number];
  line: number;
}

export interface OcrResult {
  width: number;
  height: number;
  /** "line" when only line boxes were available (a match covers its line) */
  unit: "word" | "line";
  words: OcrWord[];
}

/** What reads and paints images (the Python worker). */
export interface ImageWorker {
  /** text recognition is there */
  available(): boolean | Promise<boolean>;
  words(data: string): Promise<OcrResult>;
  blackOut(data: string, boxes: Array<[number, number, number, number]>): Promise<{ mime: string; data: string }>;
}

/** The image's text, a line per line of words, and where each word sits in it. */
export function textOf(words: OcrWord[]): { text: string; at: Array<[number, number]> } {
  let text = "";
  const at: Array<[number, number]> = [];
  words.forEach((w, i) => {
    if (i > 0) text += w.line !== words[i - 1]!.line ? "\n" : " ";
    at.push([text.length, text.length + w.text.length]);
    text += w.text;
  });
  return { text, at };
}

/** The boxes of the words a span of the text touches. */
export function boxesFor(words: OcrWord[], at: Array<[number, number]>, spans: Array<[number, number]>): Array<[number, number, number, number]> {
  return words.filter((_, i) => spans.some(([s, e]) => at[i]![0] < e && s < at[i]![1])).map((w) => w.box);
}

/** What happened to an image. */
export type Redacted = { image: ImagePart; covered: number } | { image: null; reason: string };

/** A chat's view of masking, as far as images need it. */
export interface SpanSource {
  /** the ranges masking would replace */
  spans(text: string): Array<[number, number]>;
  /** look for names not on the list in these texts first; the map to use */
  prepareText(text: string): Promise<SpanSource>;
}

const LIMIT = 64;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export class ImageRedactor {
  private read = new Map<string, OcrResult>();
  private painted = new Map<string, ImagePart>();

  constructor(private readonly worker: ImageWorker) {}

  /** The copy to send (names blacked out), or null with the reason it is held back. */
  async redact(img: ImagePart, map: SpanSource): Promise<Redacted> {
    const id = sha(img.data);
    let ocr = this.read.get(id);
    if (!ocr) {
      try {
        if (!(await this.worker.available())) return { image: null, reason: "text recognition isn't available (the Python worker on macOS)" };
        ocr = await this.worker.words(img.data);
      } catch (e) {
        return { image: null, reason: `it couldn't be read (${(e as Error).message})` };
      }
      remember(this.read, id, ocr);
    }
    const { text, at } = textOf(ocr.words);
    const m = text.trim() ? await map.prepareText(text) : map;
    const boxes = boxesFor(ocr.words, at, m.spans(text));
    if (!boxes.length) return { image: img, covered: 0 };
    const key = `${id}:${sha(JSON.stringify(boxes))}`;
    let out = this.painted.get(key);
    if (!out) {
      try {
        const p = await this.worker.blackOut(img.data, boxes);
        out = { mime: p.mime, data: p.data, ...(img.name ? { name: img.name } : {}) };
      } catch (e) {
        return { image: null, reason: `it couldn't be blacked out (${(e as Error).message})` };
      }
      remember(this.painted, key, out);
    }
    return { image: out, covered: boxes.length };
  }
}

function remember<V>(m: Map<string, V>, k: string, v: V): void {
  m.set(k, v);
  if (m.size > LIMIT) m.delete(m.keys().next().value!);
}

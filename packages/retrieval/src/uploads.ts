// Uploaded files (DESIGN.md §4): stored once per content (sha256) in data/files/, extracted once to
// markdown with page markers. PDF and Office files go to the Python worker when it runs (tables,
// OCR); otherwise a TypeScript fallback reads the text (PDF text layer, Word, HTML, plain text).
// Images are kept as they are and sent to models that can see.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { estimateTokens, type AttachmentRef, type UploadInfo } from "@myllama/core";
import { broadcast } from "@myllama/kernel/events";
import { fetchPageText, htmlToText, type PageExtractors } from "@myllama/research/pages";
import type { Worker } from "./worker.ts";

type Row = Record<string, unknown>;

export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
const IMAGE = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);
const TEXT = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".tsv",
  ".json",
  ".yaml",
  ".yml",
  ".xml",
  ".log",
  ".tex",
  ".rst",
  ".ini",
  ".toml",
  ".sql",
  ".py",
  ".js",
  ".mjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".java",
  ".go",
  ".rs",
  ".rb",
  ".php",
  ".c",
  ".h",
  ".cpp",
  ".hpp",
  ".cs",
  ".swift",
  ".kt",
  ".sh",
  ".css",
  ".scss",
  ".r",
  ".m",
  ".lua",
  ".pl",
]);
const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".opus": "audio/ogg",
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".html": "text/html",
  ".htm": "text/html",
};
const WORKER_EXT = new Set([".pdf", ".docx", ".pptx", ".xlsx", ".xls", ".epub", ".rtf", ".odt", ".html", ".htm"]);
/** provider limits are around 5 MB per image; bigger ones are scaled down (macOS sips) */
const MAX_IMAGE_BYTES = 4_500_000;

export function mimeOf(name: string, given?: string): string {
  const ext = extname(name).toLowerCase();
  return MIME[ext] ?? (TEXT.has(ext) ? "text/plain" : given || "application/octet-stream");
}

const AUDIO = new Set([".wav", ".mp3", ".m4a", ".ogg", ".flac", ".opus"]);

export function kindOf(name: string, mime: string): "image" | "document" | "audio" {
  const ext = extname(name).toLowerCase();
  if (mime.startsWith("audio/") && AUDIO.has(ext)) return "audio";
  return mime.startsWith("image/") && IMAGE.has(ext) ? "image" : "document";
}

function toInfo(r: Row): UploadInfo {
  return {
    sha: r.sha as string,
    name: r.name as string,
    mime: r.mime as string,
    size: r.size as number,
    kind: r.kind as UploadInfo["kind"],
    status: r.status as UploadInfo["status"],
    extractor: (r.extractor as string | null) ?? null,
    pages: (r.pages as number | null) ?? null,
    tables: (r.tables as number | null) ?? null,
    tokens: (r.tokens as number | null) ?? null,
    quality: (r.quality as string | null) ?? null,
    title: (r.title as string | null) ?? null,
    error: (r.error as string | null) ?? null,
  };
}

export class Uploads {
  private readonly dir: string;
  private running = new Map<string, Promise<void>>();
  /** speech to text for sound files you attach (the voice extension, M31); null: they stay files */
  transcriber:
    | (() =>
        | { problem(): string | null; transcribe(path: string, o?: { timeoutMs?: number }): Promise<{ text: string; model: string; ms: number }> }
        | undefined)
    | null = null;

  constructor(
    private readonly db: DatabaseSync,
    dataDir: string,
    private readonly worker: Worker,
  ) {
    this.dir = join(dataDir, "files");
    mkdirSync(this.dir, { recursive: true });
  }

  /**
   * A web page as Markdown (DESIGN.md §6): the page pipeline with this file pipeline's extractors,
   * the worker's trafilatura for HTML (when it is ready) and extractPath for PDF and Office pages.
   */
  readPage(url: string, o: { signal?: AbortSignal; maxChars?: number } = {}): ReturnType<typeof fetchPageText> {
    return fetchPageText(url, { signal: o.signal, maxChars: o.maxChars, extractors: this.pageExtractors() });
  }

  private pageExtractors(): PageExtractors {
    return {
      // a page is read while an answer waits: only a worker that is ready, never one still starting
      html: async (html, url) => (this.worker.page ? this.worker.pageMarkdown(html, url) : null),
      file: async (bytes, name, mime) => {
        const dir = join(tmpdir(), `myllama-page-${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}`);
        mkdirSync(dir, { recursive: true });
        const path = join(dir, name.replace(/[^\w .-]/g, "_"));
        try {
          writeFileSync(path, bytes);
          const r = await extractPath(this.worker, path, name, mime);
          return { markdown: r.markdown, title: r.title, extractor: r.extractor };
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
    };
  }

  blobPath(sha: string, name: string): string {
    return join(this.dir, `${sha}${extname(name).toLowerCase()}`);
  }

  get(sha: string): UploadInfo | undefined {
    const r = this.db.prepare("SELECT * FROM uploads WHERE sha = ?").get(sha) as Row | undefined;
    return r ? toInfo(r) : undefined;
  }

  /** Store a file (once per content) and start extracting it; `transcribe`: a sound file you attached gets its words (M31). */
  add(name: string, data: Uint8Array, givenMime?: string, o: { transcribe?: boolean } = {}): UploadInfo {
    if (data.byteLength > MAX_UPLOAD_BYTES) throw new Error(`${name} is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`);
    const sha = createHash("sha256").update(data).digest("hex");
    const existing = this.get(sha);
    if (existing && existing.status !== "error") return existing;
    const mime = mimeOf(name, givenMime);
    const kind = kindOf(name, mime);
    const path = this.blobPath(sha, name);
    if (!existsSync(path)) writeFileSync(path, data);
    this.db
      .prepare(
        `INSERT INTO uploads (sha, name, mime, size, kind, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(sha) DO UPDATE SET status = excluded.status, error = NULL`,
      )
      // images are kept as they are; documents get their text extracted, attached sound files their words
      .run(sha, name, mime, data.byteLength, kind, this.reads(kind, o.transcribe) ? "pending" : "ready", new Date().toISOString());
    if (this.reads(kind, o.transcribe)) this.extractLater(sha);
    return this.get(sha)!;
  }

  /** Documents are read; sound files only when attached and something can transcribe them. */
  private reads(kind: AttachmentRef["kind"], transcribe?: boolean): boolean {
    if (kind === "document") return true;
    const t = kind === "audio" && transcribe ? this.transcriber?.() : undefined;
    return !!t && !t.problem();
  }

  private extractLater(sha: string): void {
    if (this.running.has(sha)) return;
    const p = this.extract(sha)
      .catch((err: Error) => {
        this.db.prepare("UPDATE uploads SET status = 'error', error = ? WHERE sha = ?").run(err.message.slice(0, 500), sha);
      })
      .finally(() => {
        this.running.delete(sha);
        broadcast({ type: "upload_ready", sha });
      });
    this.running.set(sha, p);
  }

  /** Wait for a pending extraction (e.g. before sending a message with the file). */
  async ready(sha: string, timeoutMs = 10 * 60_000): Promise<UploadInfo | undefined> {
    const p = this.running.get(sha);
    if (p) await Promise.race([p, new Promise((r) => setTimeout(r, timeoutMs))]);
    const info = this.get(sha);
    if (info?.status === "pending" && !this.running.has(sha)) {
      this.extractLater(sha); // e.g. the server restarted mid-extraction
      await this.running.get(sha);
    }
    return this.get(sha);
  }

  private async extract(sha: string): Promise<void> {
    const info = this.get(sha)!;
    const path = this.blobPath(sha, info.name);
    if (info.kind === "audio") return this.transcribe(sha, path);
    const out = await extractPath(this.worker, path, info.name, info.mime);
    writeFileSync(join(this.dir, `${sha}.md`), out.markdown);
    this.db
      .prepare("UPDATE uploads SET status = 'ready', extractor = ?, pages = ?, tables = ?, tokens = ?, quality = ?, title = ?, error = NULL WHERE sha = ?")
      .run(out.extractor, out.pages, out.tables, estimateTokens(out.markdown), out.quality, out.title, sha);
  }

  /**
   * A sound file's words (whisper.cpp through the voice extension), kept like a document's text. It
   * stays a sound file when it can't be transcribed: the error is noted, the message still goes.
   */
  private async transcribe(sha: string, path: string): Promise<void> {
    const t = this.transcriber?.();
    try {
      if (!t) throw new Error("nothing can transcribe it (the voice extension is off)");
      // whisper.cpp reads faster than real time; a long recording gets more time (an hour of sound: up to 30 minutes)
      const r = await t.transcribe(path, { timeoutMs: 30 * 60_000 });
      const text = r.text.trim();
      writeFileSync(join(this.dir, `${sha}.md`), text);
      this.db
        .prepare("UPDATE uploads SET status = 'ready', extractor = ?, tokens = ?, error = NULL WHERE sha = ?")
        .run(`whisper.cpp (${r.model})`, estimateTokens(text), sha);
    } catch (err) {
      this.db.prepare("UPDATE uploads SET status = 'ready', error = ? WHERE sha = ?").run(`couldn't transcribe: ${(err as Error).message}`.slice(0, 500), sha);
    }
  }

  /** Extracted markdown (documents), or a sound file's transcript. */
  text(sha: string): string | null {
    const p = join(this.dir, `${sha}.md`);
    return existsSync(p) ? readFileSync(p, "utf8") : null;
  }

  /** Image bytes for a model, scaled down when too large. */
  image(sha: string): { mime: string; data: string } | null {
    const info = this.get(sha);
    if (info?.kind !== "image") return null;
    let path = this.blobPath(sha, info.name);
    let mime = info.mime;
    if (info.size > MAX_IMAGE_BYTES) {
      const small = join(this.dir, `${sha}.small.jpg`);
      if (!existsSync(small))
        spawnSync("sips", ["-Z", "2000", "-s", "format", "jpeg", "-s", "formatOptions", "80", path, "--out", small], { stdio: "ignore", timeout: 30_000 });
      if (existsSync(small)) {
        path = small;
        mime = "image/jpeg";
      }
    }
    return { mime, data: readFileSync(path).toString("base64") };
  }

  ref(sha: string, name: string): AttachmentRef | null {
    const i = this.get(sha);
    if (!i) return null;
    return { sha, name, mime: i.mime, size: i.size, kind: i.kind, pages: i.pages, tokens: i.tokens };
  }
}

export interface Extracted {
  markdown: string;
  pages: number | null;
  tables: number;
  title: string | null;
  quality: string;
  extractor: string;
}

/** Text files and code that are read as they are. */
export function isTextFile(name: string): boolean {
  return TEXT.has(extname(name).toLowerCase());
}

/** Kinds of file that can be read: with the worker, or with the built-in fallback. */
export function canExtract(name: string, worker: Worker): boolean {
  const ext = extname(name).toLowerCase();
  return (
    TEXT.has(ext) || [".pdf", ".docx", ".html", ".htm"].includes(ext) || worker.handles(ext) || (WORKER_EXT.has(ext) && worker.status.state === "starting")
  );
}

/**
 * A file → markdown with page markers. PDF and Office go to the Python worker when it runs (tables,
 * OCR); otherwise the built-in fallback reads PDF text, Word, HTML and text files.
 */
export async function extractPath(worker: Worker, path: string, name: string, mime = "application/octet-stream"): Promise<Extracted> {
  const ext = extname(name).toLowerCase();
  // a worker that is still starting reads PDFs and Office files much better than the fallback
  if (WORKER_EXT.has(ext)) await worker.settled(120_000);
  if (worker.handles(ext)) return worker.extract(path);
  if (ext === ".pdf") return pdfText(path);
  if (ext === ".docx") {
    const mammoth = (await import("mammoth")).default;
    const r = await (mammoth as unknown as { convertToMarkdown: (i: { path: string }) => Promise<{ value: string }> }).convertToMarkdown({ path });
    return { markdown: r.value, pages: null, tables: 0, title: null, quality: "text", extractor: "mammoth" };
  }
  if (ext === ".html" || ext === ".htm") {
    const h = htmlToText(readFileSync(path, "utf8"));
    return { markdown: h.text, pages: null, tables: 0, title: h.title || null, quality: "text", extractor: "html" };
  }
  if (TEXT.has(ext) || mime.startsWith("text/")) {
    const text = new TextDecoder("utf-8", { fatal: false }).decode(readFileSync(path));
    if (text.includes("\u0000")) throw new Error("this looks like a binary file");
    return { markdown: text, pages: null, tables: 0, title: null, quality: "text", extractor: "text" };
  }
  if ([".pptx", ".xlsx", ".xls", ".epub", ".rtf", ".odt"].includes(ext)) {
    throw new Error(`${ext} files need the extraction worker (install uv: brew install uv, then restart myllama)`);
  }
  throw new Error(`can't read ${ext || "this kind of"} file`);
}

/** PDF text layer with pdfjs (no tables, no OCR): the fallback without the worker. */
async function pdfText(path: string) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(path)), useSystemFonts: true }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    let text = "";
    let lastY: number | null = null;
    for (const item of tc.items as Array<{ str?: string; transform?: number[]; hasEOL?: boolean }>) {
      if (typeof item.str !== "string") continue;
      const y = item.transform?.[5] ?? null;
      if (lastY !== null && y !== null && Math.abs(y - lastY) > 2) text += "\n";
      else if (text && !text.endsWith(" ") && !text.endsWith("\n")) text += " ";
      text += item.str;
      lastY = y;
    }
    pages.push(`<!-- page ${i} -->\n\n${text.trim()}`);
  }
  const meta = (await doc.getMetadata().catch(() => null)) as { info?: { Title?: string } } | null;
  const markdown = pages.join("\n\n");
  return {
    markdown,
    pages: doc.numPages,
    tables: 0,
    title: meta?.info?.Title || null,
    quality: markdown.replace(/<!-- page \d+ -->/g, "").trim().length < 20 * doc.numPages ? "no text layer (scan?)" : "text",
    extractor: "pdfjs",
  };
}

// The optional Python extraction worker (ARCH.md §1.1): services/py-worker, started with `uv run`
// on a Unix socket in the data folder. Without uv (or with extraction.worker: off) uploads fall back
// to TypeScript extraction.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, unlinkSync } from "node:fs";
import { request } from "node:http";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { WorkerStatus } from "@myllama/core";

export const WORKER_DIR = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../../services/py-worker");

/** HTTP over a Unix socket (Node's fetch can't). */
export function socketRequest<T>(socketPath: string, method: string, path: string, body?: unknown, timeoutMs = 120_000): Promise<T> {
  return new Promise((resolveP, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = request(
      { socketPath, method, path, headers: data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {}, timeout: timeoutMs },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (text += c));
        res.on("end", () => {
          let json: unknown = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            /* not JSON */
          }
          if ((res.statusCode ?? 500) >= 400) reject(new Error((json as { detail?: string } | null)?.detail ?? `worker HTTP ${res.statusCode}`));
          else resolveP(json as T);
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("the extraction worker timed out")));
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

/** What an extension adds to the worker's environment (Worker.addRuntime). */
export interface WorkerRuntime {
  /** packages for `uv run --with`, e.g. "pymupdf4llm>=0.0.17" */
  with?: string[];
  env?: Record<string, string>;
}

export class Worker {
  private child: ChildProcess | null = null;
  private restarts = 0;
  private stopped = false;
  status: WorkerStatus = { state: "off" };
  /** optional parts features need besides OCR (ner: GLiNER for name detection) */
  private extraSources: Array<() => string[]> = [];
  private runtimeSources: Array<() => WorkerRuntime> = [];
  readonly socket: string;

  constructor(
    dataDir: string,
    private readonly enabled: () => boolean,
  ) {
    // Unix socket paths are limited to ~104 bytes (macOS); a long data folder falls back to the
    // per-user temp folder (private to this user on macOS)
    const preferred = join(dataDir, "worker.sock");
    this.socket =
      Buffer.byteLength(preferred) < 100 ? preferred : join(tmpdir(), `myllama-${createHash("sha256").update(dataDir).digest("hex").slice(0, 10)}.sock`);
  }

  start(): void {
    if (!this.enabled()) {
      this.status = { state: "off", detail: "turned off (extraction.worker: off)" };
      return;
    }
    if (!existsSync(join(WORKER_DIR, "pyproject.toml"))) {
      this.status = { state: "unavailable", detail: "services/py-worker is missing" };
      return;
    }
    if (spawnSync("uv", ["--version"], { stdio: "ignore" }).status !== 0) {
      this.status = { state: "unavailable", detail: "uv is not installed (brew install uv) — using the built-in extraction" };
      return;
    }
    this.stopped = false;
    this.status = { state: "starting", detail: "starting (the first start installs its Python packages)" };
    try {
      if (existsSync(this.socket)) unlinkSync(this.socket);
    } catch {
      /* stale socket */
    }
    const extras = ["ocr", ...this.extras()].flatMap((x) => ["--extra", x]);
    // packages and settings an extension adds (M35: an optional PDF engine)
    const rt = this.runtimeSources.map((f) => f());
    const withs = rt.flatMap((r) => r.with ?? []).flatMap((p) => ["--with", p]);
    const env = Object.assign({}, ...rt.map((r) => r.env ?? {})) as Record<string, string>;
    const child = spawn("uv", ["run", "--project", WORKER_DIR, ...extras, ...withs, "--quiet", "python", "-m", "myllama_worker", "--socket", this.socket], {
      cwd: WORKER_DIR,
      stdio: ["ignore", "ignore", "pipe"],
      env: { ...process.env, ...env, PYTHONUNBUFFERED: "1" },
    });
    this.child = child;
    let stderr = "";
    child.stderr?.on("data", (c: Buffer) => (stderr = (stderr + c.toString()).slice(-2000)));
    child.on("exit", (code) => {
      // an old process ending after a restart isn't this one
      if (this.child !== child) return;
      this.child = null;
      if (this.stopped) return;
      this.status = { state: "unavailable", detail: `stopped (exit ${code})${stderr ? `: ${stderr.trim().split("\n").pop()}` : ""}` };
      if (this.restarts++ < 3) setTimeout(() => this.start(), 2000 * this.restarts);
    });
    void this.waitReady();
  }

  private async waitReady(): Promise<void> {
    // installing packages on first start can take a few minutes
    for (let i = 0; i < 600 && this.child && !this.stopped; i++) {
      try {
        const h = await socketRequest<WorkerStatus["capabilities"]>(this.socket, "GET", "/health", undefined, 2000);
        this.status = { state: "ready", capabilities: h };
        this.restarts = 0;
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  }

  /** Wait until the worker is ready or has given up (it may be installing its packages). */
  async settled(timeoutMs: number): Promise<void> {
    const until = Date.now() + timeoutMs;
    while (this.status.state === "starting" && Date.now() < until) await new Promise((r) => setTimeout(r, 300));
  }

  get ready(): boolean {
    return this.status.state === "ready";
  }

  handles(ext: string): boolean {
    return this.ready && !!this.status.capabilities?.extensions?.includes(ext.toLowerCase());
  }

  /** A feature needs optional parts installed and loaded (read at each start). */
  addExtras(fn: () => string[]): void {
    this.extraSources.push(fn);
  }

  /**
   * Python packages (`uv run --with`) and environment variables an extension adds to the worker,
   * read at each start. Used by extensions that plug a module into the worker (the PyMuPDF engine).
   */
  addRuntime(fn: () => WorkerRuntime): void {
    this.runtimeSources.push(fn);
  }

  /** the optional parts to start with now */
  extras(): string[] {
    return [...new Set(this.extraSources.flatMap((f) => f()))].sort();
  }

  /** Stop and start again (to load other optional parts). */
  restart(): void {
    this.stop();
    this.restarts = 0;
    this.start();
  }

  /** GLiNER is loaded in the worker (name detection) */
  get ner(): boolean {
    return this.ready && !!this.status.capabilities?.ner;
  }

  /** Kokoro is loaded in the worker (voices) */
  get tts(): boolean {
    return this.ready && !!this.status.capabilities?.tts;
  }

  voices(): Promise<{ voices: Array<{ id: string; lang: string; gender: "female" | "male" }> }> {
    return socketRequest(this.socket, "GET", "/voices", undefined, 60_000);
  }

  /** A sentence or two as WAV (base64), made by Kokoro. */
  speak(text: string, voice: string, speed: number): Promise<{ wav: string; seconds: number }> {
    return socketRequest(this.socket, "POST", "/speak", { text, voice, speed }, 60_000);
  }

  /** trafilatura is loaded in the worker (web pages to Markdown) */
  get page(): boolean {
    return this.ready && !!this.status.capabilities?.page;
  }

  /** A fetched web page's HTML → its main text as Markdown (trafilatura). */
  pageMarkdown(html: string, url: string): Promise<{ markdown: string; title: string | null; date: string | null; extractor: string }> {
    return socketRequest(this.socket, "POST", "/page", { html, url }, 15_000);
  }

  /** text recognition with word boxes is there (images in masking chats, M30) */
  get redact(): boolean {
    return this.ready && !!this.status.capabilities?.redact;
  }

  /** a cross-encoder can rerank library hits (M31) */
  get rerank(): boolean {
    return this.ready && !!this.status.capabilities?.rerank;
  }

  /** A score per passage for a query (higher answers it better). */
  rerankScores(query: string, texts: string[], model: string, labels?: string[]): Promise<{ scores: number[]; model: string; ms: number }> {
    return socketRequest(this.socket, "POST", "/rerank", { query, texts, model, labels }, 5 * 60_000);
  }

  /** The words in an image (base64), with their boxes in pixels. */
  ocrWords(
    data: string,
  ): Promise<{ width: number; height: number; unit: "word" | "line"; words: Array<{ text: string; box: [number, number, number, number]; line: number }> }> {
    return socketRequest(this.socket, "POST", "/ocr-words", { data }, 2 * 60_000);
  }

  /** The image with the boxes painted black (base64 PNG). */
  blackOut(data: string, boxes: Array<[number, number, number, number]>): Promise<{ mime: string; data: string }> {
    return socketRequest(this.socket, "POST", "/redact", { data, boxes }, 2 * 60_000);
  }

  /** Names in a text (GLiNER). */
  findNames(text: string, labels: string[], threshold: number): Promise<{ entities: Array<{ text: string; label: string; score: number }> }> {
    return socketRequest(this.socket, "POST", "/ner", { text, labels, threshold }, 5 * 60_000);
  }

  extract(path: string): Promise<{
    markdown: string;
    pages: number | null;
    tables: number;
    title: string | null;
    quality: string;
    extractor: string;
    ocrPages: number[];
  }> {
    return socketRequest(this.socket, "POST", "/extract", { path }, 15 * 60_000);
  }

  stop(): void {
    this.stopped = true;
    this.child?.kill();
    this.child = null;
  }
}

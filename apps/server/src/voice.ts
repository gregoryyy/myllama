// Voice (DESIGN.md §4.7): dictation. The browser records, this turns the recording into text with
// whisper.cpp on this machine (ffmpeg converts it first), so nothing you say leaves the computer.
// Reading answers aloud happens in the browser (system voices) and needs nothing here.
//   GET  /api/voice              can dictation run here, with which model
//   POST /api/voice/transcribe   multipart "audio" → { text, model, ms }
import type { Transcript, VoiceStatus } from "@myllama/core";
import type { Hono } from "hono";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { cpus, homedir, tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { HttpError, withErrors } from "./chat/http.ts";
import { HOME } from "./config.ts";

const MAX_BYTES = 50 * 1024 * 1024;
/** bigger is better (and slower); the first one found wins */
const MODEL_RANK = ["large-v3-turbo", "large-v3", "large-v2", "large", "medium", "small", "base", "tiny"];

export interface VoiceConfig {
  model: string | null;
  language: string;
}

/** The executable on PATH (or where Homebrew puts it: a server started from a launcher may have a short PATH). */
export function findBinary(name: string, path = process.env.PATH ?? ""): string | null {
  const dirs = [...path.split(delimiter), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].filter(Boolean);
  for (const d of dirs) {
    const p = join(d, name);
    if (existsSync(p)) return p;
  }
  return null;
}

/** The best whisper.cpp model in these folders (ggml-*.bin), largest first. */
export function findModel(dirs: string[]): string | null {
  const found: Array<{ path: string; rank: number }> = [];
  for (const d of dirs) {
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d)) {
      if (!/^ggml-.+\.bin$/.test(f) || f.includes("silero") || f.includes("vad")) continue;
      const name = f.slice(5, -4);
      const rank = MODEL_RANK.findIndex((r) => name === r || name.startsWith(`${r}.`) || name.startsWith(`${r}-`));
      found.push({ path: join(d, f), rank: rank < 0 ? MODEL_RANK.length : rank });
    }
  }
  found.sort((a, b) => a.rank - b.rank || a.path.localeCompare(b.path));
  return found[0]?.path ?? null;
}

/** whisper.cpp's text without its markers for silence and noise ([BLANK_AUDIO], (music), …). */
export function cleanTranscript(out: string): string {
  return out
    .split("\n")
    .map((l) => l.replace(/\[[^\]]*\]|\((?:music|applause|laughter|silence|noise)[^)]*\)|\*[^*]*\*/gi, "").trim())
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function run(cmd: string, args: string[], timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${basename(cmd)}: ${(stderr || err.message).trim().split("\n").slice(-3).join(" ")}`));
      else resolve(stdout);
    });
  });
}

export class Voice {
  /** one transcription at a time: whisper uses every core */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly config: () => VoiceConfig,
    private readonly modelDirs: string[] = [join(HOME, "models"), join(homedir(), ".cache", "whisper"), "/opt/homebrew/share/whisper-cpp", "/usr/local/share/whisper-cpp"],
  ) {}

  private setup(): { whisper: string | null; ffmpeg: string | null; model: string | null; problem: string | null } {
    const whisper = findBinary("whisper-cli");
    const ffmpeg = findBinary("ffmpeg");
    const configured = this.config().model;
    const model = configured ? (existsSync(configured.replace(/^~(?=\/)/, homedir())) ? configured.replace(/^~(?=\/)/, homedir()) : null) : findModel(this.modelDirs);
    const problem = !whisper
      ? "whisper.cpp isn't installed. Install it with: brew install whisper-cpp"
      : !ffmpeg
        ? "ffmpeg isn't installed. Install it with: brew install ffmpeg"
        : !model
          ? configured
            ? `The Whisper model ${configured} doesn't exist (Settings → Voice).`
            : "No Whisper model found. Put a ggml-*.bin model (for example ggml-small.bin) in ~/.myllama/models."
          : null;
    return { whisper, ffmpeg, model, problem };
  }

  status(): VoiceStatus {
    const s = this.setup();
    return { dictation: { available: !s.problem, model: s.model ? basename(s.model) : null, language: this.language(s.model), problem: s.problem } };
  }

  /** English-only models (*.en) can't detect or transcribe other languages */
  private language(model: string | null): string {
    return model && /\.en[.-]|\.en\.bin$/.test(basename(model)) ? "en" : this.config().language;
  }

  transcribe(audio: Uint8Array, ext: string): Promise<Transcript> {
    const job = this.queue.then(() => this.run(audio, ext));
    this.queue = job.catch(() => undefined);
    return job;
  }

  private async run(audio: Uint8Array, ext: string): Promise<Transcript> {
    const s = this.setup();
    if (s.problem) throw new HttpError(503, s.problem);
    const dir = mkdtempSync(join(tmpdir(), "myllama-voice-"));
    const t0 = performance.now();
    try {
      const input = join(dir, `in.${/^[a-z0-9]{1,5}$/.test(ext) ? ext : "webm"}`);
      const wav = join(dir, "in.wav");
      writeFileSync(input, audio);
      await run(s.ffmpeg!, ["-nostdin", "-hide_banner", "-loglevel", "error", "-i", input, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wav], 60_000);
      const threads = String(Math.max(1, Math.min(8, cpus().length - 1)));
      const out = await run(s.whisper!, ["-m", s.model!, "-f", wav, "-l", this.language(s.model), "-t", threads, "-nt", "-np", "-sns"], 300_000);
      return { text: cleanTranscript(out), model: basename(s.model!), ms: Math.round(performance.now() - t0) };
    } catch (err) {
      throw err instanceof HttpError ? err : new HttpError(500, `Couldn't transcribe the recording: ${(err as Error).message}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

const EXT: Record<string, string> = { "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/aac": "aac" };

export function mountVoiceRoutes(app: Hono, voice: Voice): void {
  app.get("/api/voice", (c) => c.json(voice.status()));
  const transcribe = withErrors<null>(async (c) => {
    const form = await c.req.formData().catch(() => null);
    const file = form?.get("audio");
    if (!file || typeof file === "string") throw new HttpError(400, "send the recording as multipart form data (field: audio)");
    if (file.size > MAX_BYTES) throw new HttpError(413, "the recording is too long (50 MB at most)");
    if (!file.size) throw new HttpError(400, "the recording is empty");
    const ext = EXT[file.type.split(";")[0]!.trim()] ?? file.name.split(".").pop()?.toLowerCase() ?? "webm";
    return c.json(await voice.transcribe(new Uint8Array(await file.arrayBuffer()), ext));
  });
  app.post("/api/voice/transcribe", (c) => transcribe(c, null));
}

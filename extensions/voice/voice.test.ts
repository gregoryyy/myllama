import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cleanTranscript, findBinary, findModel, findVadModel, Voice } from "./server/voice.ts";

describe("voice", () => {
  it("picks the largest whisper.cpp model and skips VAD models", () => {
    const a = mkdtempSync(join(tmpdir(), "myllama-voice-a-"));
    const b = mkdtempSync(join(tmpdir(), "myllama-voice-b-"));
    for (const f of ["ggml-base.bin", "ggml-silero-v5.1.2.bin", "notes.txt"]) writeFileSync(join(a, f), "");
    writeFileSync(join(b, "ggml-small.en-q5_1.bin"), "");
    expect(findModel([a, join(a, "missing")])).toBe(join(a, "ggml-base.bin"));
    expect(findModel([a, b])).toBe(join(b, "ggml-small.en-q5_1.bin"));
    expect(findModel([join(a, "missing")])).toBeNull();
  });

  it("finds the newest Silero VAD model", () => {
    const a = mkdtempSync(join(tmpdir(), "myllama-voice-v-"));
    expect(findVadModel([a])).toBeNull();
    for (const f of ["ggml-base.bin", "ggml-silero-v5.1.2.bin", "ggml-silero-v5.10.0.bin"]) writeFileSync(join(a, f), "");
    expect(findVadModel([a, join(a, "missing")])).toBe(join(a, "ggml-silero-v5.10.0.bin"));
  });

  it("removes whisper's markers for silence and noise", () => {
    expect(cleanTranscript(" Hello there.\n [BLANK_AUDIO]\n (music) How are you?\n")).toBe("Hello there. How are you?");
    expect(cleanTranscript("[BLANK_AUDIO]\n")).toBe("");
  });

  it("says what's missing, and uses English for English-only models", () => {
    const dir = mkdtempSync(join(tmpdir(), "myllama-voice-m-"));
    expect(new Voice(() => ({ model: null, language: "auto" }), [dir]).status().dictation.available).toBe(false);
    writeFileSync(join(dir, "ggml-tiny.en.bin"), "");
    const st = new Voice(() => ({ model: null, language: "de" }), [dir]).status().dictation;
    const missing = new Voice(() => ({ model: join(dir, "nope.bin"), language: "auto" }), [dir]).status().dictation.problem;
    if (findBinary("whisper-cli") && findBinary("ffmpeg")) {
      expect(st).toMatchObject({ available: true, model: "ggml-tiny.en.bin", language: "en", problem: null });
      expect(missing).toMatch(/doesn't exist/);
    } else {
      // without whisper.cpp or ffmpeg, that is what it says first (CI, Linux)
      expect(missing).toMatch(/isn't installed/);
    }
  });

  // Runs whisper.cpp for real when this machine has it (and macOS `say` to make the recording).
  const model = findModel([join(process.env.HOME ?? "", ".cache", "whisper")]);
  const can = !!(findBinary("whisper-cli") && findBinary("ffmpeg") && findBinary("say") && model);
  it.skipIf(!can)("transcribes a recording", { timeout: 60_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "myllama-voice-r-"));
    const aiff = join(dir, "hello.aiff");
    execFileSync(findBinary("say")!, ["-o", aiff, "The weather in Paris is sunny today."]);
    const v = new Voice(() => ({ model, language: "en" }));
    const t = await v.transcribe(new Uint8Array(readFileSync(aiff)), "aiff");
    expect(t.text.toLowerCase()).toContain("paris");
    expect(t.model).toMatch(/^ggml-/);
    // a WAV recording (what conversation mode sends) works too
    const wav = join(dir, "hello.wav");
    execFileSync(findBinary("ffmpeg")!, ["-loglevel", "error", "-i", aiff, wav]);
    expect((await v.transcribe(new Uint8Array(readFileSync(wav)), "wav")).text.toLowerCase()).toContain("paris");
  });
});

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Uploads } from "@myllama/retrieval/uploads";
import type { Worker } from "@myllama/retrieval/worker";
import { Store } from "@myllama/store/db";

const worker = { handles: () => false, settled: async () => undefined, status: { state: "off" } } as unknown as Worker;

describe("sound files you attach (M31)", () => {
  it("are transcribed, and stay sound files when they can't be", async () => {
    const base = mkdtempSync(join(tmpdir(), "myllama-m31a-"));
    const up = new Uploads(new Store(join(base, "t.db")).db, base, worker);
    let problem: string | null = null;
    up.transcriber = () => ({ problem: () => problem, transcribe: async () => ({ text: " We meet on Friday at nine. ", model: "ggml-base.bin", ms: 120 }) });
    const memo = up.add("memo.m4a", new Uint8Array([1, 2, 3]), "audio/mp4", { transcribe: true });
    expect(memo.status).toBe("pending");
    expect(await up.ready(memo.sha)).toMatchObject({ status: "ready", kind: "audio", extractor: "whisper.cpp (ggml-base.bin)", error: null });
    expect(up.text(memo.sha)).toBe("We meet on Friday at nine.");
    // a file a tool made, or with nothing to transcribe it: kept as it is
    expect(up.add("speech.wav", new Uint8Array([4]), "audio/wav").status).toBe("ready");
    problem = "whisper.cpp isn't installed";
    expect(up.add("other.mp3", new Uint8Array([5]), "audio/mpeg", { transcribe: true }).status).toBe("ready");
    up.transcriber = () => ({ problem: () => null, transcribe: async () => Promise.reject(new Error("ffmpeg failed")) });
    const bad = up.add("bad.wav", new Uint8Array([6]), "audio/wav", { transcribe: true });
    expect(await up.ready(bad.sha)).toMatchObject({ status: "ready", error: "couldn't transcribe: ffmpeg failed" });
  });
});

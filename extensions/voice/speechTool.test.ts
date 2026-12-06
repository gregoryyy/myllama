import { describe, expect, it } from "vitest";
import type { AttachmentRef } from "@myllama/core";
import type { ExtensionContext } from "@myllama/extension-api/server";
import { pickVoice, speechFileName, speechTool } from "./server/speechTool.ts";

const VOICES = ["af_heart", "am_adam", "bf_emma", "ff_siwis", "if_sara", "jf_alpha"];

function fakeCtx() {
  const spoken: Array<{ text: string; voice: string; speed: number }> = [];
  const stored: Array<{ name: string; bytes: number; mime?: string }> = [];
  const ctx = {
    worker: {
      voices: async () => ({ voices: VOICES.map((id) => ({ id, lang: "x", gender: "female" as const })) }),
      speak: async (text: string, voice: string, speed: number) => {
        spoken.push({ text, voice, speed });
        return { wav: Buffer.from("RIFFdata").toString("base64"), seconds: 2.34 };
      },
    },
    uploads: {
      add: (name: string, data: Uint8Array, mime?: string): AttachmentRef => {
        stored.push({ name, bytes: data.byteLength, mime });
        return { sha: "abc", name, mime: mime ?? "", size: data.byteLength, kind: "audio" };
      },
      text: () => null,
    },
  } as unknown as Pick<ExtensionContext, "worker" | "uploads">;
  return { ctx, spoken, stored };
}

describe("text_to_speech (M25)", () => {
  it("names the file after the first words", () => {
    expect(speechFileName("Welcome to the tour of Lisbon's old town, everyone!")).toBe("speech-welcome-to-the-tour-of-lisbons.wav");
    expect(speechFileName("…")).toBe("speech.wav");
  });

  it("picks the voice asked for, else the language's default, else US English", () => {
    expect(pickVoice("am_adam", undefined, VOICES)).toBe("am_adam");
    expect(pickVoice("nope", "French", VOICES)).toBe("ff_siwis");
    expect(pickVoice(undefined, "british english", VOICES)).toBe("bf_emma");
    expect(pickVoice(undefined, "Klingon", VOICES)).toBe("af_heart");
  });

  it("makes a WAV, keeps it as an upload and hands it back as a file of the call", async () => {
    const t = fakeCtx();
    const tool = speechTool(t.ctx, () => null);
    const r = await tool.run({ text: "Bonjour à tous.", language: "French", speed: 3 }, {} as never);
    expect(t.spoken).toEqual([{ text: "Bonjour à tous.", voice: "ff_siwis", speed: 2 }]);
    expect(t.stored).toEqual([{ name: "speech-bonjour-a-tous.wav", bytes: 8, mime: "audio/wav" }]);
    expect(r).toMatchObject({ summary: "Spoke 2.3 s with ff_siwis", files: [{ name: "speech-bonjour-a-tous.wav", kind: "audio" }] });
    expect(r.content).toContain("plays in your answer");
  });

  it("says why it can't speak, and refuses empty or too long text", async () => {
    const t = fakeCtx();
    expect(await speechTool(t.ctx, () => "Kokoro's model files aren't there").run({ text: "Hi" }, {} as never)).toMatchObject({
      isError: true,
      content: expect.stringContaining("model files"),
    });
    expect(speechTool(t.ctx, () => "not set up").unavailable?.()).toBe("not set up");
    const ok = speechTool(t.ctx, () => null);
    expect((await ok.run({ text: " " }, {} as never)).isError).toBe(true);
    expect((await ok.run({ text: "x".repeat(4001) }, {} as never)).content).toMatch(/too long/);
    expect(t.spoken).toEqual([]);
  });
});

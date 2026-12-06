// text_to_speech (ROAD.md §3 M25): the model turns text into a spoken audio file with Kokoro on this
// computer. The file is kept as an upload and plays in the answer; the model gets its name and length.
import type { BuiltIn, ExtensionContext } from "@myllama/extension-api/server";

/** The first letter of a Kokoro voice is its language; the second whether it's female or male. */
const LANGS: Record<string, string> = {
  a: "US English",
  b: "British English",
  e: "Spanish",
  f: "French",
  h: "Hindi",
  i: "Italian",
  j: "Japanese",
  p: "Brazilian Portuguese",
  z: "Mandarin",
};
const DEFAULT_VOICE: Record<string, string> = {
  a: "af_heart",
  b: "bf_emma",
  e: "ef_dora",
  f: "ff_siwis",
  h: "hf_alpha",
  i: "if_sara",
  j: "jf_alpha",
  p: "pf_dora",
  z: "zf_xiaobei",
};
const MAX_CHARS = 4000;

/** A file name from the first words of the text ("speech-welcome-to-the-tour.wav"). */
export function speechFileName(text: string): string {
  const words = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 6)
    .join("-")
    .slice(0, 48);
  return `speech${words ? `-${words}` : ""}.wav`;
}

/** The voice to use: the one asked for when it exists, else the default for the language asked for, else US English. */
export function pickVoice(asked: unknown, language: unknown, voices: string[]): string {
  if (typeof asked === "string" && voices.includes(asked)) return asked;
  const lang =
    typeof language === "string" ? Object.entries(LANGS).find(([, name]) => name.toLowerCase().includes(language.toLowerCase().trim()))?.[0] : undefined;
  const want = DEFAULT_VOICE[lang ?? "a"]!;
  return voices.includes(want) ? want : (voices.find((v) => v.startsWith(lang ?? "a")) ?? voices[0] ?? "af_heart");
}

export function speechTool(ctx: Pick<ExtensionContext, "worker" | "uploads">, problem: () => string | null): BuiltIn {
  return {
    local: true,
    info: {
      name: "text_to_speech",
      title: "Speech",
      description: "The model makes a spoken audio file from text with Kokoro on this computer (Settings → Voice).",
    },
    unavailable: () => problem() ?? undefined,
    def: {
      name: "text_to_speech",
      description:
        "Turn text into a spoken audio file (WAV) with a voice on this computer; it plays in your answer and the user can download it. " +
        "Use it only when the user asks for audio, a recording or to hear something read out, not to read your own answers aloud. " +
        `Languages: ${Object.values(LANGS).join(", ")}.`,
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: `what to say, plain sentences without Markdown (at most ${MAX_CHARS} characters)` },
          language: { type: "string", description: "the language of the text, e.g. French (default US English)" },
          voice: { type: "string", description: "a Kokoro voice id like af_heart or bm_george, if the user asked for one" },
          speed: { type: "number", description: "0.5 to 2, default 1" },
        },
        required: ["text"],
      },
    },
    async run(args) {
      const text = typeof args.text === "string" ? args.text.trim() : "";
      if (!text) return { content: "Missing text.", summary: "Nothing to say", isError: true };
      if (text.length > MAX_CHARS)
        return {
          content: `The text is too long (${text.length} characters, at most ${MAX_CHARS}); split it into parts.`,
          summary: "Text too long for speech",
          isError: true,
        };
      const why = problem();
      if (why) return { content: `Speech isn't available: ${why}`, summary: "Speech isn't available", isError: true };
      const voices = (await ctx.worker.voices()).voices.map((v) => v.id);
      const voice = pickVoice(args.voice, args.language, voices);
      const speed = typeof args.speed === "number" && Number.isFinite(args.speed) ? Math.min(2, Math.max(0.5, args.speed)) : 1;
      const out = await ctx.worker.speak(text, voice, speed);
      const file = ctx.uploads.add(speechFileName(text), new Uint8Array(Buffer.from(out.wav, "base64")), "audio/wav");
      const secs = Math.round(out.seconds * 10) / 10;
      return {
        content: `Made ${file.name} (${secs} s, voice ${voice}). It plays in your answer; don't repeat the text unless the user wants it.`,
        summary: `Spoke ${secs} s with ${voice}`,
        files: [file],
      };
    },
  };
}

// The voice extension's types, shared by its server and web parts.

/** Voice (GET /api/voice): dictation runs whisper.cpp on this machine. */
export interface VoiceStatus {
  dictation: {
    available: boolean;
    /** the whisper.cpp model in use (file name) */
    model: string | null;
    /** auto, or a language code */
    language: string;
    /** why dictation can't run, and how to fix it */
    problem: string | null;
    /** the Silero VAD model whisper uses to skip silence and noise (file name), if there is one (M24) */
    vad?: string | null;
  };
  /** neural voices on this computer (M24) */
  speech?: {
    kokoro: { available: boolean; detail: string | null; problem: string | null; voices: KokoroVoice[] };
  };
}

export interface KokoroVoice {
  /** e.g. af_heart: the first letter is the language, the second f/m */
  id: string;
  /** en-us, en-gb, es, fr-fr, hi, it, ja, pt-br, cmn */
  lang: string;
  gender: "female" | "male";
}

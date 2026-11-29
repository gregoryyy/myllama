// Voice (DESIGN.md §4.7): dictation with whisper.cpp, and Kokoro's voices from the Python worker for
// reading answers aloud and conversation mode (M24).
import { defineExtension } from "@myllama/extension-api/server";
import { KOKORO_DIR, kokoroFiles, modelDirsFor, mountVoiceRoutes, Voice, type Speaker } from "./voice.ts";

let voice: Voice;

export default defineExtension({
  init(ctx) {
    const { worker } = ctx;
    // Kokoro runs in the Python worker once its model files are there (M24)
    worker.addExtras(() => (kokoroFiles() ? ["tts"] : []));
    const speaker: Speaker = {
      problem: () =>
        !kokoroFiles()
          ? `Kokoro's model files aren't in ${KOKORO_DIR} (kokoro-v1.0.onnx and voices-v1.0.bin from the kokoro-onnx releases).`
          : worker.status.state === "starting"
            ? "The Python worker is starting (the first start installs Kokoro)."
            : !worker.ready
              ? `The Python worker isn't running${worker.status.detail ? `: ${worker.status.detail}` : ""}.`
              : !worker.tts
                ? "The Python worker runs without Kokoro: restart it (Settings → Services)."
                : null,
      detail: () => worker.status.capabilities?.tts ?? null,
      voices: async () => (await worker.voices()).voices,
      speak: async (text, v, speed) => new Uint8Array(Buffer.from((await worker.speak(text, v, speed)).wav, "base64")),
    };
    voice = new Voice(() => ctx.config().voice, modelDirsFor(ctx.home), speaker);
  },
  services: () => [
    {
      id: "whisper",
      title: "whisper.cpp (dictation)",
      kind: "command",
      status: () => {
        const d = voice.status().dictation;
        return { state: d.available ? "ready" : "unavailable", detail: d.available ? `${d.model}, language ${d.language}${d.vad ? `, ${d.vad}` : ""}` : (d.problem ?? undefined) };
      },
    },
    {
      id: "kokoro",
      title: "Kokoro (voices)",
      kind: "command",
      status: () => {
        const p = voice.speaker?.problem() ?? null;
        return { state: p ? "unavailable" : "ready", detail: p ?? voice.speaker?.detail() ?? undefined };
      },
    },
  ],
  routes: (app) => mountVoiceRoutes(app, voice),
});

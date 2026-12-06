// Settings → Voice: dictation (whisper.cpp on this machine: its model and the spoken language, in
// config.yaml), reading answers aloud (a voice and speed, kept in this browser; system voices or
// Kokoro's), and conversation mode (M24).
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { IconAlert, IconCheck } from "@myllama/ui/icons";
import { btn, input } from "@myllama/ui/ui";
import { api } from "./api.ts";
import { canSpeak, kokoroVoices, readAloudSettings, saveReadAloudSettings, speak, stopSpeaking, voices, type ReadAloudSettings } from "./speech.ts";

const LANGUAGES: Array<[string, string]> = [
  ["auto", "Detect it"],
  ["en", "English"],
  ["de", "German"],
  ["fr", "French"],
  ["es", "Spanish"],
  ["it", "Italian"],
  ["nl", "Dutch"],
  ["pt", "Portuguese"],
  ["pl", "Polish"],
  ["sv", "Swedish"],
  ["ja", "Japanese"],
  ["zh", "Chinese"],
];

const SAMPLE = "This is how answers will sound when you have them read aloud.";

function useVoices(): SpeechSynthesisVoice[] {
  const [list, setList] = useState(voices);
  useEffect(() => {
    if (!canSpeak()) return;
    const update = () => setList(voices());
    speechSynthesis.addEventListener("voiceschanged", update);
    update();
    return () => speechSynthesis.removeEventListener("voiceschanged", update);
  }, []);
  return list;
}

export function VoiceTab() {
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ["voice"], queryFn: api.voice });
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  const cfg = ((settings.data?.config as { voice?: { model?: string; language?: string } } | undefined)?.voice ?? {}) as { model?: string; language?: string };
  const [model, setModel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const save = async (path: string, value: unknown) => {
    setError(null);
    try {
      qc.setQueryData(["settings"], await api.patchSettings("config", [{ path: ["voice", path], value }]));
      await qc.invalidateQueries({ queryKey: ["voice"] });
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    }
  };
  const d = status.data?.dictation;

  const all = useVoices();
  const [ra, setRa] = useState<ReadAloudSettings>(readAloudSettings);
  const update = (next: ReadAloudSettings) => {
    setRa(next);
    saveReadAloudSettings(next);
  };
  const local = all.filter((v) => v.localService);
  const online = all.filter((v) => !v.localService);
  const chosen = all.find((v) => v.voiceURI === ra.voice);
  const kokoro = status.data?.speech?.kokoro;
  const kVoices = kokoro?.voices.length ? kokoro.voices : kokoroVoices();
  const LANG_NAME: Record<string, string> = {
    "en-us": "American English",
    "en-gb": "British English",
    es: "Spanish",
    "fr-fr": "French",
    hi: "Hindi",
    it: "Italian",
    ja: "Japanese",
    "pt-br": "Portuguese (Brazil)",
    cmn: "Chinese",
  };

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-3">
        <h2 className="font-medium">Dictation</h2>
        <p className="text-sm text-neutral-500">
          The microphone in the composer records what you say and turns it into text with whisper.cpp on this computer: the recording never leaves it. The text
          goes into the message box for you to check; nothing is sent by itself. Click the microphone again to stop, or press Escape to throw the recording
          away.
        </p>
        {d && (
          <div
            className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-sm ${
              d.available
                ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
                : "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300"
            }`}
          >
            {d.available ? <IconCheck size={16} className="mt-0.5 shrink-0" /> : <IconAlert size={16} className="mt-0.5 shrink-0" />}
            <span>{d.available ? `Ready, with ${d.model}${d.vad ? `; ${d.vad} skips silence and noise` : ""}.` : d.problem}</span>
          </div>
        )}
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Spoken language</span>
          <select
            className={`${input} w-56`}
            value={cfg.language ?? "auto"}
            onChange={(e) => void save("language", e.target.value)}
            disabled={d?.language === "en" && /\.en[.-]|\.en\.bin$/.test(d.model ?? "")}
          >
            {LANGUAGES.map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
          <span className="text-xs text-neutral-500">
            {d?.model && /\.en[.-]|\.en\.bin$/.test(d.model)
              ? "This model only knows English."
              : "Detecting works well for a sentence or more; for a few words, set the language."}
          </span>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Whisper model</span>
          <span className="flex gap-2">
            <input
              className={`${input} flex-1 font-mono`}
              value={model ?? cfg.model ?? ""}
              placeholder="Found automatically"
              onChange={(e) => setModel(e.target.value)}
              aria-label="Whisper model file"
            />
            {model !== null && model !== (cfg.model ?? "") && (
              <button type="button" className={btn} onClick={() => void save("model", model.trim() || null).then((ok) => ok && setModel(null))}>
                Save
              </button>
            )}
          </span>
          <span className="text-xs text-neutral-500">
            A whisper.cpp model file (ggml-*.bin). Left empty, myllama uses the largest one in ~/.myllama/models or ~/.cache/whisper. Bigger models make fewer
            mistakes and take longer: base is fast, small is a good balance, large-v3-turbo is the most accurate. Models are on
            huggingface.co/ggerganov/whisper.cpp.
          </span>
        </label>
        {error && <p className="text-sm text-red-600">{error}</p>}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="font-medium">Read aloud</h2>
        <p className="text-sm text-neutral-500">
          The speaker under an answer reads it with a voice from this browser; code, tables and links are left out. These choices are kept in this browser.
        </p>
        <div
          className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-sm ${
            kokoro?.available
              ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
              : "border-neutral-200 text-neutral-600 dark:border-neutral-800 dark:text-neutral-400"
          }`}
        >
          {kokoro?.available ? <IconCheck size={16} className="mt-0.5 shrink-0" /> : <IconAlert size={16} className="mt-0.5 shrink-0" />}
          <span>
            {kokoro?.available
              ? `Kokoro is ready: ${kVoices.length} neural voices that run on this computer (English, French, Spanish, Italian, Portuguese, Japanese, Chinese, Hindi).`
              : `Kokoro's neural voices aren't available: ${kokoro?.problem ?? "unknown"} The system voices are used.`}
          </span>
        </div>
        {kokoro?.available && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={ra.kokoro} onChange={(e) => update({ ...ra, kokoro: e.target.checked })} />
            With the automatic voice, use Kokoro when it speaks the answer's language (else a system voice)
          </label>
        )}
        {!canSpeak() ? (
          <p className="text-sm text-amber-700">This browser can't speak.</p>
        ) : (
          <>
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">Voice</span>
              <select className={`${input} w-80`} value={ra.voice ?? ""} onChange={(e) => update({ ...ra, voice: e.target.value || null })}>
                <option value="">Automatic (in the answer's language)</option>
                {kVoices.length > 0 && (
                  <optgroup label="Kokoro (on this computer, neural)">
                    {kVoices.map((v) => (
                      <option key={v.id} value={`kokoro:${v.id}`}>
                        {v.id.slice(3).replace(/^./, (c) => c.toUpperCase())} ({LANG_NAME[v.lang] ?? v.lang}, {v.gender})
                      </option>
                    ))}
                  </optgroup>
                )}
                {local.length > 0 && (
                  <optgroup label="On this computer">
                    {local.map((v) => (
                      <option key={v.voiceURI} value={v.voiceURI}>
                        {v.name} ({v.lang})
                      </option>
                    ))}
                  </optgroup>
                )}
                {online.length > 0 && (
                  <optgroup label="Online (the text is sent to the voice's service)">
                    {online.map((v) => (
                      <option key={v.voiceURI} value={v.voiceURI}>
                        {v.name} ({v.lang})
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
              {chosen && !chosen.localService && (
                <span className="text-xs text-amber-700 dark:text-amber-400">This voice sends what it reads to an online service, names included.</span>
              )}
              <span className="text-xs text-neutral-500">
                On a Mac, more and better voices (Premium, Enhanced) are in System Settings → Accessibility → Spoken Content → System voice → Manage Voices.
              </span>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">Speed: {ra.rate.toFixed(2).replace(/0$/, "")}×</span>
              <input
                type="range"
                min={0.5}
                max={2}
                step={0.05}
                value={ra.rate}
                onChange={(e) => update({ ...ra, rate: Number(e.target.value) })}
                className="w-80"
                aria-label="Speed"
              />
            </label>
            <div className="flex gap-2">
              <button type="button" className={btn} onClick={() => speak("voice-sample", SAMPLE, ra)}>
                Try it
              </button>
              <button type="button" className={btn} onClick={stopSpeaking}>
                Stop
              </button>
            </div>
          </>
        )}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="font-medium">Conversation mode</h2>
        <p className="text-sm text-neutral-500">
          The Talk button next to the microphone starts a spoken conversation, hands-free. Speak and pause: what you said is transcribed on this computer and
          sent, and the answer is read aloud while it is written, with the voice above. Then it listens again. Talk over an answer that is still being written
          to steer it; over one that is only being read, to stop it and say something new. “Stop” stops the reading. Escape or End finishes the conversation.
        </p>
        <p className="text-sm text-neutral-500">
          Headphones work best. With speakers, the microphone also hears the answer: myllama then needs you to speak louder than it, and ignores what it hears
          of its own reading.
        </p>
      </section>
    </div>
  );
}

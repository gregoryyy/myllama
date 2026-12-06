// Dictation: record from the microphone, then have the server turn it into text (whisper.cpp on this
// machine). Click to start, click again to stop and transcribe; Escape throws the recording away.
import { useEffect, useRef, useState } from "react";
import { api } from "./api.ts";

export type DictationState = "idle" | "starting" | "recording" | "transcribing";

/** A recording format this browser can make (Chrome and Firefox: WebM/Opus; Safari: MP4/AAC). */
function mimeType(): string | undefined {
  for (const t of ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"]) if (MediaRecorder.isTypeSupported?.(t)) return t;
  return undefined;
}

export function useDictation(onText: (text: string) => void) {
  const [state, setState] = useState<DictationState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [seconds, setSeconds] = useState(0);
  /** microphone level 0…1, for the button's ring */
  const [level, setLevel] = useState(0);
  const rec = useRef<{ recorder: MediaRecorder; stream: MediaStream; audio: AudioContext | null; timer: number; raf: number; discard: boolean } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  const release = () => {
    const r = rec.current;
    if (!r) return;
    clearInterval(r.timer);
    cancelAnimationFrame(r.raf);
    for (const t of r.stream.getTracks()) t.stop();
    void r.audio?.close().catch(() => undefined);
    rec.current = null;
    setLevel(0);
  };

  const start = async () => {
    if (state !== "idle") return;
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("This browser can't record audio.");
      return;
    }
    setState("starting");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (err) {
      setState("idle");
      const name = (err as DOMException).name;
      setError(
        name === "NotAllowedError"
          ? "Microphone access is blocked. Allow it for this site in the browser's settings."
          : name === "NotFoundError"
            ? "No microphone found."
            : (err as Error).message,
      );
      return;
    }
    const type = mimeType();
    const recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    let audio: AudioContext | null = null;
    let raf = 0;
    try {
      audio = new AudioContext();
      const analyser = audio.createAnalyser();
      analyser.fftSize = 512;
      audio.createMediaStreamSource(stream).connect(analyser);
      const buf = new Uint8Array(analyser.fftSize);
      const tick = () => {
        analyser.getByteTimeDomainData(buf);
        let peak = 0;
        for (const v of buf) peak = Math.max(peak, Math.abs(v - 128) / 128);
        setLevel((l) => l * 0.6 + Math.min(1, peak * 2.5) * 0.4);
        raf = requestAnimationFrame(tick);
        if (rec.current) rec.current.raf = raf;
      };
      raf = requestAnimationFrame(tick);
    } catch {
      /* no level meter: recording still works */
    }
    const t0 = Date.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - t0) / 1000)), 250);
    rec.current = { recorder, stream, audio, timer, raf, discard: false };
    recorder.onstop = async () => {
      const discard = rec.current?.discard ?? true;
      release();
      if (discard || !chunks.length) {
        setState("idle");
        return;
      }
      setState("transcribing");
      const ac = new AbortController();
      abort.current = ac;
      try {
        const t = await api.transcribe(new Blob(chunks, { type: recorder.mimeType || type || "audio/webm" }), ac.signal);
        if (t.text) onTextRef.current(t.text);
        else setError("Nothing was heard. Check the microphone and speak a little closer.");
      } catch (err) {
        if (!ac.signal.aborted) setError((err as Error).message);
      } finally {
        abort.current = null;
        setState("idle");
      }
    };
    recorder.start(1000);
    setSeconds(0);
    setState("recording");
  };

  /** stop recording and transcribe */
  const stop = () => {
    if (rec.current && rec.current.recorder.state !== "inactive") rec.current.recorder.stop();
  };

  /** throw the recording (or the running transcription) away */
  const cancel = () => {
    if (rec.current) {
      rec.current.discard = true;
      if (rec.current.recorder.state !== "inactive") rec.current.recorder.stop();
      else release();
    }
    abort.current?.abort();
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: on unmount; cancel uses only refs and a state setter
  useEffect(() => () => cancel(), []);

  return { state, error, clearError: () => setError(null), seconds, level, start, stop, cancel };
}

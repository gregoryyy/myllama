// The composer's microphone: dictate a message (transcribed on this machine with whisper.cpp). The text
// goes into the box for you to check and send; nothing is sent by itself.
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { IconMic, IconStop } from "@myllama/ui/icons";
import { navigate } from "@myllama/ui/router";
import { api } from "./api.ts";
import { useDictation } from "./useDictation.ts";

export function DictateButton({ onText, onError }: { onText: (text: string) => void; onError: (message: string | null) => void }) {
  const voice = useQuery({ queryKey: ["voice"], queryFn: api.voice, staleTime: 60_000 });
  const d = useDictation(onText);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reports when the error changes; onError is a state setter
  useEffect(() => onError(d.error), [d.error]);
  // Escape throws a recording away
  // biome-ignore lint/correctness/useExhaustiveDependencies: cancel uses only refs, so the copy from when recording began is right
  useEffect(() => {
    if (d.state !== "recording" && d.state !== "transcribing") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        d.cancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [d.state]);

  const status = voice.data?.dictation;
  if (!status) return null;
  const base = "flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full text-sm";
  if (!status.available)
    return (
      <button
        type="button"
        onClick={() => navigate("/settings/voice")}
        title={`Dictation isn't set up: ${status.problem ?? ""} (opens Settings → Voice)`}
        aria-label="Dictation isn't set up"
        className={`${base} w-8 text-neutral-400 opacity-50 hover:bg-neutral-100 hover:opacity-100 dark:hover:bg-neutral-800`}
      >
        <IconMic size={17} />
      </button>
    );
  if (d.state === "recording") {
    const m = Math.floor(d.seconds / 60);
    const s = String(d.seconds % 60).padStart(2, "0");
    return (
      <button
        type="button"
        onClick={d.stop}
        title="Stop and transcribe (Escape throws it away)"
        aria-label="Stop dictation"
        className={`${base} bg-red-50 pl-2 pr-3 text-red-700 dark:bg-red-950/50 dark:text-red-300`}
      >
        <span className="relative flex h-5 w-5 items-center justify-center">
          <span
            className="absolute inset-0 rounded-full bg-red-500/25 transition-transform duration-75"
            style={{ transform: `scale(${0.6 + d.level * 0.9})` }}
          />
          <IconStop size={10} className="relative" />
        </span>
        <span className="tabular-nums">
          {m}:{s}
        </span>
      </button>
    );
  }
  if (d.state === "transcribing")
    return (
      <button
        type="button"
        onClick={d.cancel}
        title="Transcribing on this computer (Escape cancels)"
        aria-label="Transcribing"
        className={`${base} px-3 text-neutral-500`}
      >
        <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-neutral-300 border-t-neutral-600 dark:border-neutral-600 dark:border-t-neutral-300" />
        Transcribing
      </button>
    );
  return (
    <button
      type="button"
      onClick={() => {
        onError(null);
        void d.start();
      }}
      disabled={d.state === "starting"}
      title={`Dictate (transcribed on this computer with ${status.model ?? "Whisper"})`}
      aria-label="Dictate"
      className={`${base} w-8 text-neutral-500 hover:bg-neutral-100 disabled:opacity-50 dark:hover:bg-neutral-800`}
    >
      <IconMic size={17} />
    </button>
  );
}

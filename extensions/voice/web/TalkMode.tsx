// Conversation mode's controls (M24): the Talk button in the composer, and the bar above it that says
// what is happening (listening, hearing you, thinking, speaking) and what it last heard.
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { IconTalk } from "@myllama/ui/icons";
import { api } from "./api.ts";
import type { Heard, TalkState } from "./useConversation.ts";

const LABEL: Record<TalkState, string> = {
  off: "",
  starting: "Opening the microphone…",
  listening: "Listening",
  hearing: "Hearing you…",
  transcribing: "Transcribing…",
  thinking: "Thinking…",
  speaking: "Speaking",
};

const AS: Record<Heard["as"], string> = {
  sent: "You said",
  steered: "Steered the answer with",
  stopped: "Stopped reading",
  ignored: "Heard the speaker, ignored",
};

export function TalkButton({ on, onStart, onEnd }: { on: boolean; onStart: () => void; onEnd: () => void }) {
  const voice = useQuery({ queryKey: ["voice"], queryFn: api.voice, staleTime: 60_000 });
  const d = voice.data?.dictation;
  if (!d?.available) return null;
  return (
    <button
      type="button"
      onClick={on ? onEnd : onStart}
      aria-pressed={on}
      title={
        on ? "End the conversation (Escape)" : "Talk: a spoken conversation, hands-free. Speak, pause, and the answer is read aloud; talk over it to steer it."
      }
      aria-label={on ? "End conversation" : "Talk"}
      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm ${on ? "bg-emerald-600 text-white" : "text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"}`}
    >
      <IconTalk size={17} />
    </button>
  );
}

export function TalkBar({
  state,
  heard,
  level,
  error,
  onEnd,
}: {
  state: TalkState;
  heard: Heard | null;
  level: number;
  error: string | null;
  onEnd: () => void;
}) {
  // Escape ends it, unless you're typing somewhere
  useEffect(() => {
    if (state === "off") return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === "Escape" && !t.closest("input, textarea, [contenteditable=true]")) onEnd();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state, onEnd]);
  if (state === "off") return error ? <p className="mb-2 text-sm text-red-600">{error}</p> : null;
  const live = state === "listening" || state === "hearing";
  return (
    <div
      role="status"
      aria-live="polite"
      className="mb-2 flex items-center gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-sm dark:border-emerald-900 dark:bg-emerald-950/30"
    >
      <span className="relative flex size-8 shrink-0 items-center justify-center">
        <span
          className={`absolute inset-0 rounded-full ${state === "speaking" ? "bg-sky-400/40" : state === "thinking" || state === "transcribing" ? "animate-pulse bg-neutral-400/30" : "bg-emerald-500/30"}`}
          style={live ? { transform: `scale(${0.55 + level * 0.8})`, transition: "transform 60ms linear" } : undefined}
        />
        <IconTalk size={15} className="relative text-emerald-800 dark:text-emerald-300" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="font-medium text-emerald-900 dark:text-emerald-200">{LABEL[state]}</div>
        <div className="truncate text-xs text-neutral-600 dark:text-neutral-400">
          {error ? (
            <span className="text-red-600">{error}</span>
          ) : heard ? (
            <>
              {AS[heard.as]}
              {heard.as !== "stopped" && <>: “{heard.text}”</>}
            </>
          ) : state === "speaking" ? (
            "Talk over the answer to steer it, or say “stop”."
          ) : (
            "Speak, then pause. Escape ends the conversation."
          )}
        </div>
      </div>
      <button
        type="button"
        onClick={onEnd}
        className="rounded-full border border-emerald-300 px-3 py-1 text-xs text-emerald-900 hover:bg-emerald-100 dark:border-emerald-800 dark:text-emerald-200 dark:hover:bg-emerald-900/40"
      >
        End
      </button>
    </div>
  );
}

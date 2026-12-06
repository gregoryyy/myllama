// Voice in the browser (DESIGN.md §2.7): the microphone and Talk buttons in the composer, the talk bar
// above it, "read aloud" on answers, and Settings → Voice. Reading stops when you leave the chat.
import { defineWebExtension, type ChatSlotProps, type ComposerSlotProps, type MessageSlotProps } from "@myllama/extension-api/web";
import { IconSpeaker } from "@myllama/ui/icons";
import { messageAction } from "@myllama/ui/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { api } from "./api.ts";
import { DictateButton } from "./DictateButton.tsx";
import { canSpeak, setKokoroVoices, stopSpeaking, useReadAloud } from "./speech.ts";
import { TalkBar, TalkButton } from "./TalkMode.tsx";
import { useConversation } from "./useConversation.ts";
import { VoiceTab } from "./VoiceTab.tsx";

/** Kokoro's voices, for reading aloud (M24); the worker may still be starting, so look again later. */
function Voices() {
  const voice = useQuery({
    queryKey: ["voice"],
    queryFn: api.voice,
    staleTime: 60_000,
    refetchInterval: (q) => (q.state.data?.speech?.kokoro.problem?.includes("starting") ? 10_000 : false),
  });
  useEffect(() => setKokoroVoices(voice.data?.speech?.kokoro.voices ?? []), [voice.data]);
  return null;
}

/** Read the answer aloud with a voice on this computer; pressed again, stop. */
function ReadAloudButton({ id, text }: { id: string; text: string }) {
  const r = useReadAloud(id, text);
  return (
    <button
      type="button"
      title={r.speaking ? "Stop reading" : "Read aloud"}
      aria-label={r.speaking ? "Stop reading" : "Read aloud"}
      aria-pressed={r.speaking}
      onClick={r.toggle}
      className={r.speaking ? `${messageAction} !text-teal-600 !opacity-100 dark:!text-teal-400` : messageAction}
    >
      <IconSpeaker size={15} className={r.speaking ? "animate-pulse" : undefined} />
    </button>
  );
}

function useVoiceChat(p: ChatSlotProps) {
  // reading aloud stops when you leave the chat (not when a new chat gets its id)
  const spokenIn = useRef(p.conversationId);
  useEffect(() => {
    if (spokenIn.current !== null && spokenIn.current !== p.conversationId) stopSpeaking();
    spokenIn.current = p.conversationId;
  }, [p.conversationId]);
  useEffect(() => () => stopSpeaking(), []);
  // conversation mode (M24): spoken turns in, answers read aloud while they're written
  const talk = useConversation({
    conversationId: p.conversationId,
    live: p.live,
    busy: p.busy,
    send: (t) => p.send(t, { spoken: true }),
    steer: p.steer,
    answerText: p.answerText,
  });
  return {
    aboveComposer: <TalkBar state={talk.state} heard={talk.heard} level={talk.level} error={talk.error} onEnd={talk.end} />,
    composer: (c: ComposerSlotProps) => ({
      end: (
        <>
          <DictateButton onText={c.insertText} onError={c.setError} />
          <TalkButton on={talk.on} onStart={() => void talk.start()} onEnd={talk.end} />
        </>
      ),
    }),
    message: (m: MessageSlotProps) =>
      !m.live && m.node.role === "assistant" && m.text && canSpeak() ? { actions: <ReadAloudButton id={`node-${m.node.id}`} text={m.text} /> } : null,
  };
}

export default defineWebExtension({
  settingsTabs: [{ id: "voice", label: "Voice", after: "memory", Component: VoiceTab }],
  App: Voices,
  useChat: useVoiceChat,
});

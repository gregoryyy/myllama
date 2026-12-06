// Conversation mode (DESIGN.md §2.7, M24): talk with the model hands-free. myllama listens; when you
// pause, what you said is transcribed on this computer and sent; the answer is read aloud while it is
// written; then it listens again. Talking over an answer that is still being written steers it (like
// ⌘↵); over one that is only being read, it stops reading and sends what you said. "Stop" stops the
// reading. What the microphone hears of the speaker itself is recognised and ignored.
import { useEffect, useRef, useState } from "react";
import type { LiveAnswer as Live } from "@myllama/extension-api/web";
import { api } from "./api.ts";
import { listen, type DetectorEvent, type Listener } from "./listen.ts";
import { isEcho, readAloudSettings, startReading, stopSpeaking, type Reader } from "./speech.ts";

export type TalkState = "off" | "starting" | "listening" | "hearing" | "transcribing" | "thinking" | "speaking";
export interface Heard {
  text: string;
  /** what became of it */
  as: "sent" | "steered" | "stopped" | "ignored";
}

const STOP = /^(?:stop|stopp|halt|pause|enough|that'?s enough|be quiet|quiet|sei still|ruhe|arrête|basta|silence)[.!]*$/i;
/** what Whisper makes of noise when there's nothing to hear */
const JUNK = /^(?:thank you|thanks for watching|thank you for watching|you|bye|untertitel.*|sous-titres.*)[.!]*$/i;

export function useConversation(o: {
  conversationId: string | null;
  live: Live | null;
  busy: boolean;
  send: (text: string) => void;
  steer: (text: string) => void;
  /** the saved text of an answer (a short one can arrive whole as it finishes, never seen streaming) */
  answerText: (nodeId: string) => string | null;
}) {
  const [state, setState] = useState<TalkState>("off");
  const [heard, setHeard] = useState<Heard | null>(null);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const listener = useRef<Listener | null>(null);
  const reader = useRef<Reader | null>(null);
  const readingNode = useRef<string | null>(null);
  const lastText = useRef("");
  /** steering marks the answer had when you last steered it (reading waits for the next one) */
  const steersSeen = useRef<number | null>(null);
  const oRef = useRef(o);
  oRef.current = o;
  const stateRef = useRef(state);
  stateRef.current = state;

  const answering = () => oRef.current.busy || !!reader.current?.active;
  /** after an answer (or nothing to do): listen again */
  const settle = () => {
    if (stateRef.current === "off" || stateRef.current === "starting") return;
    if (!answering()) setState("listening");
  };

  const utterance = async (wav: Blob) => {
    const during = answering();
    if (!during) setState("transcribing");
    let text = "";
    try {
      text = (await api.transcribe(wav)).text.trim();
    } catch (err) {
      setError((err as Error).message);
    }
    reader.current?.duck(false);
    if (stateRef.current === "off") return;
    if (!/\p{L}/u.test(text) || JUNK.test(text)) return settle();
    if (during) {
      if (isEcho(text)) {
        setHeard({ text, as: "ignored" });
        return;
      }
      if (STOP.test(text)) {
        reader.current = null;
        stopSpeaking();
        setHeard({ text, as: "stopped" });
        return settle();
      }
      if (oRef.current.busy && oRef.current.live) {
        oRef.current.steer(text);
        // stop reading until the answer takes it in, then read on from there
        steersSeen.current = oRef.current.live.steers?.length ?? 0;
        reader.current?.hold();
        setHeard({ text, as: "steered" });
        return;
      }
      reader.current = null;
      stopSpeaking();
    }
    setHeard({ text, as: "sent" });
    setError(null);
    setState("thinking");
    oRef.current.send(text);
  };

  const onEvent = (e: DetectorEvent, wav?: Blob) => {
    if (e.type === "start") {
      if (answering()) reader.current?.duck(true);
      else if (stateRef.current === "listening") setState("hearing");
    } else if (e.type === "discard") {
      reader.current?.duck(false);
      if (stateRef.current === "hearing") setState("listening");
    } else if (wav) void utterance(wav);
  };

  const start = async () => {
    if (stateRef.current !== "off") return;
    setError(null);
    setHeard(null);
    setState("starting");
    try {
      listener.current = await listen({ event: (e, wav) => onEvent(e, wav), level: setLevel });
      setState(answering() ? "speaking" : "listening");
    } catch (err) {
      setError((err as Error).message);
      setState("off");
    }
  };

  const end = () => {
    listener.current?.stop();
    listener.current = null;
    reader.current = null;
    readingNode.current = null;
    stopSpeaking();
    setLevel(0);
    setState("off");
  };

  // read the answer aloud while it's written
  const l = o.live;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs only when the listed values change, on purpose
  useEffect(() => {
    if (state === "off" || state === "starting" || !l) return;
    if (l.nodeId !== readingNode.current) {
      readingNode.current = l.nodeId;
      lastText.current = "";
      const r = startReading(`talk-${l.nodeId}`, readAloudSettings(), () => {
        if (reader.current === r) reader.current = null;
        settle();
      });
      reader.current = r;
      if (stateRef.current === "listening" || stateRef.current === "hearing") setState("thinking");
    }
    // the answer took your steering: read on from there
    const marks = l.steers ?? [];
    if (steersSeen.current !== null && marks.length > steersSeen.current) {
      steersSeen.current = null;
      reader.current?.resumeFrom(l.text.slice(0, marks.at(-1)!.at));
    }
    if (l.text !== lastText.current || l.stopReason !== undefined) {
      lastText.current = l.text;
      reader.current?.update(l.text, l.stopReason !== undefined);
      if (l.text && stateRef.current === "thinking") setState("speaking");
    }
  }, [l?.nodeId, l?.text, l?.stopReason, l?.steers?.length, state]);

  // the answer is done (its live state is gone): read the rest, then listen again
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs only when the listed values change, on purpose
  useEffect(() => {
    if (o.busy || stateRef.current === "off") return;
    if (readingNode.current) {
      const saved = oRef.current.answerText(readingNode.current) ?? lastText.current;
      readingNode.current = null;
      reader.current?.update(saved, true);
      // it ended without taking your steering (it goes out as the next message): nothing more of this one to read
      if (steersSeen.current !== null) {
        steersSeen.current = null;
        reader.current?.resumeFrom(saved);
      }
    }
    settle();
  }, [o.busy]);

  // stricter speech detection while an answer is read aloud
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs only when the listed values change, on purpose
  useEffect(() => {
    if (state === "off") return;
    const t = setInterval(() => {
      if (listener.current) listener.current.detector.bargeIn = answering();
    }, 150);
    return () => clearInterval(t);
  }, [state]);

  // another chat ends it (a new chat getting its id doesn't)
  const prevConv = useRef(o.conversationId);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs only when the listed values change, on purpose
  useEffect(() => {
    const prev = prevConv.current;
    prevConv.current = o.conversationId;
    if (prev !== null && prev !== o.conversationId && stateRef.current !== "off") end();
  }, [o.conversationId]);

  useEffect(() => () => listener.current?.stop(), []);

  return { state, heard, level, error, start, end, on: state !== "off" };
}

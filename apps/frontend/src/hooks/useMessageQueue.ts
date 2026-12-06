// Messages written while an answer runs. Queued ones wait and go out one by one after it; steering
// ones join the running answer (POST /api/nodes/:id/steer) and, if it ends before taking them, are
// queued instead so nothing you wrote is lost. The queue is kept per chat in this browser.
import { useEffect, useRef, useState } from "react";
import { api } from "../api.ts";
import { storage } from "../util.ts";

export interface QueuedMessage {
  id: string;
  text: string;
}

const key = (conversationId: string | null) => `myllama.queue.${conversationId ?? "new"}`;

function load(conversationId: string | null): QueuedMessage[] {
  try {
    const v = JSON.parse(storage.get(key(conversationId)) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is QueuedMessage => typeof x?.id === "string" && typeof x?.text === "string") : [];
  } catch {
    return [];
  }
}

export function useMessageQueue(o: {
  conversationId: string | null;
  /** an answer is running here */
  busy: boolean;
  /** the running answer, for steering */
  liveNodeId: string | null;
  /** how the last run ended: the queue only moves on by itself after an answer that finished */
  lastOutcome: "done" | "aborted" | "error" | null;
  send: (text: string) => void;
  setActionError: (msg: string | null) => void;
}) {
  const { conversationId, busy, liveNodeId, lastOutcome, send, setActionError } = o;
  const [queue, setQueue] = useState<QueuedMessage[]>(() => load(conversationId));
  /** steering messages the running answer hasn't taken yet */
  const [steering, setSteering] = useState<QueuedMessage[]>([]);
  const convRef = useRef(conversationId);

  // another chat: its own queue (a new chat's queue moves to the chat once it exists)
  useEffect(() => {
    const prev = convRef.current;
    convRef.current = conversationId;
    if (prev === null && conversationId) {
      const carried = load(null);
      if (carried.length) {
        storage.set(key(null), null);
        storage.set(key(conversationId), JSON.stringify([...load(conversationId), ...carried]));
      }
    }
    setQueue(load(conversationId));
    setSteering([]);
  }, [conversationId]);

  const save = (next: QueuedMessage[]) => {
    setQueue(next);
    storage.set(key(convRef.current), next.length ? JSON.stringify(next) : null);
  };
  const item = (text: string): QueuedMessage => ({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, text });

  const enqueue = (text: string) => save([...load(convRef.current), item(text)]);
  const remove = (id: string) => save(queue.filter((q) => q.id !== id));

  /** Add a message to the running answer; when it isn't running (any more), queue it first in line. */
  const steer = async (text: string, fromQueue?: string) => {
    const msg = item(text);
    if (fromQueue) save(queue.filter((q) => q.id !== fromQueue));
    if (!liveNodeId) {
      save([msg, ...load(convRef.current).filter((q) => q.id !== fromQueue)]);
      return;
    }
    setSteering((s) => [...s, msg]);
    try {
      const r = await api.steer(liveNodeId, text);
      // research jobs take it into their state; there's nothing more to wait for
      if (r.to === "research") setSteering((s) => s.filter((x) => x.id !== msg.id));
    } catch (err) {
      setSteering((s) => s.filter((x) => x.id !== msg.id));
      save([msg, ...load(convRef.current)]);
      if (!/isn't running/.test((err as Error).message)) setActionError(`Couldn't add it to the answer, so it's queued: ${(err as Error).message}`);
    }
  };

  /** The answer took a steering message (the `steered` event). */
  const delivered = (text: string) =>
    setSteering((s) => {
      const i = s.findIndex((x) => x.text.trim() === text.trim());
      return i < 0 ? s : [...s.slice(0, i), ...s.slice(i + 1)];
    });

  // the answer ended: steering it didn't take goes first in the queue; then the queue moves on
  const wasBusy = useRef(busy);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs only when the listed values change, on purpose
  useEffect(() => {
    const ended = wasBusy.current && !busy;
    wasBusy.current = busy;
    if (!ended) return;
    let next = load(convRef.current);
    if (steering.length) {
      next = [...steering, ...next];
      setSteering([]);
    }
    if (lastOutcome === "done" && next.length && convRef.current) {
      const [first, ...rest] = next;
      save(rest);
      send(first!.text);
    } else save(next);
  }, [busy]);

  /** Send the first queued message now (after a stopped answer, the queue waits for this). */
  const sendNext = () => {
    const [first, ...rest] = load(convRef.current);
    if (!first) return;
    save(rest);
    send(first.text);
  };

  return { queue, steering, enqueue, remove, steer, delivered, sendNext, paused: !busy && queue.length > 0 };
}

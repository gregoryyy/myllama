// Deep research in the browser: the Research switch in the composer, the run's card above its answer
// (with Stop, Resume and the plan to review), and following a run that is still going after a reload.
import type { ResearchState } from "@myllama/core";
import { defineWebExtension, type ChatSlotProps, type ComposerSlotProps, type MessageSlotProps } from "@myllama/extension-api/web";
import { onServerEvent } from "@myllama/ui/events";
import { IconFlask } from "@myllama/ui/icons";
import { request } from "@myllama/ui/request";
import { storage } from "@myllama/ui/util";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ResearchCard } from "./ResearchCard.tsx";

const KEY = "myllama.research";
const RUNNING: ResearchState["status"][] = ["planning", "researching", "writing"];
const base = "/api/ext/research";

const stateOf = (m: { node: MessageSlotProps["node"]; live: MessageSlotProps["live"] }): ResearchState | undefined =>
  m.live ? m.live.research : m.node.content.find((p): p is Extract<typeof p, { type: "research" }> => p.type === "research")?.state;

function Live() {
  const qc = useQueryClient();
  useEffect(() => onServerEvent((ev) => ev.type === "research_changed" && void qc.invalidateQueries({ queryKey: ["conversation", ev.conversationId] })), [qc]);
  return null;
}

function ResearchSwitch({ on, setOn, p }: { on: boolean; setOn: (v: boolean) => void; p: ComposerSlotProps }) {
  const usable = !!p.searchProvider || !!p.model?.capabilities.nativeWebSearch;
  const active = on && usable;
  return (
    <button
      type="button"
      onClick={() => setOn(!on)}
      aria-pressed={active}
      disabled={!usable}
      title={
        usable
          ? active
            ? "Deep research on: plans sub-questions, searches and reads, then writes a cited report"
            : "Deep research: plan, search and read, then write a cited report"
          : "Deep research needs web search (Settings → Search)"
      }
      className={`flex items-center gap-1 rounded-full px-3 py-1.5 text-sm disabled:opacity-40 ${
        active ? "bg-violet-50 text-violet-700 dark:bg-violet-950/50 dark:text-violet-300" : "text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
      }`}
    >
      <IconFlask size={14} />
      Research
    </button>
  );
}

function useResearchChat(p: ChatSlotProps) {
  const [on, setOnState] = useState(() => storage.get(KEY) === "on");
  const setOn = (v: boolean) => {
    setOnState(v);
    storage.set(KEY, v ? "on" : "off");
  };
  // a job still running from before (another tab, a reload): follow it here
  const watched = useRef(new Set<string>());
  useEffect(() => {
    if (p.busy || !p.conversationId) return;
    const last = p.path.at(-1);
    const st = last?.role === "assistant" ? stateOf({ node: last, live: null }) : undefined;
    if (!last || !st || !RUNNING.includes(st.status) || watched.current.has(last.id)) return;
    watched.current.add(last.id);
    p.follow(`${base}/${last.id}/watch`, {});
  });
  const liveRun = p.live?.research && RUNNING.includes(p.live.research.status) ? p.live : null;
  const stop = (nodeId: string) => void request(`${base}/${nodeId}/stop`, { method: "POST" }).catch((err: Error) => p.notify(`Couldn't stop: ${err.message}`, "error"));
  return {
    composer: (c: ComposerSlotProps) => ({ tools: <ResearchSwitch on={on} setOn={setOn} p={c} /> }),
    sendExtra: () => (on ? { research: true } : {}),
    // a run goes on on the server: Stop asks it to stop, and the stream brings the result
    stop: () => {
      if (!liveRun) return false;
      stop(liveRun.nodeId);
      return true;
    },
    message: (m: MessageSlotProps) => {
      const state = stateOf(m);
      if (!state) return null;
      return {
        top: (
          <ResearchCard
            state={state}
            actions={{
              live: !!m.live,
              busy: p.busy,
              onStop: () => stop(m.node.id),
              onResume: (plan) => p.follow(`${base}/${m.node.id}/resume`, plan ? { plan } : {}),
              onAnswer: (answers) => p.follow(`${base}/${m.node.id}/resume`, answers.length ? { answers } : { skip: true }),
              onOpenReport: (id) => p.openDocument(id),
            }}
          />
        ),
      };
    },
  };
}

export default defineWebExtension({
  App: Live,
  useChat: useResearchChat,
});

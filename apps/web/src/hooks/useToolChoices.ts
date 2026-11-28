// Per-model tool choices in the composer (web search, library, research, calculator, MCP) with their
// localStorage-backed state, and the request fields derived from them.
import { NATIVE_SEARCH_LABEL, type ModelInfo, type WebSearchMode } from "@myllama/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../api.ts";
import { useToolSelection, type WebHow } from "../components/Tools.tsx";
import { storage } from "../util.ts";

const WEB_KEY = "myllama.web";
const WEB_NATIVE_KEY = "myllama.webNative";
const RESEARCH_KEY = "myllama.research";
const WEB_HOW_KEY = "myllama.webHow";
const LIBRARY_KEY = "myllama.library";

type ModelRef = string | null | undefined;

/** An on/off switch remembered in localStorage. */
function useStoredFlag(key: string): [boolean, (v: boolean) => void] {
  const [on, setOn] = useState(() => storage.get(key) === "on");
  return [
    on,
    (v) => {
      setOn(v);
      storage.set(key, v ? "on" : "off");
    },
  ];
}

export function useToolChoices(chatModels: ModelInfo[], searchProvider: string | null) {
  const [webSearchOn, chooseWebSearch] = useStoredFlag(WEB_KEY);
  // how to search the web: the provider's own search, the model calling web_search/web_fetch, or
  // myllama searching first; the choice falls back to what the current model can do
  const [webHow, setWebHow] = useState<WebHow>(() => (storage.get(WEB_HOW_KEY) as WebHow | null) ?? (storage.get(WEB_NATIVE_KEY) === "off" ? "model" : "native"));
  const chooseWebHow = (h: WebHow) => {
    setWebHow(h);
    storage.set(WEB_HOW_KEY, h);
  };
  const [libraryOn, chooseLibrary] = useStoredFlag(LIBRARY_KEY);
  const libraryStatus = useQuery({ queryKey: ["library", "status"], queryFn: api.libraryStatus, staleTime: 30_000 });
  const libraryReady = (libraryStatus.data?.indexed ?? 0) > 0;
  const [researchOn, chooseResearch] = useStoredFlag(RESEARCH_KEY);
  const [selectedTools, setSelectedTools] = useToolSelection();

  /** What a model can do: its own search, calling tools (not on the subscription), myllama's search. */
  const abilities = (ref: ModelRef) => {
    const m = chatModels.find((x) => x.ref === ref);
    const tools = !!m?.capabilities.tools;
    return { native: !!m?.capabilities.nativeWebSearch, tools, provider: !!searchProvider, nativeLabel: m ? (NATIVE_SEARCH_LABEL[m.provider] ?? null) : null };
  };
  /** models that can work in a folder (agent mode) */
  const agentCapable = (ref: ModelRef) => {
    const p = chatModels.find((x) => x.ref === ref)?.provider;
    return p === "claude-code" || p === "codex" || p === "vibe";
  };
  const webModesFor = (ref: ModelRef): WebHow[] => {
    const a = abilities(ref);
    return [...(a.native ? (["native"] as const) : []), ...(a.tools && a.provider ? (["model"] as const) : []), ...(a.provider ? (["first"] as const) : [])];
  };
  const effectiveHow = (ref: ModelRef): WebHow | null => {
    const modes = webModesFor(ref);
    return modes.includes(webHow) ? webHow : (modes[0] ?? null);
  };
  /** Research request fields: research always searches, with the Web control's engine choice. */
  const researchFor = (ref: ModelRef): { research?: boolean; webSearch?: WebSearchMode } => {
    if (!researchOn) return {};
    const native = !!chatModels.find((m) => m.ref === ref)?.capabilities.nativeWebSearch;
    if (!native && !searchProvider) return {};
    return { research: true, webSearch: native && (effectiveHow(ref) === "native" || !searchProvider) ? "native" : true };
  };
  /** How to search for a model: its own tool when it has one (and that's preferred or the only option). */
  const webSearchFor = (ref: ModelRef): WebSearchMode => {
    if (!webSearchOn) return false;
    const how = effectiveHow(ref);
    return how === "native" ? "native" : how === "first" ? true : false; // "model": the web tools do it
  };
  /** tools for a model: only models that call tools (the Claude subscription uses its own) */
  const toolsFor = (ref: ModelRef): string[] | undefined => {
    if (!abilities(ref).tools) return undefined;
    const web = webSearchOn && effectiveHow(ref) === "model" ? ["web_search", "web_fetch"] : [];
    return [...selectedTools.filter((t) => t === "calculator" || t.startsWith("mcp:")), ...web];
  };
  const libraryFor = () => (libraryOn && libraryReady ? { library: true } : {});

  return {
    webSearchOn,
    chooseWebSearch,
    chooseWebHow,
    libraryOn,
    chooseLibrary,
    libraryReady,
    researchOn,
    chooseResearch,
    selectedTools,
    setSelectedTools,
    abilities,
    agentCapable,
    webModesFor,
    effectiveHow,
    researchFor,
    webSearchFor,
    toolsFor,
    libraryFor,
  };
}

// The composer's model, Think switch and effort (remembered in localStorage): which model a chat
// continues with, the fallback when it is gone, and a new project chat's defaults.
import { isToggleEffort, type Effort, type MessageNode, type ModelInfo } from "@myllama/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "../api.ts";
import { storage } from "../util.ts";

const MODEL_KEY = "myllama.model";
const THINK_KEY = "myllama.think";
const EFFORT_KEY = "myllama.effort";

export function useModelChoice(o: {
  conversationId: string | null;
  /** the conversation has loaded */
  loaded: boolean;
  path: MessageNode[];
  chatModels: ModelInfo[];
  defaultModel: string | null;
  defaultEffort: Effort;
  newChatProject: string | undefined;
}) {
  const { conversationId, loaded, path, chatModels, defaultModel, defaultEffort, newChatProject } = o;
  const [modelRef, setModelRef] = useState<string | null>(() => storage.get(MODEL_KEY));
  const [think, setThink] = useState(() => storage.get(THINK_KEY) !== "off");
  const [storedEffort, setStoredEffort] = useState<Effort | null>(() => storage.get(EFFORT_KEY) as Effort | null);
  const effort = storedEffort ?? defaultEffort;

  // When opening a conversation, continue with the model it last used. Only once per opened chat:
  // retrying with another model or switching versions must not change the composer's model.
  const appliedModelFor = useRef<string | null>(null);
  useEffect(() => {
    if (!conversationId || !loaded || !chatModels.length || appliedModelFor.current === conversationId) return;
    appliedModelFor.current = conversationId;
    const last = [...path].reverse().find((n) => n.role === "assistant" && n.modelRef)?.modelRef;
    if (last && chatModels.some((m) => m.ref === last)) setModelRef(last);
  }, [conversationId, loaded, chatModels, path]);

  // Fall back when the stored model is gone.
  useEffect(() => {
    if (!chatModels.length) return;
    if (modelRef && chatModels.some((m) => m.ref === modelRef)) return;
    const fallback = chatModels.find((m) => m.ref === defaultModel) ?? chatModels[0]!;
    setModelRef(fallback.ref);
  }, [chatModels, modelRef, defaultModel]);

  // ----- projects: a new chat in a project starts with the project's model and effort
  const newProject = useQuery({
    queryKey: ["project", newChatProject],
    queryFn: () => api.project(newChatProject!),
    enabled: !conversationId && !!newChatProject,
  });
  const appliedProject = useRef<string | null>(null);
  useEffect(() => {
    const p = newProject.data;
    if (conversationId || !p || !chatModels.length || appliedProject.current === p.id) return;
    appliedProject.current = p.id;
    if (p.defaults.model && chatModels.some((m) => m.ref === p.defaults.model)) setModelRef(p.defaults.model);
    if (p.defaults.effort) setStoredEffort(p.defaults.effort);
  }, [conversationId, newProject.data, chatModels]);
  useEffect(() => {
    if (!newChatProject) appliedProject.current = null;
  }, [newChatProject]);
  const chooseModel = (ref: string) => {
    setModelRef(ref);
    storage.set(MODEL_KEY, ref);
  };
  const chooseThink = (v: boolean) => {
    setThink(v);
    storage.set(THINK_KEY, v ? "on" : "off");
  };
  const chooseEffort = (e: Effort) => {
    setStoredEffort(e);
    storage.set(EFFORT_KEY, e);
  };
  /** What to request for a model: the Think switch for on/off models, the effort level otherwise. */
  const effortFor = (ref: string | null | undefined): Effort | undefined => {
    const levels = chatModels.find((m) => m.ref === ref)?.capabilities.effortLevels ?? [];
    if (!levels.length) return undefined;
    if (isToggleEffort(levels)) return think ? (effort === "off" ? "high" : effort) : "off";
    return effort;
  };

  return { modelRef, think, effort, chooseModel, chooseThink, chooseEffort, effortFor, newProject };
}

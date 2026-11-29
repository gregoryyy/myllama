import {
  activePath,
  latestLeaf,
  nodeSources,
  siblingsOf,
  nodeText,
  type DocumentRef,
  type DocumentView,
  type Effort,
  type MessageNode,
  type ModelInfo,
  type ProviderStatus,
} from "@myllama/core";
import { CodeActionsContext } from "@myllama/markdown";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api } from "../api.ts";
import { useCanvas } from "../hooks/useCanvas.ts";
import { useChatCache } from "../hooks/useChatCache.ts";
import { useChatSettings } from "../hooks/useChatSettings.ts";
import { useChatStream, type Live } from "../hooks/useChatStream.ts";
import { useMessageActions } from "../hooks/useMessageActions.ts";
import { useMessageQueue } from "../hooks/useMessageQueue.ts";
import { useCompare } from "../hooks/useCompare.ts";
import { useModelChoice } from "../hooks/useModelChoice.ts";
import { useToolChoices } from "../hooks/useToolChoices.ts";
import { navigate } from "../router.ts";
import { SystemPromptDialog } from "./ChatSettings.tsx";
import { folderName } from "./AgentMode.tsx";
import { ChatHeaderActions } from "./ChatHeaderActions.tsx";
import { HighlightLayer } from "./annotations.tsx";
import { CompactionDivider } from "./CompactionDivider.tsx";
import { ChatNotice } from "./ChatNotice.tsx";
import { Composer } from "./Composer.tsx";
import { QueuedMessages } from "./QueuedMessages.tsx";
import { CompareGrid } from "./CompareGrid.tsx";
import { CompareMenu } from "./CompareMenu.tsx";
import { ContextPanel, ContextRing } from "./ContextMeter.tsx";
import { Canvas, type SelectionActions } from "./Canvas.tsx";
import { ToolsMenu } from "./Tools.tsx";
import { AttachmentViewer, PendingChip, useAttachments } from "./Attachments.tsx";
import { IconBranch, IconLayers } from "./icons.tsx";
import { AssistantMessage, steerMarks, UserMessage } from "./Message.tsx";
import { stopSpeaking } from "../speech.ts";
import { useConversation } from "../hooks/useConversation.ts";
import { TalkBar, TalkButton } from "./TalkMode.tsx";
import { FoundNamesNotice } from "./FoundNames.tsx";
import { WorkspacePane } from "./WorkspacePane.tsx";

interface Props {
  conversationId: string | null;
  models: ModelInfo[];
  modelsLoading: boolean;
  onRefreshModels: () => void;
  defaultModel: string | null;
  defaultEffort: Effort;
  ollamaError?: string;
  /** providers that offer no models right now */
  unavailable: ProviderStatus[];
  searchProvider: string | null;
  /** new chat inside this project (/p/:id/new) */
  projectId?: string;
}

export function ChatView({
  conversationId,
  models,
  modelsLoading,
  onRefreshModels,
  defaultModel,
  defaultEffort,
  ollamaError,
  unavailable,
  searchProvider,
  projectId: newChatProject,
}: Props) {
  const qc = useQueryClient();
  const detail = useQuery({
    queryKey: ["conversation", conversationId],
    queryFn: () => api.conversation(conversationId!),
    enabled: !!conversationId,
    staleTime: 30_000,
  });

  const [draft, setDraft] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);

  // ----- model selection -----
  const chatModels = useMemo(() => models.filter((m) => m.capabilities.chat), [models]);
  const tc = useToolChoices(chatModels, searchProvider);

  const nodes = detail.data?.nodes;
  const path = useMemo(
    () => (detail.data ? activePath(detail.data.nodes, detail.data.conversation.activeLeafId) : []),
    [detail.data],
  );

  const { modelRef, think, effort, chooseModel, chooseThink, chooseEffort, effortFor, newProject } = useModelChoice({
    conversationId,
    loaded: !!detail.data,
    path,
    chatModels,
    defaultModel,
    defaultEffort,
    newChatProject,
  });

  useEffect(() => setActionError(null), [conversationId]);

  const conversation = detail.data?.conversation;
  const { patchDetail, upsertNode, touchList } = useChatCache();
  const cs = useChatSettings({ conversationId, conversation, newChatProject, patchDetail, touchList, setActionError });
  const { projectId, pendingSystem, pendingAgent, pendingPrivacy, agent, systemPrompt, saveSystemPrompt } = cs;
  const skillsQ = useQuery({ queryKey: ["skills", "chat", projectId], queryFn: () => api.skills(projectId), staleTime: 60_000 });
  const workflowsQ = useQuery({ queryKey: ["workflows", projectId], queryFn: () => api.workflows(projectId), staleTime: 60_000 });
  const [systemOpen, setSystemOpen] = useState(false);
  // the workspace pane beside an agent chat (M22)
  const [workspaceShown, setWorkspaceShown] = useState(false);
  // reading aloud stops when you leave the chat (not when a new chat gets its id)
  const spokenIn = useRef(conversationId);
  useEffect(() => {
    if (spokenIn.current !== null && spokenIn.current !== conversationId) stopSpeaking();
    spokenIn.current = conversationId;
  }, [conversationId]);
  useEffect(() => () => stopSpeaking(), []);

  // ----- context meter (DESIGN.md §6.2)
  const [meterDraft, setMeterDraft] = useState(draft);
  useEffect(() => {
    const t = setTimeout(() => setMeterDraft(draft), 400);
    return () => clearTimeout(t);
  }, [draft]);
  const [contextOpen, setContextOpen] = useState(false);
  const files = useAttachments();
  const [viewing, setViewing] = useState<{ sha: string; name: string } | null>(null);

  // ----- canvas (DESIGN.md §7.2): open documents are stored with the chat and go into its context
  const [composerFocus, setComposerFocus] = useState(0);
  const canvas = useCanvas({ conversationId, conversation, setActionError });
  const { openDocs, canvasHidden, setCanvasHidden, activeDoc, setActiveDoc, layout, setLayout, liveDocs, setLiveDocs, docFocus, openDoc, closeDoc, newDocument, openAnswerInCanvas, codeActions } = canvas;
  const steeredRef = useRef<(text: string) => void>(undefined);
  const { run, stop, live, setLive, liveHere, busy, pendingUser, lastOutcome } = useChatStream({
    conversationId,
    setActionError,
    setDraft,
    setLiveDocs,
    showDoc: canvas.showDoc,
    onSteered: (t) => steeredRef.current?.(t),
  });
  const convStats = useQuery({
    queryKey: ["convStats", conversationId, conversation?.activeLeafId],
    queryFn: () => api.conversationStats(conversationId!, conversation?.activeLeafId),
    enabled: !!conversationId && !busy,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
  const [compacting, setCompacting] = useState(false);
  const contextReq = modelRef
    ? {
        conversationId: conversationId ?? undefined,
        projectId: conversationId ? undefined : (newChatProject ?? null),
        systemPrompt: conversationId ? undefined : pendingSystem || null,
        ...(conversationId ? {} : pendingPrivacy),
        modelRef,
        draft: meterDraft.startsWith("/") ? "" : meterDraft,
        attachments: files.ready.length ? files.ready : undefined,
      }
    : null;
  const contextQ = useQuery({
    queryKey: [
      "context",
      conversationId,
      conversation?.activeLeafId,
      conversation?.projectId,
      conversation?.systemPrompt,
      detail.data?.nodes.length,
      newChatProject,
      pendingSystem,
      pendingPrivacy.pseudonymize,
      pendingPrivacy.mask,
      conversation?.pseudonymize,
      conversation?.mask,
      modelRef,
      contextReq?.draft,
      files.ready.map((f) => f.sha).join(","),
    ],
    queryFn: ({ signal }) => api.context(contextReq!, signal),
    enabled: !!contextReq && !busy && (!conversationId || !!detail.data),
    placeholderData: keepPreviousData,
    staleTime: 10_000,
    retry: false,
  });

  const compactNow = async (focus?: string) => {
    if (!conversationId) return;
    setCompacting(true);
    setActionError(null);
    try {
      const { node } = await api.compact(conversationId, { focus: focus?.trim() || undefined });
      upsertNode(conversationId, node);
      setContextOpen(false);
      void qc.invalidateQueries({ queryKey: ["context"] });
    } catch (err) {
      setActionError(`Couldn't compact: ${(err as Error).message}`);
    } finally {
      setCompacting(false);
    }
  };

  /** /compact [focus] and /system [text] run here instead of being sent */
  const command = (text: string): boolean => {
    const m = /^\/(compact|system|canvas|remember)(?:\s+([\s\S]*))?$/.exec(text.trim());
    if (!m) return false;
    setDraft("");
    if (m[1] === "remember") {
      if (!m[2]?.trim()) navigate("/settings/memory");
      else void rememberNow(m[2].trim());
    } else if (m[1] === "canvas") void newDocument({ title: m[2]?.trim() || "Untitled", type: "markdown", content: "" });
    else if (m[1] === "compact") {
      if (!conversationId) setActionError("Nothing to compact in a new chat.");
      else void compactNow(m[2]);
    } else if (m[2]?.trim()) void saveSystemPrompt(m[2]).catch((err: Error) => setActionError(err.message));
    else setSystemOpen(true);
    return true;
  };

  const send = (override?: string, opts: { spoken?: boolean } = {}) => {
    const text = override ?? draft;
    const attachments = override === undefined ? files.ready : [];
    if ((!text.trim() && !attachments.length) || !modelRef) return;
    if (files.busy && override === undefined) {
      setActionError("Wait for the files to finish uploading.");
      return;
    }
    if (override === undefined && command(text)) return;
    pendingCompare.current = compareWith.length ? compareWith : null;
    if (override === undefined) {
      setDraft("");
      files.clear();
    }
    void run(
      {
        kind: "send",
        body: {
          conversationId: conversationId ?? undefined,
          text: text.trim() ? text : attachments.length === 1 ? `(attached ${attachments[0]!.name})` : `(attached ${attachments.length} files)`,
          modelRef,
          effort: effortFor(modelRef),
          webSearch: tc.webSearchFor(modelRef),
          ...tc.researchFor(modelRef),
          ...(attachments.length ? { attachments } : {}),
          tools: tc.toolsFor(modelRef),
          ...(opts.spoken ? { spoken: true } : {}),
          ...(conversationId
            ? {}
            : {
                projectId: newChatProject ?? null,
                systemPrompt: pendingSystem || null,
                agent: pendingAgent,
                ...pendingPrivacy,
                // the chat's library setting (otherwise the project's default applies)
                ...(cs.pendingLibrary !== null ? { library: cs.pendingLibrary } : {}),
              }),
        },
      },
      { optimisticText: text, restoreDraft: override === undefined ? text : undefined },
    );
  };

  // messages written while an answer runs: queued for after it, or steering it
  const cmp = useCompare();
  const mq = useMessageQueue({ conversationId, busy: busy || cmp.busy, liveNodeId: liveHere?.nodeId ?? null, lastOutcome, send: (t) => send(t), setActionError });
  steeredRef.current = mq.delivered;
  // conversation mode (M24): spoken turns in, answers read aloud while they're written
  const talk = useConversation({ conversationId, live: liveHere, busy, send: (t) => send(t, { spoken: true }), steer: (t) => void mq.steer(t), answerText: (id) => {
    const n = nodes?.find((x) => x.id === id);
    return n ? nodeText(n) : null;
  } });

  // ----- side-by-side comparison: the composer's model answers, the others answer the same message
  const compareReason = tc.researchOn ? "Deep research answers with one model; turn Research off to compare." : agent ? "Agent mode works with one model; turn it off to compare." : null;
  const compareWith = compareReason ? [] : cmp.models.filter((r) => r !== modelRef && chatModels.some((m) => m.ref === r));
  /** user messages whose answers show side by side */
  const [comparing, setComparing] = useState<Set<string>>(new Set());
  const toggleComparing = (userNodeId: string) =>
    setComparing((s) => {
      const next = new Set(s);
      if (next.has(userNodeId)) next.delete(userNodeId);
      else next.add(userNodeId);
      return next;
    });
  const pendingCompare = useRef<string[] | null>(null);
  const chosenRef = useRef(false);
  useEffect(() => {
    const first = liveHere?.nodeId;
    const models = pendingCompare.current;
    if (!first || !models || !conversationId) return;
    const userNodeId = detail.data?.nodes.find((n) => n.id === first)?.parentId;
    if (!userNodeId) return;
    pendingCompare.current = null;
    chosenRef.current = false;
    setComparing((s) => new Set(s).add(userNodeId));
    const conv = conversationId;
    void cmp
      .start(
        conv,
        first,
        models.map((m) => ({ conversationId: conv, modelRef: m, effort: effortFor(m), webSearch: tc.webSearchFor(m), tools: tc.toolsFor(m) })),
      )
      .then(() => {
        // the chat continues from the composer model's answer unless you picked another
        if (chosenRef.current) return;
        patchDetail(conv, (d) => ({ ...d, conversation: { ...d.conversation, activeLeafId: first } }));
        void api.patchConversation(conv, { activeLeafId: first }).catch(() => undefined);
      });
  }, [liveHere?.nodeId, detail.data, conversationId]); // eslint-disable-line react-hooks/exhaustive-deps
  const anyBusy = busy || cmp.busy;

  const quote = (t: string) => t.split("\n").map((l) => `> ${l}`).join("\n");
  const selectionActions: SelectionActions = {
    ask: (_doc: DocumentView, text: string) => {
      setDraft((d) => `${d ? `${d}\n\n` : ""}${quote(text)}\n\n`);
      setComposerFocus((n) => n + 1);
    },
    instruct: (doc: DocumentView, text: string, instruction: string) =>
      send(`In the document "${doc.document.title}", change only this part:\n\n${quote(text)}\n\n${instruction}`),
    explain: (doc: DocumentView, text: string) => send(`Explain this part of "${doc.document.title}":\n\n${quote(text)}`),
  };

  const { edit, retry, checkingId, checkCitations, branch, siblingNav, resumeResearch, switchTo } = useMessageActions({
    conversationId,
    modelRef,
    nodes,
    path,
    busy,
    run,
    effortFor,
    tc,
    setActionError,
  });

  // ----- scrolling: stick to bottom while streaming unless the user scrolled up -----
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const onScroll = () => {
    const el = scrollRef.current;
    if (el) stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current && live) el.scrollTop = el.scrollHeight;
  });
  useEffect(() => {
    stickRef.current = true;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [conversationId, detail.isSuccess]);

  // a link to one answer (?node=…, from the Starred page): show its branch, scroll to it, highlight it
  const [highlightId, setHighlightId] = useState<string | null>(null);
  useEffect(() => {
    const target = new URLSearchParams(location.search).get("node");
    const nodes = detail.data?.nodes;
    if (!target || !conversationId || !nodes?.some((n) => n.id === target)) return;
    if (!path.some((n) => n.id === target)) {
      const leaf = latestLeaf(nodes, target);
      patchDetail(conversationId, (d) => ({ ...d, conversation: { ...d.conversation, activeLeafId: leaf } }));
      void api.patchConversation(conversationId, { activeLeafId: leaf }).catch((err: Error) => setActionError(`Couldn't switch version: ${err.message}`));
      return; // runs again with the new path
    }
    history.replaceState(null, "", `/c/${conversationId}`);
    stickRef.current = false;
    requestAnimationFrame(() => document.getElementById(`node-${target}`)?.scrollIntoView({ block: "start", behavior: "smooth" }));
    setHighlightId(target);
    const t = setTimeout(() => setHighlightId(null), 2500);
    return () => clearTimeout(t);
  }, [conversationId, detail.data, path]); // eslint-disable-line react-hooks/exhaustive-deps

  // /remember: one line into memory (a project chat's goes to the project's memory)
  const [info, setInfo] = useState<string | null>(null);
  useEffect(() => {
    if (!info) return;
    const t = setTimeout(() => setInfo(null), 4000);
    return () => clearTimeout(t);
  }, [info]);
  const rememberNow = async (text: string) => {
    const pid = conversation?.projectId ?? newChatProject ?? null;
    try {
      const r = await api.remember(text, pid);
      if (!r.enabled) setActionError("Saved, but memory is turned off (Settings → Memory), so chats don't get it.");
      else setInfo(r.added ? `Remembered${pid ? " for this project" : ""}: ${text}` : `Already remembered: ${text}`);
      void qc.invalidateQueries({ queryKey: ["context"] });
    } catch (err) {
      setActionError(`Couldn't remember that: ${(err as Error).message}`);
    }
  };

  const toggleStar = async (n: MessageNode) => {
    if (!conversationId) return;
    try {
      const node = await api.starNode(n.id, !n.starredAt);
      patchDetail(conversationId, (d) => ({ ...d, nodes: d.nodes.map((x) => (x.id === n.id ? { ...x, starredAt: node.starredAt } : x)) }));
      void qc.invalidateQueries({ queryKey: ["starred"] });
    } catch (err) {
      setActionError(`Couldn't star: ${(err as Error).message}`);
    }
  };

  const toggleKeep = async (n: MessageNode) => {
    if (!conversationId) return;
    try {
      const node = await api.keepNode(n.id, !n.kept);
      patchDetail(conversationId, (d) => ({ ...d, nodes: d.nodes.map((x) => (x.id === n.id ? { ...x, kept: node.kept } : x)) }));
    } catch (err) {
      setActionError(`Couldn't keep it: ${(err as Error).message}`);
    }
  };

  /** The answer for a node, live while it streams (the main stream, or a compared model's). */
  const liveFor = (n: MessageNode): Live | null => {
    if (liveHere?.nodeId === n.id) return liveHere;
    const c = cmp.live[n.id];
    return c && conversationId ? { conversationId, nodeId: n.id, ...c } : null;
  };
  const answerView = (n: MessageNode, l: Live | null, inGrid = false) => (
    <AssistantMessage
                key={n.id}
                anchorId={`node-${n.id}`}
                highlight={highlightId === n.id}
                starred={!!n.starredAt}
                onStar={conversationId && !l ? () => void toggleStar(n) : undefined}
                research={l ? l.research : n.content.find((p): p is Extract<typeof p, { type: "research" }> => p.type === "research")?.state}
                researchActions={{
                  live: !!l,
                  busy,
                  onStop: stop,
                  onResume: (plan) => resumeResearch(n, plan),
                  onOpenReport: (id) => openDoc(id),
                }}
                sources={l ? l.sources : nodeSources(n)}
                searching={l?.searching}
                text={l ? l.text : nodeText(n)}
                thinking={l ? l.thinking : nodeText(n, "thinking")}
                streaming={!!l && l.stopReason === undefined}
                thinkingMs={l?.firstTextAt && l.thinking ? Math.round(l.firstTextAt - l.startedAt) : undefined}
                modelRef={n.modelRef}
                params={n.params}
                usage={l ? l.usage : n.usage}
                stopReason={l ? l.stopReason : n.stopReason}
                error={l ? l.error : n.error}
                siblings={inGrid ? undefined : siblingNav(n)}
                onCompare={!inGrid && n.parentId && (siblingNav(n)?.total ?? 0) > 1 ? () => toggleComparing(n.parentId!) : undefined}
                models={chatModels}
                onRetry={(ref) => retry(n, ref)}
                onBranch={() => void branch(n)}
                busy={busy}
                citationCheck={n.content.find((p): p is Extract<typeof p, { type: "citation_check" }> => p.type === "citation_check")?.result}
                onCheckCitations={() => void checkCitations(n)}
                checkingCitations={checkingId === n.id}
                documents={n.content.flatMap((p) => (p.type === "document" ? [p.ref] : []))}
                calls={convStats.data?.perNode[n.id]}
                toolCalls={l ? l.tools : n.content.flatMap((p) => (p.type === "tool_call" ? [p.call] : []))}
                rules={n.content.flatMap((p) => (p.type === "rule" ? [p.firing] : []))}
                question={(() => {
                  const parent = detail.data?.nodes.find((x) => x.id === n.parentId);
                  return parent && parent.role === "user" ? nodeText(parent).slice(0, 300) : undefined;
                })()}
                steers={l ? l.steers : steerMarks(n.content)}
                approval={l?.approval}
                onApprove={(id, ok) => {
                  setLive((x) => (x ? { ...x, approval: null } : x));
                  void api.approveTool(id, ok).catch((err: Error) => setActionError(err.message));
                }}
                onOpenDocument={(ref: DocumentRef) => openDoc(ref.documentId, { versionId: ref.versionId, diff: ref.action !== "created" })}
                onOpenInCanvas={conversationId ? () => openAnswerInCanvas(n) : undefined}
              />
  );

  const pendingHere = pendingUser && pendingUser.conversationId === conversationId ? pendingUser : null;
  const empty = !conversationId && !pendingHere;
  const origin = detail.data?.origin;

  const notice = (
    <>
      <ChatNotice ollamaError={ollamaError} context={contextQ.data} actionError={actionError} info={info} />
      <FoundNamesNotice conversationId={conversationId} />
    </>
  );

  const composer = (
    <>
    <TalkBar state={talk.state} heard={talk.heard} level={talk.level} error={talk.error} onEnd={talk.end} />
    <Composer
      talk={<TalkButton on={talk.on} onStart={() => void talk.start()} onEnd={talk.end} />}
      value={draft}
      onChange={setDraft}
      onSend={() => send()}
      onStop={() => {
        stop();
        cmp.stop();
      }}
      onQueue={() => {
        mq.enqueue(draft.trim());
        setDraft("");
      }}
      onSteer={() => {
        void mq.steer(draft.trim());
        setDraft("");
      }}
      queued={
        <QueuedMessages
          queue={mq.queue}
          steering={mq.steering}
          busy={busy && !!liveHere}
          onSteer={(m) => void mq.steer(m.text, m.id)}
          onEdit={(m) => {
            mq.remove(m.id);
            setDraft((d) => (d.trim() ? `${d}\n\n${m.text}` : m.text));
            setComposerFocus((n) => n + 1);
          }}
          onRemove={mq.remove}
          onSendNext={mq.sendNext}
        />
      }
      streaming={(busy && !!liveHere) || cmp.busy}
      canSend={!!modelRef && !anyBusy}
      models={models}
      modelRef={modelRef}
      onModelChange={chooseModel}
      onRefreshModels={onRefreshModels}
      modelsLoading={modelsLoading}
      effort={effort}
      onEffortChange={chooseEffort}
      think={think}
      onThinkChange={chooseThink}
      searchProvider={searchProvider}
      research={tc.researchOn}
      onResearchChange={tc.chooseResearch}
      compare={<CompareMenu models={chatModels} current={modelRef} value={cmp.models} onChange={cmp.setModels} disabledReason={compareReason} />}
      unavailable={unavailable}
      autoFocusKey={`${conversationId ?? newChatProject ?? "new"}-${composerFocus}`}
      notice={notice}
      placeholder={
        agent && tc.agentCapable(modelRef)
          ? `Message — working in ${folderName(agent.cwd)}`
          : newProject.data && !conversationId
            ? `Message in ${newProject.data.name}`
            : undefined
      }
      onAttach={(list) => void files.add(list)}
      hasAttachments={files.ready.length > 0}
      skills={skillsQ.data?.filter((s) => s.enabled)}
      workflows={workflowsQ.data?.filter((w) => !w.error)}
      tools={
        <ToolsMenu
          web={{
            on: tc.webSearchOn,
            onChange: tc.chooseWebSearch,
            how: tc.effectiveHow(modelRef),
            onHow: tc.chooseWebHow,
            modes: tc.webModesFor(modelRef),
            nativeLabel: tc.abilities(modelRef).nativeLabel,
            provider: searchProvider,
          }}
          library={{ on: cs.libraryOn, onChange: (v) => void cs.saveLibrary(v), ready: tc.libraryReady, byTool: tc.abilities(modelRef).tools }}
          documents={conversationId ? { mode: cs.retrieval, own: cs.retrievalOwn, onChange: (m) => void cs.saveRetrieval(m), byTool: tc.abilities(modelRef).tools } : undefined}
          calculator={{
            on: tc.selectedTools.includes("calculator"),
            onChange: (v) => tc.setSelectedTools([...tc.selectedTools.filter((t) => t !== "calculator"), ...(v ? ["calculator"] : [])]),
            available: tc.abilities(modelRef).tools,
          }}
          mcp={{
            on: tc.selectedTools.flatMap((t) => (t.startsWith("mcp:") ? [t.slice(4)] : [])),
            onChange: (names) => tc.setSelectedTools([...tc.selectedTools.filter((t) => !t.startsWith("mcp:")), ...names.map((n) => `mcp:${n}`)]),
            available: tc.abilities(modelRef).tools,
          }}
          apis={{
            on: tc.selectedTools.flatMap((t) => (t.startsWith("api:") ? [t.slice(4)] : [])),
            onChange: (names) => tc.setSelectedTools([...tc.selectedTools.filter((t) => !t.startsWith("api:")), ...names.map((n) => `api:${n}`)]),
            available: tc.abilities(modelRef).tools,
          }}
          attachments={tc.abilities(modelRef).tools && (files.files.length > 0 || path.some((n) => n.content.some((p) => p.type === "attachment")))}
        />
      }
      attachments={
        files.files.length ? (
          <div className="flex flex-wrap gap-1.5 px-1 pb-1">
            {files.files.map((f) => (
              <PendingChip key={f.id} f={f} onRemove={() => files.remove(f.id)} onOpen={() => f.info && setViewing({ sha: f.info.sha, name: f.name })} />
            ))}
          </div>
        ) : null
      }
      meter={<ContextRing view={contextQ.data} open={contextOpen} onClick={() => setContextOpen((o) => !o)} />}
      overlay={
        contextOpen && contextQ.data ? (
          <ContextPanel
            view={contextQ.data}
            onClose={() => setContextOpen(false)}
            onCompact={conversationId ? (focus) => void compactNow(focus) : null}
            compacting={compacting}
            loadMessages={async () => (contextReq ? (await api.context({ ...contextReq, includeMessages: true })).messages : [])}
            stats={convStats.data}
          />
        ) : null
      }
    />
    </>
  );

  const header = (
    <ChatHeaderActions
      conversationId={conversationId}
      conversation={conversation}
      busy={busy}
      documents={{
        openIds: openDocs,
        canvasShown: !canvasHidden && openDocs.length > 0,
        onOpen: (id) => openDoc(id),
        onToggleCanvas: () => setCanvasHidden((h) => !h),
        onNew: () => void newDocument({ title: "Untitled", type: "markdown", content: "" }),
      }}
      privacy={{ value: cs.privacyValue, projectDefault: cs.projectPrivacy, onChange: cs.savePrivacy, localModel: chatModels.find((m) => m.ref === modelRef)?.provider === "ollama" }}
      agent={{ value: agent, onChange: cs.saveAgent, supported: tc.agentCapable(modelRef) }}
      workspace={{ shown: workspaceShown, onToggle: () => setWorkspaceShown((v) => !v) }}
      systemPrompt={{ value: systemPrompt, onClick: () => setSystemOpen(true) }}
      project={{ id: projectId, onChange: (id) => void cs.moveToProject(id) }}
    />
  );
  const systemDialog = (
    <>
      {systemOpen && <SystemPromptDialog value={systemPrompt} onSave={saveSystemPrompt} onClose={() => setSystemOpen(false)} />}
      {viewing && <AttachmentViewer sha={viewing.sha} name={viewing.name} onClose={() => setViewing(null)} />}
    </>
  );

  // compactions hang off the last node they summarize; show a divider after that node
  const summariesAfter = useMemo(() => {
    const m = new Map<string, MessageNode[]>();
    const onPath = new Set(path.map((n) => n.id));
    for (const n of nodes ?? []) {
      if (n.role !== "summary" || !n.parentId || !onPath.has(n.parentId)) continue;
      m.set(n.parentId, [...(m.get(n.parentId) ?? []), n]);
    }
    return m;
  }, [nodes, path]);

  if (empty) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-4">
        {header}
        {systemDialog}
        <div className="w-full max-w-3xl">
          <h1 className="mb-6 text-center text-3xl font-semibold tracking-tight">
            {newProject.data ? `New chat in ${newProject.data.name}` : "What can I help with?"}
          </h1>
          {composer}
        </div>
      </div>
    );
  }

  if (conversationId && detail.isError) {
    return (
      <div className="flex h-full items-center justify-center text-neutral-500">
        Chat not found.{" "}
        <button type="button" className="ml-1 underline" onClick={() => navigate("/")}>
          Start a new one
        </button>
      </div>
    );
  }

  const showCanvas = !!conversationId && openDocs.length > 0 && !canvasHidden && layout !== "window";
  const canvasPane = showCanvas ? (
    <Canvas
      openIds={openDocs}
      activeId={activeDoc}
      onActivate={setActiveDoc}
      onCloseDoc={closeDoc}
      leafId={conversation?.activeLeafId}
      live={liveDocs}
      layout={layout}
      onLayout={(l) => {
        if (l === "window") {
          const id = activeDoc && openDocs.includes(activeDoc) ? activeDoc : openDocs.at(-1);
          if (id) window.open(`/d/${id}`, `myllama-doc-${id}`, "width=900,height=900");
          setCanvasHidden(true);
          return;
        }
        setLayout(l);
      }}
      focus={docFocus}
      actions={selectionActions}
      busy={busy}
    />
  ) : null;

  return (
    <CodeActionsContext.Provider value={conversationId ? codeActions : null}>
    <div className="flex h-full">
    <div className="flex h-full min-w-0 flex-1 flex-col">
      {header}
      {systemDialog}
      <div ref={scrollRef} onScroll={onScroll} className="relative flex-1 overflow-y-auto">
        {conversationId && <HighlightLayer conversationId={conversationId} container={scrollRef} />}
        <div className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-6">
          {path.map((n) => {
            const divider =
              origin && n.id === origin.nodeId ? (
                <div className="flex items-center gap-3 text-xs text-neutral-500" key={`${n.id}-divider`}>
                  <div className="h-px flex-1 bg-neutral-200 dark:bg-neutral-800" />
                  <IconBranch size={13} />
                  {origin.title ? (
                    <span>
                      Branched from{" "}
                      <a
                        href={`/c/${origin.conversationId}`}
                        onClick={(e) => {
                          e.preventDefault();
                          navigate(`/c/${origin.conversationId}`);
                        }}
                        className="underline decoration-neutral-300 underline-offset-2 hover:text-neutral-800 dark:hover:text-neutral-200"
                      >
                        {origin.title}
                      </a>
                    </span>
                  ) : (
                    <span>Branched from a deleted chat</span>
                  )}
                  <div className="h-px flex-1 bg-neutral-200 dark:bg-neutral-800" />
                </div>
              ) : null;

            const compacted = summariesAfter.get(n.id)?.map((s) => <CompactionDivider key={s.id} node={s} />) ?? null;
            if (n.role === "user") {
              return [
                <UserMessage
                  key={n.id}
                  anchorId={`node-${n.id}`}
                  text={nodeText(n)}
                  siblings={siblingNav(n)}
                  onEdit={(t) => edit(n, t)}
                  busy={busy}
                  attachments={n.content.flatMap((p) => (p.type === "attachment" ? [p.file] : []))}
                  onOpenAttachment={(a) => setViewing({ sha: a.sha, name: a.name })}
                  kept={n.kept}
                  onKeep={conversationId ? () => void toggleKeep(n) : undefined}
                />,
                divider,
                compacted,
              ];
            }
            if (n.role !== "assistant") return null;
            const l = liveHere?.nodeId === n.id ? liveHere : null;
            const versions = n.parentId && comparing.has(n.parentId) ? siblingsOf(detail.data?.nodes ?? [], n) : [];
            if (versions.length > 1) {
              return [
                <CompareGrid
                  key={`compare-${n.parentId}`}
                  answers={versions}
                  activeId={n.id}
                  models={chatModels}
                  wide={!canvasPane}
                  busy={busy}
                  render={(v) => answerView(v, liveFor(v), true)}
                  onChoose={(v) => {
                    chosenRef.current = true;
                    switchTo(v);
                  }}
                  onClose={() => toggleComparing(n.parentId!)}
                />,
                divider,
                compacted,
              ];
            }
            return [
              l?.compacting ? (
                <div key={`${n.id}-compacting`} className="flex items-center gap-2 text-sm text-neutral-500">
                  <IconLayers size={14} />
                  <span className="animate-pulse">Compacting earlier messages to fit the context…</span>
                </div>
              ) : null,
              answerView(n, l),
              divider,
              compacted,
            ];
          })}
          {pendingHere && <UserMessage text={pendingHere.text} pending />}
        </div>
      </div>
      <div className="mx-auto w-full max-w-3xl px-4 pb-4">{composer}</div>
    </div>
    {workspaceShown && conversationId && agent && (
      <div className="hidden h-full w-[min(30rem,40%)] shrink-0 border-l border-neutral-200 md:flex md:flex-col dark:border-neutral-800">
        <WorkspacePane conversationId={conversationId} nodes={path} onClose={() => setWorkspaceShown(false)} />
      </div>
    )}
    {canvasPane &&
      (layout === "overlay" ? (
        <div className="fixed inset-0 z-40 flex bg-black/30 p-4">
          <div className="flex min-h-0 flex-1 overflow-hidden rounded-2xl shadow-2xl">{canvasPane}</div>
        </div>
      ) : (
        <div className="hidden h-full w-[min(52rem,50%)] shrink-0 border-l border-neutral-200 md:flex md:flex-col dark:border-neutral-800">{canvasPane}</div>
      ))}
    </div>
    </CodeActionsContext.Provider>
  );
}

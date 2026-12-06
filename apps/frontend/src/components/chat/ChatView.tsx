import {
  activePath,
  nodeSources,
  siblingsOf,
  nodeText,
  type DocumentRef,
  type DocumentView,
  type Effort,
  type MessageNode,
  type ModelInfo,
  type ProviderStatus,
  type SendMessageBody,
} from "@myllama/core";
import { CodeActionsContext } from "@myllama/markdown";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api.ts";
import { useCanvas } from "../../hooks/useCanvas.ts";
import { useChatCache } from "../../hooks/useChatCache.ts";
import { useChatSettings } from "../../hooks/useChatSettings.ts";
import { useChatStream, type Live } from "../../hooks/useChatStream.ts";
import { useMessageActions } from "../../hooks/useMessageActions.ts";
import { useMessageQueue } from "../../hooks/useMessageQueue.ts";
import { useCompare } from "../../hooks/useCompare.ts";
import { useCompareFlow } from "../../hooks/useCompareFlow.ts";
import { useNodeMarks } from "../../hooks/useNodeMarks.ts";
import { useChatScroll } from "../../hooks/useChatScroll.ts";
import { useContextMeter } from "../../hooks/useContextMeter.ts";
import { useModelChoice } from "../../hooks/useModelChoice.ts";
import { useToolChoices } from "../../hooks/useToolChoices.ts";
import { navigate } from "../../router.ts";
import { SystemPromptDialog } from "./ChatSettings.tsx";
import { folderName } from "./AgentMode.tsx";
import { ChatHeaderActions } from "./ChatHeaderActions.tsx";
import { CompactionDivider } from "./CompactionDivider.tsx";
import { ChatNotice } from "./ChatNotice.tsx";
import { Composer } from "./Composer.tsx";
import { QueuedMessages } from "./QueuedMessages.tsx";
import { CompareGrid } from "./CompareGrid.tsx";
import { CompareMenu } from "./CompareMenu.tsx";
import { ContextPanel, ContextRing } from "./ContextMeter.tsx";
import { Canvas, type SelectionActions } from "../canvas/Canvas.tsx";
import { ChatToolsMenu } from "./ChatToolsMenu.tsx";
import { BranchDivider } from "./BranchDivider.tsx";
import { AttachmentViewer, PendingChip, useAttachments } from "./Attachments.tsx";
import { usePickSources } from "../../hooks/usePickSources.ts";
import { useServerAnswers } from "../../hooks/useServerAnswers.ts";
import { IconLayers } from "../ui/icons.tsx";
import { AssistantMessage, steerMarks } from "./AssistantMessage.tsx";
import { UserMessage } from "./UserMessage.tsx";
import { type ChatActions, ChatContext } from "./chatContext.tsx";
import { useExtensionChat } from "../../extensions.ts";
import { FoundNamesNotice } from "../settings/FoundNames.tsx";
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
  const path = useMemo(() => (detail.data ? activePath(detail.data.nodes, detail.data.conversation.activeLeafId) : []), [detail.data]);

  const { modelRef, think, effort, chooseModel, chooseThink, chooseEffort, effortFor, newProject } = useModelChoice({
    conversationId,
    loaded: !!detail.data,
    path,
    chatModels,
    defaultModel,
    defaultEffort,
    newChatProject,
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: clears the error when another chat opens
  useEffect(() => setActionError(null), [conversationId]);

  const conversation = detail.data?.conversation;
  const { patchDetail, upsertNode, touchList } = useChatCache();
  const cs = useChatSettings({ conversationId, conversation, newChatProject, patchDetail, touchList, setActionError });
  const { projectId, pendingSystem, pendingAgent, pendingPrivacy, agent, systemPrompt, saveSystemPrompt } = cs;
  const skillsQ = useQuery({ queryKey: ["skills", "chat", projectId], queryFn: () => api.skills(projectId), staleTime: 60_000 });
  const workflowsQ = useQuery({ queryKey: ["workflows", projectId], queryFn: () => api.workflows(projectId), staleTime: 60_000 });
  const pick = usePickSources(projectId, skillsQ.data);
  const qc = useQueryClient();
  const [systemOpen, setSystemOpen] = useState(false);
  // the workspace pane beside an agent chat (M22)
  const [workspaceShown, setWorkspaceShown] = useState(false);

  const files = useAttachments();
  const [viewing, setViewing] = useState<{ sha: string; name: string } | null>(null);

  // ----- canvas (DESIGN.md §12.2): open documents are stored with the chat and go into its context
  const [composerFocus, setComposerFocus] = useState(0);
  const canvas = useCanvas({ conversationId, conversation, setActionError });
  const {
    openDocs,
    canvasHidden,
    setCanvasHidden,
    activeDoc,
    setActiveDoc,
    layout,
    setLayout,
    liveDocs,
    setLiveDocs,
    docFocus,
    openDoc,
    closeDoc,
    newDocument,
    openAnswerInCanvas,
    codeActions,
  } = canvas;
  const steeredRef = useRef<(text: string) => void>(undefined);
  const { run, stop, live, setLive, liveHere, busy, pendingUser, lastOutcome } = useChatStream({
    conversationId,
    setActionError,
    setDraft,
    setLiveDocs,
    showDoc: canvas.showDoc,
    onSteered: (t) => steeredRef.current?.(t),
  });
  // M33: follow an answer running on the server in this chat; the helper model's proposed next message
  const { nextPrompt } = useServerAnswers({ conversationId, activeLeafId: conversation?.activeLeafId ?? null, busy, run });
  const convStats = useQuery({
    queryKey: ["convStats", conversationId, conversation?.activeLeafId],
    queryFn: () => api.conversationStats(conversationId!, conversation?.activeLeafId),
    enabled: !!conversationId && !busy,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
  const meter = useContextMeter({
    conversationId,
    conversation,
    nodeCount: detail.data?.nodes.length,
    loaded: !!detail.data,
    newChatProject,
    pendingSystem,
    pendingPrivacy,
    library: cs.libraryOn,
    modelRef,
    draft,
    attachments: files.ready,
    busy,
    upsertNode,
    setActionError,
  });
  const marks = useNodeMarks({ conversationId, projectId: conversation?.projectId ?? newChatProject ?? null, patchDetail, setActionError });

  /** /compact [focus], /system [text], /canvas and the extensions' commands (/remember) run here instead of being sent */
  const command = (text: string): boolean => {
    const m = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
    if (!m) return false;
    const extCommand = ext.find((e) => e.c.commands?.[m[1]!])?.c.commands?.[m[1]!];
    if (!extCommand && !["compact", "system", "canvas"].includes(m[1]!)) return false;
    setDraft("");
    if (extCommand) extCommand(m[2] ?? "");
    else if (m[1] === "canvas") void newDocument({ title: m[2]?.trim() || "Untitled", type: "markdown", content: "" });
    else if (m[1] === "compact") {
      if (!conversationId) setActionError("Nothing to compact in a new chat.");
      else void meter.compactNow(m[2]);
    } else if (m[2]?.trim()) void saveSystemPrompt(m[2]).catch((err: Error) => setActionError(err.message));
    else setSystemOpen(true);
    return true;
  };

  /** what the extensions add to a message being sent (deep research…) */
  const extras = () => Object.assign({}, ...ext.map((e) => e.c.sendExtra?.() ?? {})) as Partial<SendMessageBody>;
  const send = (override?: string, opts: { spoken?: boolean } = {}) => {
    const text = override ?? draft;
    const attachments = override === undefined ? files.ready : [];
    if ((!text.trim() && !attachments.length) || !modelRef) return;
    if (files.busy && override === undefined) {
      setActionError("Wait for the files to finish uploading.");
      return;
    }
    if (override === undefined && command(text)) return;
    compare.arm();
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
          ...extras(),
          ...tc.researchFor(modelRef, !!extras().research),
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
                ...(cs.pendingFolders?.length ? { libraryFolders: cs.pendingFolders } : {}),
              }),
        },
      },
      { optimisticText: text, restoreDraft: override === undefined ? text : undefined },
    );
  };

  // messages written while an answer runs: queued for after it, or steering it
  const cmp = useCompare();
  const mq = useMessageQueue({
    conversationId,
    busy: busy || cmp.busy,
    liveNodeId: liveHere?.nodeId ?? null,
    lastOutcome,
    send: (t) => send(t),
    setActionError,
  });
  steeredRef.current = mq.delivered;

  const { scrollRef, onScroll, highlightId } = useChatScroll({
    conversationId,
    detail: detail.data,
    loaded: detail.isSuccess,
    path,
    streaming: !!live,
    patchDetail,
    setActionError,
  });
  // what the extensions add to this chat (M34): voice, highlights, stars, research, /remember…
  const ext = useExtensionChat({
    conversationId,
    projectId: conversation?.projectId ?? newChatProject ?? null,
    conversation: conversation ?? null,
    path,
    live: liveHere,
    busy,
    send: (t, x) => send(t, x),
    steer: (t) => void mq.steer(t),
    answerText: (id) => {
      const n = nodes?.find((x) => x.id === id);
      return n ? nodeText(n) : null;
    },
    follow: (url, body) => void run({ kind: "follow", url, body }),
    openDocument: (id) => openDoc(id),
    patchNode: marks.patchNode,
    notify: marks.notify,
    scrollRoot: scrollRef,
  });

  // ----- side-by-side comparison: the composer's model answers, the others answer the same message
  const compare = useCompareFlow({
    cmp,
    tc,
    conversationId,
    nodes,
    liveHere,
    modelRef,
    chatModels,
    agentOn: !!agent,
    researchOn: !!extras().research,
    effortFor: (m) => effortFor(m),
    patchDetail,
  });
  const anyBusy = busy || cmp.busy;

  const quote = (t: string) =>
    t
      .split("\n")
      .map((l) => `> ${l}`)
      .join("\n");
  const selectionActions: SelectionActions = {
    ask: (_doc: DocumentView, text: string) => {
      setDraft((d) => `${d ? `${d}\n\n` : ""}${quote(text)}\n\n`);
      setComposerFocus((n) => n + 1);
    },
    instruct: (doc: DocumentView, text: string, instruction: string) =>
      send(`In the document "${doc.document.title}", change only this part:\n\n${quote(text)}\n\n${instruction}`),
    explain: (doc: DocumentView, text: string) => send(`Explain this part of "${doc.document.title}":\n\n${quote(text)}`),
    // ⌘K in the canvas editor (M33): the chat's model, masked like the chat
    rewrite: async (text: string, instruction: string) =>
      (
        await api.rewrite({
          text,
          instruction,
          modelRef: modelRef ?? "",
          conversationId,
          ...(conversationId ? {} : { projectId, pseudonymize: pendingPrivacy.pseudonymize, mask: pendingPrivacy.mask }),
        })
      ).text,
  };

  const { edit, retry, checkingId, checkCitations, branch, siblingNav, switchTo } = useMessageActions({
    conversationId,
    modelRef,
    nodes,
    path,
    busy,
    run,
    effortFor,
    tc,
    researchOn: () => !!extras().research,
    setActionError,
  });

  const answerView = (n: MessageNode, l: Live | null, inGrid = false) => (
    <AssistantMessage
      key={n.id}
      node={n}
      anchorId={`node-${n.id}`}
      highlight={highlightId === n.id}
      research={l ? l.research : n.content.find((p): p is Extract<typeof p, { type: "research" }> => p.type === "research")?.state}
      ext={(() => {
        // what extensions add to this answer: buttons (read aloud, star), something above it (research)
        const parts = ext.map((e) => ({
          id: e.id,
          s: e.c.message?.({ node: n, live: l, text: l ? l.text : nodeText(n), modelRef: n.modelRef ?? null }) ?? null,
        }));
        return {
          actions: parts.map((p) => p.s?.actions && <Fragment key={p.id}>{p.s.actions}</Fragment>),
          top: parts.map((p) => p.s?.top && <Fragment key={p.id}>{p.s.top}</Fragment>),
          // names marked in the answer (the knowledge graph's): one extension's, kept as it gave them so the text isn't drawn again
          marks: parts.find((p) => p.s?.marks?.length)?.s?.marks,
        };
      })()}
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
      onCompare={!inGrid && n.parentId && (siblingNav(n)?.total ?? 0) > 1 ? () => compare.toggle(n.parentId!) : undefined}
      citationCheck={n.content.find((p): p is Extract<typeof p, { type: "citation_check" }> => p.type === "citation_check")?.result}
      documents={n.content.flatMap((p) => (p.type === "document" ? [p.ref] : []))}
      offers={l ? l.offers : n.content.flatMap((p) => (p.type === "document_offer" ? [p] : []))}
      calls={convStats.data?.perNode[n.id]}
      toolCalls={l ? l.tools : n.content.flatMap((p) => (p.type === "tool_call" ? [p.call] : []))}
      rules={n.content.flatMap((p) => (p.type === "rule" ? [p.firing] : []))}
      report={n.content.find((p) => p.type === "assistant_report")?.report}
      question={(() => {
        const parent = detail.data?.nodes.find((x) => x.id === n.parentId);
        return parent && parent.role === "user" ? nodeText(parent).slice(0, 300) : undefined;
      })()}
      steers={l ? l.steers : steerMarks(n.content)}
      approval={l?.approval}
    />
  );

  // what a message can do in this chat (chatContext.tsx)
  const chatActions: ChatActions = {
    conversationId,
    models: chatModels,
    busy,
    checkingId,
    retry: (n, ref) => retry(n, ref),
    branch: (n) => void branch(n),
    edit: (n, t) => edit(n, t),
    checkCitations: (n) => void checkCitations(n),
    openOffer: async (n, i) => {
      const r = await api.openOffer(n.id, i).catch((err: Error) => (setActionError(err.message), null));
      if (!r || !conversationId) return;
      void qc.invalidateQueries({ queryKey: ["conversation", conversationId] });
      openDoc(r.documentId);
    },
    approve: (id, ok, remember, value) => {
      setLive((x) => (x ? { ...x, approval: null } : x));
      void api.approveTool(id, ok, remember, value).catch((err: Error) => setActionError(err.message));
    },
    openDocument: (ref: DocumentRef) => openDoc(ref.documentId, { versionId: ref.versionId, diff: ref.action !== "created" }),
    openInCanvas: conversationId ? (n) => openAnswerInCanvas(n) : undefined,
    openAttachment: (a) => setViewing({ sha: a.sha, name: a.name }),
    toggleKeep: conversationId ? (n) => void marks.toggleKeep(n) : undefined,
  };

  const pendingHere = pendingUser && pendingUser.conversationId === conversationId ? pendingUser : null;
  const empty = !conversationId && !pendingHere;
  const origin = detail.data?.origin;

  const notice = (
    <>
      <ChatNotice ollamaError={ollamaError} context={meter.view} actionError={actionError} info={marks.info} />
      <FoundNamesNotice conversationId={conversationId} />
    </>
  );

  const composer = (
    <>
      {ext.map((e) => e.c.aboveComposer && <Fragment key={e.id}>{e.c.aboveComposer}</Fragment>)}
      <Composer
        slots={(p) => ext.map((e) => ({ id: e.id, ...(e.c.composer?.(p) ?? {}) }))}
        value={draft}
        onChange={setDraft}
        onSend={() => send()}
        ghost={nextPrompt}
        onStop={() => {
          if (!ext.some((e) => e.c.stop?.())) stop();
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
        compare={<CompareMenu models={chatModels} current={modelRef} value={cmp.models} onChange={cmp.setModels} disabledReason={compare.reason} />}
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
        pick={pick}
        onAttachResource={async (server, uri) => files.addUpload(await api.mcpAttachResource(server, uri))}
        onPrompt={async (server, name, args) => (await api.mcpPrompt(server, name, args)).text}
        tools={
          <ChatToolsMenu
            tc={tc}
            cs={cs}
            modelRef={modelRef}
            conversationId={conversationId}
            searchProvider={searchProvider}
            hasAttachments={files.files.length > 0 || path.some((n) => n.content.some((p) => p.type === "attachment"))}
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
        meter={<ContextRing view={meter.view} open={meter.open} onClick={() => meter.setOpen((o) => !o)} />}
        overlay={
          meter.open && meter.view ? (
            <ContextPanel
              view={meter.view}
              onClose={() => meter.setOpen(false)}
              onCompact={conversationId ? (focus) => void meter.compactNow(focus) : null}
              compacting={meter.compacting}
              loadMessages={async () => (meter.request ? (await api.context({ ...meter.request, includeMessages: true })).messages : [])}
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
      privacy={{
        value: cs.privacyValue,
        projectDefault: cs.projectPrivacy,
        onChange: cs.savePrivacy,
        localModel: chatModels.find((m) => m.ref === modelRef)?.provider === "ollama",
        ownFileTools: chatModels.find((m) => m.ref === modelRef)?.provider === "codex",
      }}
      agent={{ value: agent, onChange: cs.saveAgent, supported: tc.agentCapable(modelRef) }}
      workspace={{ shown: workspaceShown, onToggle: () => setWorkspaceShown((v) => !v) }}
      systemPrompt={{ value: systemPrompt, onClick: () => setSystemOpen(true) }}
      project={{ id: projectId, onChange: (id) => void cs.moveToProject(id) }}
      extra={ext.map((e) => e.c.headerActions && <Fragment key={e.id}>{e.c.headerActions}</Fragment>)}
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
    <ChatContext.Provider value={chatActions}>
      <CodeActionsContext.Provider value={conversationId ? codeActions : null}>
        <div className="flex h-full">
          <div className="flex h-full min-w-0 flex-1 flex-col">
            {header}
            {systemDialog}
            <div ref={scrollRef} onScroll={onScroll} className="relative flex-1 overflow-y-auto">
              {ext.map((e) => e.c.overlay && <Fragment key={e.id}>{e.c.overlay}</Fragment>)}
              <div className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-6">
                {path.map((n) => {
                  const divider = origin && n.id === origin.nodeId ? <BranchDivider key={`${n.id}-divider`} origin={origin} /> : null;

                  const compacted = summariesAfter.get(n.id)?.map((s) => <CompactionDivider key={s.id} node={s} />) ?? null;
                  if (n.role === "user") {
                    return [
                      <UserMessage
                        key={n.id}
                        node={n}
                        anchorId={`node-${n.id}`}
                        text={nodeText(n)}
                        siblings={siblingNav(n)}
                        attachments={n.content.flatMap((p) => (p.type === "attachment" ? [p.file] : []))}
                      />,
                      divider,
                      compacted,
                    ];
                  }
                  if (n.role !== "assistant") return null;
                  const l = liveHere?.nodeId === n.id ? liveHere : null;
                  const versions = n.parentId && compare.comparing.has(n.parentId) ? siblingsOf(detail.data?.nodes ?? [], n) : [];
                  if (versions.length > 1) {
                    return [
                      <CompareGrid
                        key={`compare-${n.parentId}`}
                        answers={versions}
                        activeId={n.id}
                        models={chatModels}
                        wide={!canvasPane}
                        busy={busy}
                        render={(v) => answerView(v, compare.liveFor(v), true)}
                        onChoose={(v) => {
                          compare.choose();
                          switchTo(v);
                        }}
                        onClose={() => compare.toggle(n.parentId!)}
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
              <div className="hidden h-full w-[min(52rem,50%)] shrink-0 border-l border-neutral-200 md:flex md:flex-col dark:border-neutral-800">
                {canvasPane}
              </div>
            ))}
        </div>
      </CodeActionsContext.Provider>
    </ChatContext.Provider>
  );
}

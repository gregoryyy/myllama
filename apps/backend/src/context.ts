// The context service (DESIGN.md §3.1, §3.2): what a chat's next send is made of (prompt parts,
// documents, how attachments go) and the context meter's view of it. Assembly is in
// context/assemble.ts, user messages and attachments in context/attachments.ts, measuring and budgets
// in context/budget.ts.
import {
  type AttachmentRef,
  type ContextSegment,
  type ContextView,
  type Conversation,
  estimateTokens,
  type MessageNode,
  type ModelInfo,
  nodeText,
  type ProjectDetail,
  type Provider,
  parseModelRef,
  type RetrievalMode,
  type TokenMethod,
} from "@myllama/core";
import { CANVAS_INSTRUCTIONS } from "@myllama/documents/docstream";
import type { Documents } from "@myllama/documents/documents";
import type { ContextContribution, ContextScope } from "@myllama/kernel/hooks";
import type { NameMap, PrivacyConv } from "@myllama/privacy/pseudonyms";
import type { Stats } from "@myllama/stats/stats";
import type { Store } from "@myllama/store/db";
import { HYBRID_INLINE, handlesBlock } from "@myllama/tools/retrieval";
import type { AppConfig } from "./config.ts";
import {
  type AssembleArgs,
  type Assembled,
  assembleContext,
  compactablePrefix,
  compactionInfo,
  type PromptParts,
  summaryFor,
  type TurnDoc,
} from "./context/assemble.ts";
import type { FileResolver } from "./context/attachments.ts";
import { costAndBudgets, measure, overheadLabel, type WindowInfo, windowInfo } from "./context/budget.ts";
import { mergeFacts, withheldNote } from "./facts.ts";
import type { ProjectDocs } from "./projectDocs.ts";
import { DEFAULT_RETRIEVAL_BUDGET, type Projects } from "./projects.ts";
import type { Providers } from "./providers.ts";
import type { Skills } from "./skills.ts";

// chat/ and routes/ still import these from here; new code imports them from context/
export {
  type AssembleArgs,
  type Assembled,
  assembleContext,
  compactablePrefix,
  compactionInfo,
  modelSwitchNote,
  summaryFor,
  summaryText,
} from "./context/assemble.ts";
export { attachmentsOf, skillCommand, skillMentions } from "./context/attachments.ts";
export { calibrationKey, heuristicTotal, keepsThinking, previousSample } from "./context/budget.ts";

/** The text of the last user message on a path (what the next turn is about, for the meter). */
function lastUserText(path: MessageNode[]): string | null {
  for (let i = path.length - 1; i >= 0; i--) if (path[i]!.role === "user") return nodeText(path[i]!) || null;
  return null;
}

export class ContextService {
  constructor(
    private readonly deps: {
      store: Store;
      providers: Providers;
      projects: Projects;
      config: () => AppConfig;
      globalPrompt: () => string | null;
      documents?: Documents;
      projectDocs?: ProjectDocs;
      stats?: Stats;
      files?: FileResolver;
      skills?: Skills;
      privacy?: (conv: PrivacyConv, providerId: string) => NameMap | null;
      /** what features add to the prompt (the `context` hook: memory…) */
      contribute?: (scope: ContextScope) => ContextContribution;
    },
  ) {}

  /** How a chat gets its documents (its own choice, else its project's; eager outside projects) and its reading budget. */
  retrieval(conv: { projectId?: string | null; retrieval?: RetrievalMode | null } | null, projectId?: string | null): { mode: RetrievalMode; budget: number } {
    const pid = conv?.projectId ?? projectId ?? null;
    let project: ProjectDetail | null = null;
    try {
      project = pid && this.deps.projects.exists(pid) ? this.deps.projects.get(pid) : null;
    } catch {
      project = null;
    }
    return { mode: conv?.retrieval ?? project?.retrieval?.mode ?? "eager", budget: project?.retrieval?.budget ?? DEFAULT_RETRIEVAL_BUDGET };
  }

  /** How attachments are sent to this model: images if it can see, documents up to a share of the window. */
  fileOptions(
    model: ModelInfo,
    window: number | null,
    projectId?: string | null,
    mode: RetrievalMode = "eager",
  ): Pick<AssembleArgs, "files" | "vision" | "inlineLimit" | "skillText" | "handleOver"> {
    const share = this.deps.config().inlineShare;
    const skills = this.deps.skills;
    return {
      handleOver: mode === "lazy" ? 0 : mode === "hybrid" ? HYBRID_INLINE : undefined,
      files: this.deps.files,
      vision: model.capabilities.vision,
      inlineLimit: Math.floor((window ?? 32_000) * share),
      skillText: skills
        ? (name) => {
            const r = skills.loadText(name, projectId);
            return r.ok ? r.text : null;
          }
        : undefined,
    };
  }

  /**
   * Documents for this turn: the chat's open canvas documents (the version on this branch, with a note
   * when the user edited since the model last saw them) and project documents @-mentioned in `message`.
   */
  turnDocs(conv: Pick<Conversation, "projectId" | "openDocuments"> | null, path: MessageNode[], message: string | null): TurnDoc[] {
    const out: TurnDoc[] = [];
    const docs = this.deps.documents;
    if (docs && conv?.openDocuments?.length) {
      const ids = new Set(path.map((n) => n.id));
      for (const id of conv.openDocuments) {
        const v = docs.resolve(id, ids);
        if (!v) continue;
        const seen = docs.modelSeen(id);
        const seenMeta = seen ? v.versions.find((x) => x.id === seen) : undefined;
        const userSince = v.versions.filter((x) => x.author === "user" && x.number > (seenMeta?.number ?? 0) && x.number <= v.version.number);
        out.push({
          kind: "open",
          id,
          title: v.document.title,
          type: v.document.type,
          language: v.document.language,
          version: v.version.number,
          versionId: v.version.id,
          content: v.content,
          note:
            userSince.length && seenMeta
              ? `The user edited this document since you last saw it (v${seenMeta.number} → v${v.version.number}).`
              : userSince.length && !seenMeta
                ? "The user wrote or changed this document."
                : undefined,
        });
      }
    }
    const pid = conv?.projectId;
    if (pid && this.deps.projectDocs && message) {
      for (const d of this.deps.projectDocs.forContext(pid, message).mentioned) {
        out.push({ kind: "mentioned", title: d.title, type: d.kind, content: d.text, file: `projects/${pid}/docs/${d.file}` });
      }
    }
    return out;
  }

  /** Whether a model loads skills with tools (else with the LOAD_SKILL reply). */
  skillsByTool(_modelRef: string, toolsCapable: boolean): boolean {
    // Claude Code calls load_skill too, through myllama's in-process MCP server
    return toolsCapable;
  }

  promptParts(
    conv: (Pick<Conversation, "projectId" | "systemPrompt"> & { retrieval?: RetrievalMode | null }) | null,
    projectId: string | null | undefined,
    modelRef: string,
    opts: { skillsByTool?: boolean; query?: string | null; preview?: boolean; library?: boolean } = {},
  ): PromptParts {
    const cfg = this.deps.config();
    const pid = conv?.projectId ?? projectId ?? null;
    let project: PromptParts["project"] = null;
    if (pid) {
      try {
        project = this.deps.projects.promptFor(pid, modelRef, { userName: cfg.userName });
      } catch {
        project = null; // a broken project folder shouldn't stop the chat
      }
    }
    let projectDocs: PromptParts["projectDocs"] = [];
    let handles: PromptParts["handles"] = null;
    if (pid && this.deps.projectDocs) {
      const pinned = this.deps.projectDocs
        .forContext(pid, null)
        .pinned.map((d) => ({ file: `projects/${pid}/docs/${d.file}`, name: d.file, title: d.title, text: d.text }));
      // retrieval (M21): lazy sends none whole, hybrid the small ones; the rest are read by handle
      const mode = this.retrieval(conv, projectId).mode;
      const whole = pinned.filter((d) => mode === "eager" || (mode === "hybrid" && estimateTokens(d.text) <= HYBRID_INLINE));
      projectDocs = whole.map(({ name: _n, ...d }) => d);
      const byHandle = pinned.filter((d) => !whole.includes(d));
      const block = handlesBlock(byHandle.map((d) => ({ id: `doc:${d.name}`, title: d.title, where: "project documents", tokens: estimateTokens(d.text) })));
      if (block) handles = { text: block, items: byHandle.map((d) => ({ label: d.title, tokens: estimateTokens(d.text), file: d.file })) };
    }
    const online = this.online(modelRef);
    const contributed =
      this.deps.contribute?.({
        projectId: pid,
        conversationId: (conv as { id?: string } | null)?.id ?? null,
        query: opts.query ?? null,
        preview: opts.preview,
        library: opts.library,
        online,
      }) ?? {};
    // the graph part and the facts features add, as one block cited by number (M45)
    const facts = mergeFacts(contributed?.graph, contributed?.facts, online);
    return {
      global: this.deps.globalPrompt(),
      project,
      projectDocs,
      // extensions describe the document types they add (a notebook, M19) after the canvas instructions
      canvas: cfg.canvasAuto ? [CANVAS_INSTRUCTIONS, contributed?.canvasTypes].filter(Boolean).join("\n\n") : null,
      skills: this.deps.skills?.indexBlock(opts.skillsByTool ?? true, conv?.projectId ?? projectId) ?? null,
      handles,
      memory: contributed?.memory ?? null,
      graph: facts.graph,
      recalled: contributed?.recalled ?? null,
      chatSystem: conv?.systemPrompt ?? null,
      instructions: withheldNote(contributed?.instructions ?? null, [...(contributed?.withheld ?? []), ...facts.withheld]),
      withheld: [...(contributed?.withheld ?? []), ...facts.withheld],
    };
  }

  /** Whether a model runs online (anything but a local provider). */
  private online(modelRef: string): boolean {
    try {
      return this.deps.providers.billingOf(parseModelRef(modelRef).provider) !== "local";
    } catch {
      return true;
    }
  }

  /** Whether a chat uses the library (its own switch, else its project's), for the meter's preview. */
  private libraryOn(conv: Pick<Conversation, "library" | "projectId"> | null, projectId?: string | null): boolean {
    if (typeof conv?.library === "boolean") return conv.library;
    const pid = conv?.projectId ?? projectId ?? null;
    try {
      return !!pid && this.deps.projects.exists(pid) && this.deps.projects.get(pid).library === true;
    } catch {
      return false;
    }
  }

  /** Compaction in effect for a path of this conversation. */
  summaryOn(conv: Conversation | null, path: MessageNode[]): MessageNode | null {
    if (!conv) return null;
    return summaryFor(path, this.deps.store.summaryNodes(conv.id))?.summary ?? null;
  }

  async windowInfo(model: ModelInfo, provider: Provider | undefined): Promise<WindowInfo> {
    return windowInfo(this.deps, model, provider);
  }

  /**
   * Correct heuristic counts: exact provider count where available (Anthropic count_tokens), else the
   * ratio between what the provider reported and what we estimated for the last answer from this model
   * on this path (or for this model anywhere), else the plain heuristic.
   */
  async measure(
    assembled: Assembled,
    model: ModelInfo,
    provider: Provider | undefined,
    opts: { exact?: boolean; signal?: AbortSignal; agent?: boolean } = {},
  ): Promise<{ total: number; method: TokenMethod; scale: number; overhead: number }> {
    return measure(this.deps, assembled, model, provider, opts);
  }

  /** The meter's view of the next send. */
  async view(args: {
    conv: Conversation | null;
    path: MessageNode[];
    projectId?: string | null;
    /** for a chat not created yet */
    systemPrompt?: string | null;
    model: ModelInfo;
    draft?: string;
    draftAttachments?: AttachmentRef[];
    includeMessages?: boolean;
    /** a chat not created yet: its privacy switches */
    pseudonymize?: boolean | null;
    mask?: boolean | null;
    /** the composer's Library switch; else the chat's or its project's */
    library?: boolean | null;
  }): Promise<ContextView> {
    const { conv, path, model } = args;
    const provider = this.deps.providers.get(model.provider);
    const summary = this.summaryOn(conv, path);
    const win0 = await this.windowInfo(model, provider);
    const assembled = assembleContext({
      ...this.fileOptions(model, win0.window, conv?.projectId ?? args.projectId, this.retrieval(conv, args.projectId).mode),
      draftAttachments: args.draftAttachments,
      prompts: this.promptParts(conv ?? { projectId: args.projectId ?? null, systemPrompt: args.systemPrompt ?? null }, args.projectId, model.ref, {
        skillsByTool: this.skillsByTool(model.ref, model.capabilities.tools),
        query: args.draft?.trim() || lastUserText(path),
        preview: true,
        library: typeof args.library === "boolean" ? args.library : this.libraryOn(conv, args.projectId),
      }),
      path,
      summary,
      modelRef: model.ref,
      draft: args.draft,
      turnDocs: this.turnDocs(
        conv ?? { projectId: args.projectId ?? null, openDocuments: [] },
        path,
        args.draft ?? (path.at(-1)?.role === "user" ? nodeText(path.at(-1)!) : null),
      ),
    });
    const agent = !!conv?.agent && ["claude-code", "codex", "vibe"].includes(this.deps.providers.typeOf(model.provider) ?? "");
    const pseudo =
      this.deps.privacy?.(conv ?? { projectId: args.projectId ?? null, pseudonymize: args.pseudonymize ?? null, mask: args.mask ?? null }, model.provider) ??
      null;
    const [measured, win] = await Promise.all([this.measure(assembled, model, provider, { agent }), this.windowInfo(model, provider)]);
    const segments: ContextSegment[] = assembled.segments.map((s) => ({
      ...s,
      tokens: Math.round(s.tokens * measured.scale),
      items: s.items?.map((i) => ({ ...i, tokens: Math.round(i.tokens * measured.scale) })),
    }));
    if (measured.overhead > 0)
      segments.unshift({ kind: "provider", label: overheadLabel(this.deps.providers.typeOf(model.provider)), tokens: measured.overhead });
    const last = [...path].reverse().find((n) => n.role === "assistant" && n.usage && !n.usage.estimated);
    const info = summary ? compactionInfo(summary) : undefined;
    return {
      modelRef: model.ref,
      window: win.window,
      windowSource: win.source,
      outputReserve: win.reserve,
      autoCompactAt: win.autoCompactAt,
      total: measured.total,
      method: measured.method,
      segments,
      fits: win.window ? measured.total + win.reserve <= win.window : true,
      compaction: summary && info ? { nodeId: summary.id, upToNodeId: summary.parentId!, createdAt: summary.createdAt, info } : null,
      compactableMessages: compactablePrefix(assembled.history, this.deps.config().compaction.keepTurns).filter((n) => n.role !== "summary").length,
      lastReported: last ? { nodeId: last.id, modelRef: last.modelRef, inputTokens: last.usage!.inputTokens, predicted: last.contextPredicted } : undefined,
      messages: args.includeMessages ? (pseudo ? pseudo.messages(assembled.messages) : assembled.messages) : undefined,
      pseudonymized: pseudo ? true : undefined,
      ...costAndBudgets(this.deps, model, measured.total, win.reserve, conv?.projectId ?? args.projectId ?? null),
    };
  }
}

// Context assembly and the context meter (DESIGN.md §3.1, §3.2).
// One assembler builds both what a model is sent and what the meter shows, so they can't disagree.
// Order (stable parts first, for prompt caching): global AGENTS.md → project AGENTS.md → project modules
// → chat-level system prompt → model-switch note → compaction summary → [web sources] → history → draft.
import {
  estimateTokens,
  MESSAGE_OVERHEAD_TOKENS,
  nodeText,
  parseModelRef,
  type ChatMessage,
  type CompactionInfo,
  type AttachmentRef,
  type ContextItem,
  type ContextSegment,
  type ContextView,
  type Conversation,
  type MessageNode,
  type ModelInfo,
  type ProjectDetail,
  type RetrievalMode,
  type Provider,
  type TokenMethod,
} from "@myllama/core";
import type { AppConfig } from "./config.ts";
import type { Store } from "@myllama/store/db";
import { CANVAS_INSTRUCTIONS } from "@myllama/documents/docstream";
import type { Documents } from "@myllama/documents/documents";
import type { ProjectDocs } from "./projectDocs.ts";
import { costOf } from "@myllama/stats/pricing";
import type { Skills } from "./skills.ts";
import type { ContextContribution, ContextScope } from "@myllama/kernel/hooks";
import { keptBlock } from "./compaction.ts";
import { mergeFacts, withheldNote } from "./facts.ts";
import { handlesBlock, HYBRID_INLINE } from "@myllama/tools/retrieval";
import { DEFAULT_RETRIEVAL_BUDGET } from "./projects.ts";
import type { NameMap, PrivacyConv } from "@myllama/privacy/pseudonyms";
import type { Stats } from "@myllama/stats/stats";
import type { Projects } from "./projects.ts";
import type { Providers } from "./providers.ts";

export interface PromptParts {
  global: string | null;
  project: { name: string; agents: string; modules: Array<{ file: string; title: string; text: string }> } | null;
  chatSystem: string | null;
  /** pinned project documents (DESIGN.md §3.1 item 3) */
  projectDocs?: Array<{ file: string; title: string; text: string }>;
  /** canvas instructions (DESIGN.md §12.2), when models may write documents */
  canvas?: string | null;
  /** conversation mode: the answer is read aloud (M24) */
  spoken?: string | null;
  /** the skills index (DESIGN.md §3.4) */
  skills?: string | null;
  /** what the user asked to be remembered (DESIGN.md §3.7) */
  memory?: { text: string; items: Array<{ label: string; tokens: number; file: string }> } | null;
  /** documents to read by handle instead of whole (retrieval lazy or hybrid, M21) */
  handles?: { text: string; items: Array<{ label: string; tokens: number; file?: string }> } | null;
  /** what the knowledge graph knows about the things this turn names (the `context` hook's `graph`) */
  graph?: ContextContribution["graph"];
  /** memory recalled for this turn (the `context` hook's `recalled`), after the stable prefix */
  recalled?: { text: string; items: Array<{ label: string; tokens: number; file?: string }> } | null;
  /** instructions features add for this chat (the assistant's strict answers, M45) */
  instructions?: string | null;
  /** facts kept from an online model by their privacy rule (M45) */
  withheld?: string[];
}

/** A document sent with this turn: open in the canvas, or @-mentioned from the project. */
export interface TurnDoc {
  kind: "open" | "mentioned";
  id?: string;
  title: string;
  type: string;
  language?: string;
  version?: number;
  versionId?: string;
  content: string;
  /** e.g. "The user edited this document since you last saw it (v3 → v5)." */
  note?: string;
  file?: string;
}

export interface AssembleArgs {
  prompts: PromptParts;
  /** active path: root → the last node before the answer (the user message when sending) */
  path: MessageNode[];
  /** compaction in effect (its parent is on the path) */
  summary: MessageNode | null;
  modelRef: string;
  /** web search results block for this turn */
  sourcesBlock?: string | null;
  /** how many sources this turn found before the knowledge graph part (its [[gN]] marks are numbered after them) */
  graphOffset?: number;
  /** composer text not sent yet (meter only) */
  draft?: string | null;
  /** documents for this turn, put in front of the current message */
  turnDocs?: TurnDoc[];
  /** reads attached files (extracted text, image bytes); without it attachments are only named */
  files?: FileResolver;
  /** the model can see images */
  vision?: boolean;
  /** most tokens of one attached document sent inline (the rest is cut, with a note) */
  inlineLimit?: number;
  /** attachments bigger than this many tokens become handles (retrieval lazy: 0, hybrid: 2000) */
  handleOver?: number;
  /** files attached to the draft (meter only) */
  draftAttachments?: AttachmentRef[];
  /** a skill's text for `/skill name` at the start of a message */
  skillText?: (name: string) => string | null;
}

/** `/skill name rest…` at the start of a message: the skill's name and the rest. */
export function skillCommand(text: string): { name: string; rest: string } | null {
  const m = /^\/skill\s+([A-Za-z0-9][\w-]{0,63})(?:\s+|$)([\s\S]*)$/.exec(text.trimStart());
  return m ? { name: m[1]!, rest: m[2]! } : null;
}

/** `@name` anywhere in a message: the names mentioned (a skill's, when one has that name; M32). */
export function skillMentions(text: string): string[] {
  return [...new Set([...text.matchAll(/(?:^|[\s(])@([A-Za-z0-9][\w-]{0,63})\b/g)].map((m) => m[1]!))];
}

export interface FileResolver {
  text(sha: string): string | null;
  image(sha: string): { mime: string; data: string } | null;
}

/** rough token cost of one image (providers charge roughly this for a typical photo or screenshot) */
export const IMAGE_TOKENS = 1200;

/**
 * A user message as the model sees it: attached documents (extracted markdown, page markers kept)
 * before the text; images as image parts for models that can see, a short note otherwise.
 */
export function userMessage(
  text: string,
  attachments: AttachmentRef[],
  opts: { files?: FileResolver; vision?: boolean; inlineLimit?: number; skillText?: (name: string) => string | null; handleOver?: number },
): { message: ChatMessage; tokens: number } {
  const blocks: string[] = [];
  // `/goal --minutes 5 …`: the model gets the goal itself (the note that makes it a goal comes with the turn)
  text = text.replace(/^\s*\/goal\s+(?:--(?:tokens|minutes|usd)\s+[\d.]+\s+)*/i, "");
  const cmd = opts.skillText ? skillCommand(text) : null;
  const skill = cmd ? opts.skillText!(cmd.name) : null;
  if (cmd && skill)
    text = `${skill}\n\n---\nThe user asked you to use the skill above. Follow it for this message:\n\n${cmd.rest || "(no further text: ask what to do, as the skill says)"}`;
  // `@skill` anywhere in the message (M32): the skills named go in front, like /skill
  const named =
    !cmd && opts.skillText
      ? skillMentions(text).flatMap((n) => {
          const t = opts.skillText!(n);
          return t ? [{ n, t }] : [];
        })
      : [];
  if (named.length)
    text = `${named.map((x) => x.t).join("\n\n---\n")}\n\n---\nThe user mentioned ${named.map((x) => `@${x.n}`).join(", ")}: follow ${named.length > 1 ? "these skills" : "this skill"} (above) for this message:\n\n${text}`;
  const images: NonNullable<ChatMessage["images"]> = [];
  let tokens = 0;
  for (const a of attachments) {
    if (a.kind === "image") {
      const img = opts.vision ? opts.files?.image(a.sha) : null;
      if (img) {
        images.push({ ...img, name: a.name });
        tokens += IMAGE_TOKENS;
      } else blocks.push(`[Image attached: ${a.name}${opts.vision ? "" : " (this model can't see images)"}]`);
      continue;
    }
    if (a.kind === "audio") {
      // transcribed when attached (M31): the words go as text
      const words = opts.files?.text(a.sha);
      blocks.push(
        words?.trim()
          ? `<attachment file="${a.name}" kind="transcript">\nTranscript of the audio file ${a.name} (made on this computer with Whisper; it may mishear names):\n${words.trim()}\n</attachment>`
          : `[Audio file attached: ${a.name} (the model can't listen to it, and it couldn't be transcribed)]`,
      );
      continue;
    }
    let body = opts.files?.text(a.sha);
    const totalChars = body?.length ?? 0;
    if (body === null || body === undefined) {
      blocks.push(`[File attached: ${a.name} (its text isn't available)]`);
      continue;
    }
    const full = estimateTokens(body);
    // retrieval by handles (M21): a big file isn't sent; the model reads the parts it needs
    if (opts.handleOver !== undefined && full > opts.handleOver) {
      blocks.push(
        `<attachment name="${a.name.replace(/"/g, "'")}" document="att:${a.sha.slice(0, 12)}"${a.pages ? ` pages="${a.pages}"` : ""}>[Not included: ≈${full.toLocaleString("en-US")} tokens. Read what you need with outline, read_section or read_pages (document "att:${a.sha.slice(0, 12)}").]</attachment>`,
      );
      continue;
    }
    let note = "";
    if (opts.inlineLimit && full > opts.inlineLimit) {
      // keep whole pages where possible
      const cut = Math.floor((body.length * opts.inlineLimit) / full);
      const pageBreak = body.lastIndexOf("<!-- page ", cut);
      const end = pageBreak > cut * 0.6 ? pageBreak : cut;
      const shownPages = (body.slice(0, end).match(/<!-- page \d+ -->/g) ?? []).length;
      body = body.slice(0, end).trimEnd();
      note = `\n[Truncated: this is the first ${shownPages ? `${shownPages} of ${a.pages ?? "?"} pages` : `${Math.round((end / (totalChars || 1)) * 100)}%`} of the file (≈${opts.inlineLimit.toLocaleString()} of ${full.toLocaleString()} tokens). Say which part you need if the answer isn't here.]`;
    }
    const attrs = [`name="${a.name.replace(/"/g, "'")}"`, a.pages ? `pages="${a.pages}"` : ""].filter(Boolean).join(" ");
    blocks.push(`<attachment ${attrs}>\n${body.trim()}${note}\n</attachment>`);
  }
  const content = blocks.length ? `${blocks.join("\n\n")}\n\n${text}` : text;
  tokens += estimateTokens(content) + MESSAGE_OVERHEAD_TOKENS;
  return { message: { role: "user", content, ...(images.length ? { images } : {}) }, tokens };
}

export function attachmentsOf(n: Pick<MessageNode, "content">): AttachmentRef[] {
  return n.content.flatMap((p) => (p.type === "attachment" ? [p.file] : []));
}

export interface Assembled {
  messages: ChatMessage[];
  /** heuristic token counts per segment */
  segments: ContextSegment[];
  /** the part of the path sent verbatim (after the compaction cut) */
  history: MessageNode[];
  /** when the compaction in effect was made */
  summaryAt?: string;
}

/**
 * When earlier answers in the history came from other models, tell the current model so it doesn't
 * adopt their identity ("I'm Flint…") from the transcript.
 */
export function modelSwitchNote(path: MessageNode[], currentModelRef: string): string | null {
  const others = [
    ...new Set(
      path.filter((n) => n.role === "assistant" && n.modelRef && n.modelRef !== currentModelRef && nodeText(n)).map((n) => n.modelRef!.replace(/^[^:]+:/, "")),
    ),
  ];
  if (!others.length) return null;
  const current = currentModelRef.replace(/^[^:]+:/, "");
  return (
    `Note: this conversation switched models. Earlier assistant replies were written by a different model ` +
    `(${others.join(", ")}). You are ${current}, now answering. If asked who or what you are, answer as ` +
    `yourself and do not adopt the identity claimed in earlier replies.`
  );
}

const times = (k: number) => (k === 1 ? "once" : k === 2 ? "twice" : `${k} times`);

/**
 * An answer as the model sees it later: its text, with the documents it wrote as short notes. Its
 * tool calls become one note in front, not a line each: small models copied `[Tool: …]` lines as
 * text instead of calling the tool, then cited sources they never fetched.
 */
export function assistantText(n: MessageNode): string {
  let out = "";
  let between = false;
  const used = new Map<string, number>();
  let declined = 0;
  let failed = 0;
  const line = (text: string) => (out += `${out && !out.endsWith("\n") ? "\n" : ""}${text}\n`);
  for (const p of n.content) {
    if (p.type === "text") {
      // text from the next tool round starts a new paragraph
      if (between && out && p.text && !/\s$/.test(out) && !/^\s/.test(p.text)) out += "\n\n";
      out += p.text;
      between = false;
    } else if (p.type === "steer") {
      // what the user added while this answer was written stays part of the conversation
      line(`[The user added while this answer was written: ${p.text}]`);
    } else if (p.type === "tool_call") {
      // counted, not repeated: neither the call nor its (often long) result
      used.set(p.call.name, (used.get(p.call.name) ?? 0) + 1);
      if (p.call.status === "denied") declined++;
      if (p.call.status === "error") failed++;
      between = true;
    } else if (p.type === "document") {
      const r = p.ref;
      const what =
        r.action === "created"
          ? `Wrote the document "${r.title}" (id ${r.documentId}, v${r.version}) in the canvas.`
          : r.action === "rewritten"
            ? `Rewrote the document "${r.title}" (id ${r.documentId}) → v${r.version}.`
            : `Edited the document "${r.title}" (id ${r.documentId}) → v${r.version}: ${r.changes ?? 0} change(s)${r.failed ? `, ${r.failed} not applied` : ""}.`;
      line(`[${what}]`);
    } else if (p.type === "document_offer") {
      // offered in the answer (canvas.auto: ask): the model sees what it wrote
      line(
        p.documentId
          ? `[Wrote the document "${p.title}" (id ${p.documentId}); the user opened it in the canvas.]`
          : `[Offered the document "${p.title}" in the answer:]\n${p.content}`,
      );
    }
  }
  if (!used.size) return out.trim();
  const calls = [...used].map(([name, k]) => `${name} ${times(k)}`).join(", ");
  const problems = [declined && `${declined} declined`, failed && `${failed} failed`].filter(Boolean).join(", ");
  return `(For this reply I used ${calls}${problems ? ` (${problems})` : ""}. The calls and their results aren't repeated here.)\n\n${out.trim()}`;
}

export function summaryText(node: MessageNode): string {
  return nodeText(node);
}

export function compactionInfo(node: MessageNode): CompactionInfo | undefined {
  return node.content.find((p): p is Extract<MessageNode["content"][number], { type: "compaction" }> => p.type === "compaction")?.info;
}

/** The newest compaction whose cut point lies on `path`, and the index of that cut. */
export function summaryFor(path: MessageNode[], summaries: MessageNode[]): { summary: MessageNode; cut: number } | null {
  const index = new Map(path.map((n, i) => [n.id, i]));
  let best: { summary: MessageNode; cut: number } | null = null;
  for (const s of summaries) {
    const cut = s.parentId ? index.get(s.parentId) : undefined;
    if (cut === undefined) continue;
    if (!best || cut > best.cut || (cut === best.cut && s.createdAt > best.summary.createdAt)) best = { summary: s, cut };
  }
  return best;
}

/** The text of the last user message on a path (what the next turn is about, for the meter). */
function lastUserText(path: MessageNode[]): string | null {
  for (let i = path.length - 1; i >= 0; i--) if (path[i]!.role === "user") return nodeText(path[i]!) || null;
  return null;
}

function preview(text: string, max = 60): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export const SUMMARY_HEADING = "# Summary of the earlier conversation";

/** The graph part's own citation marks ([[g1]]…) as the answer's numbers: after the `offset` sources found before it. */
export function numberGraph(text: string, offset: number): string {
  return text.replace(/\[\[g(\d+)\]\]/g, (_m, n: string) => `[${offset + Number(n)}]`);
}

export function assembleContext(a: AssembleArgs): Assembled {
  const segments: ContextSegment[] = [];
  const system: string[] = [];
  const add = (kind: ContextSegment["kind"], label: string, text: string, items?: ContextItem[]) => {
    if (!text.trim()) return;
    system.push(text);
    segments.push({ kind, label, tokens: estimateTokens(text), items });
  };

  if (a.prompts.global)
    add("global", "AGENTS.md", a.prompts.global, [{ label: "~/.myllama/AGENTS.md", tokens: estimateTokens(a.prompts.global), file: "AGENTS.md" }]);
  const proj = a.prompts.project;
  if (proj?.agents) add("project", `Project: ${proj.name}`, proj.agents);
  if (proj?.modules.length) {
    const text = proj.modules.map((m) => m.text).join("\n\n");
    add(
      "module",
      `Prompt modules (${proj.modules.length})`,
      text,
      proj.modules.map((m) => ({ label: m.title, tokens: estimateTokens(m.text), file: m.file })),
    );
  }
  const pdocs = a.prompts.projectDocs ?? [];
  if (pdocs.length) {
    const text = `# Project documents\n\n${pdocs.map((d) => `<document title="${attr(d.title)}" file="${attr(d.file)}">\n${d.text}\n</document>`).join("\n\n")}`;
    add(
      "project_docs",
      `Project documents (${pdocs.length})`,
      text,
      pdocs.map((d) => ({ label: d.title, tokens: estimateTokens(d.text), file: d.file })),
    );
  }
  if (a.prompts.canvas) add("canvas", "Canvas instructions", a.prompts.canvas);
  if (a.prompts.skills) add("skills", "Skills index", a.prompts.skills);
  if (a.prompts.memory) add("memory", "Memory", a.prompts.memory.text, a.prompts.memory.items);
  if (a.prompts.handles) add("handles", "Documents to read from", a.prompts.handles.text, a.prompts.handles.items);
  if (a.prompts.chatSystem?.trim()) add("chat_system", "Chat system prompt", a.prompts.chatSystem.trim());
  if (a.prompts.instructions?.trim()) add("note", "Assistant", a.prompts.instructions.trim());
  if (a.prompts.spoken) add("note", "Conversation mode", a.prompts.spoken);

  const cut = a.summary ? a.path.findIndex((n) => n.id === a.summary!.parentId) : -1;
  const history = cut >= 0 ? a.path.slice(cut + 1) : a.path;
  const note = modelSwitchNote(history, a.modelRef);
  if (note) add("note", "Model switch note", note);
  if (a.summary) {
    const info = compactionInfo(a.summary);
    add(
      "summary",
      `Summary of ${info?.messages ?? "earlier"} messages`,
      [`${SUMMARY_HEADING}\n\nThe conversation before the messages below was compacted into this summary.\n\n${summaryText(a.summary)}`, keptBlock(info?.kept)]
        .filter(Boolean)
        .join("\n\n"),
    );
  }
  if (a.sourcesBlock) add("sources", "Web sources", a.sourcesBlock);
  if (a.prompts.graph) add("sources", "Knowledge graph", numberGraph(a.prompts.graph.text, a.graphOffset ?? 0), a.prompts.graph.items);
  if (a.prompts.recalled) add("memory", "Recalled memory", a.prompts.recalled.text, a.prompts.recalled.items);

  const messages: ChatMessage[] = [];
  // one system message: some local chat templates handle only a single leading system turn
  if (system.length) messages.push({ role: "system", content: system.join("\n\n") });

  const turns: ContextItem[] = [];
  let turn: ContextItem | null = null;
  for (const n of history) {
    const text = nodeText(n);
    if (n.role === "user") {
      const atts = attachmentsOf(n);
      const u = userMessage(text, atts, a);
      messages.push(u.message);
      const label = preview(text) || "(empty)";
      turn = { label: atts.length ? `${label} (+${atts.length} file${atts.length === 1 ? "" : "s"})` : label, tokens: u.tokens, nodeId: n.id };
      turns.push(turn);
    } else if (n.role === "assistant" && assistantText(n)) {
      const text = assistantText(n);
      messages.push({ role: "assistant", content: text });
      const t = estimateTokens(text) + MESSAGE_OVERHEAD_TOKENS;
      if (turn) turn.tokens += t;
      else turns.push({ label: "(answer)", tokens: t, nodeId: n.id });
    }
  }
  if (turns.length) {
    segments.push({
      kind: "history",
      label: `History (${turns.length} turn${turns.length === 1 ? "" : "s"})`,
      tokens: turns.reduce((s, t) => s + t.tokens, 0),
      // largest first, so it's obvious what to drop
      items: [...turns].sort((x, y) => y.tokens - x.tokens),
    });
  }
  if (a.draft?.trim() || a.draftAttachments?.length) {
    const u = userMessage(a.draft ?? "", a.draftAttachments ?? [], a);
    messages.push(u.message);
    segments.push({
      kind: "draft",
      label: a.draftAttachments?.length ? `Your message (+${a.draftAttachments.length} file${a.draftAttachments.length === 1 ? "" : "s"})` : "Your message",
      tokens: u.tokens,
    });
  }
  // open and @-mentioned documents go in front of the current message, so they never stay in history
  const docs = a.turnDocs ?? [];
  if (docs.length) {
    const block = turnDocsBlock(docs);
    const last = messages.at(-1);
    if (last?.role === "user") messages[messages.length - 1] = { ...last, content: `${block}\n\n${last.content}` };
    else messages.push({ role: "user", content: block });
    const open = docs.filter((d) => d.kind === "open").length;
    segments.push({
      kind: "documents",
      label: open === docs.length ? `Open documents (${open})` : `Documents (${docs.length})`,
      tokens: estimateTokens(block),
      items: docs.map((d) => ({ label: `${d.title}${d.version ? ` · v${d.version}` : ""}`, tokens: estimateTokens(d.content), file: d.file })),
    });
  }
  // framing for the system message and the request itself
  if (segments[0] && messages[0]?.role === "system") segments[0].tokens += MESSAGE_OVERHEAD_TOKENS + 3;
  return { messages, segments, history, summaryAt: a.summary?.createdAt };
}

/** Providers whose next turn resumes a session that keeps earlier thinking (so it counts as input). */
export function keepsThinking(providerType: string | undefined): boolean {
  return providerType === "claude-code" || providerType === "codex" || providerType === "vibe";
}

/** Total heuristic tokens of an assembled context. */
/** Calibration per model, and apart for agent mode (Claude Code's or Codex's whole tool set). */
export function calibrationKey(modelRef: string, agent: boolean): string {
  return agent ? `${modelRef}#agent` : modelRef;
}

/**
 * Split a measured total into myllama's segments (scaled within plausible tokenizer differences) and
 * what the provider adds on top that myllama doesn't see (its own prompt and tools, templates).
 */
export function splitOverhead(total: number, heuristic: number): { scale: number; overhead: number } {
  if (heuristic <= 0) return { scale: 1, overhead: Math.max(0, total) };
  const scale = Math.min(1.25, Math.max(0.8, total / heuristic));
  return { scale, overhead: Math.max(0, Math.round(total - heuristic * scale)) };
}

export function overheadLabel(providerType: string | undefined): string {
  return providerType === "claude-code"
    ? "Claude Code's own prompt and tools"
    : providerType === "codex"
      ? "Codex's own prompt and tools"
      : providerType === "vibe"
        ? "Vibe's own prompt and tools"
        : "Added by the provider (templates, tools)";
}

export function heuristicTotal(a: Assembled): number {
  return a.segments.reduce((n, s) => n + s.tokens, 0);
}

/**
 * The latest answer by this model on the verbatim history whose context we estimated and the provider
 * counted: the anchor for incremental counts.
 */
export function previousSample(a: Assembled, modelRef: string): { heuristic: number; reported: number; createdAt: string; thinking: number } | null {
  for (let i = a.history.length - 1; i >= 0; i--) {
    const n = a.history[i]!;
    if (n.role !== "assistant" || n.modelRef !== modelRef || !n.usage || n.usage.estimated || !n.contextEstimate || !(n.usage.inputTokens > 0)) continue;
    // an answer of several model calls whose first context isn't known can't anchor
    if (n.usage.contextTokens === null) continue;
    // (a compaction since then is fine: the removed part is subtracted at the model's ratio)
    return {
      heuristic: n.contextEstimate,
      reported: n.usage.contextTokens ?? n.usage.inputTokens,
      createdAt: n.createdAt,
      thinking: estimateTokens(nodeText(n, "thinking")),
    };
  }
  return null;
}

function attr(s: string): string {
  return s.replace(/"/g, "'").replace(/[\r\n]+/g, " ");
}

export function turnDocsBlock(docs: TurnDoc[]): string {
  const parts: string[] = [];
  const open = docs.filter((d) => d.kind === "open");
  const mentioned = docs.filter((d) => d.kind === "mentioned");
  if (open.length) {
    parts.push(
      `# Open documents\nThese documents are open in the canvas. Edit them with <edit document="ID" base="VERSION"> as described.\n\n${open
        .map(
          (d) =>
            `<document id="${d.id}" title="${attr(d.title)}" type="${d.type}"${d.language ? ` language="${d.language}"` : ""} version="${d.version}">\n${d.content}\n</document>${d.note ? `\n${d.note}` : ""}`,
        )
        .join("\n\n")}`,
    );
  }
  if (mentioned.length) {
    parts.push(
      `# Referenced project documents\n\n${mentioned.map((d) => `<document title="${attr(d.title)}" file="${attr(d.file ?? "")}">\n${d.content}\n</document>`).join("\n\n")}`,
    );
  }
  return parts.join("\n\n");
}

/** Messages that "Compact now" would summarize: everything before the last `keepTurns` user turns. */
export function compactablePrefix(history: MessageNode[], keepTurns: number): MessageNode[] {
  const userIdx = history.map((n, i) => (n.role === "user" ? i : -1)).filter((i) => i >= 0);
  if (userIdx.length <= keepTurns) return [];
  const cutAt = userIdx[userIdx.length - keepTurns]!;
  const prefix = history.slice(0, cutAt).filter((n) => n.role === "user" || (n.role === "assistant" && nodeText(n)));
  return prefix.length >= 2 ? history.slice(0, cutAt) : [];
}

// ---------- measuring ----------

interface CountCacheEntry {
  at: number;
  tokens: number;
}

const countCache = new Map<string, CountCacheEntry>();

function cacheKey(modelRef: string, messages: ChatMessage[]): string {
  // cheap fingerprint: lengths + edges of every message (full JSON hashing per keystroke would be wasteful)
  return `${modelRef}|${messages.map((m) => `${m.role}:${m.content.length}:${m.content.slice(0, 64)}:${m.content.slice(-64)}`).join("|")}`;
}

export interface WindowInfo {
  window: number | null;
  source: ContextView["windowSource"];
  reserve: number;
  autoCompactAt: number | null;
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

  /** How attachments are sent to this model: images if it can see, documents up to a share of the window. */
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
    const { providers } = this.deps;
    const cfg = this.deps.config();
    const o = providers.override(model.ref);
    let window: number | null = model.contextWindow ?? null;
    let source: WindowInfo["source"] = window ? "model" : null;
    if (o?.numCtx || o?.contextWindow) source = "override";
    else if (provider?.runtimeContextWindow) {
      const rt = await provider.runtimeContextWindow(model.model).catch(() => undefined);
      if (rt) {
        window = rt;
        source = "runtime";
      }
    }
    const type = providers.typeOf(model.provider);
    let reserve: number;
    if (o?.maxOutputTokens) reserve = o.maxOutputTokens;
    else if (type === "anthropic") reserve = Math.min(cfg.maxOutputTokens, model.maxOutput ?? cfg.maxOutputTokens);
    // others don't reserve output space up front; keep room for a typical long answer
    else reserve = Math.min(model.maxOutput ?? 8192, type === "ollama" ? 4096 : 8192);
    if (window) reserve = Math.min(reserve, Math.floor(window * (type === "anthropic" ? 0.4 : 0.25)));
    const autoCompactAt = window && cfg.compaction.auto ? Math.floor((window - reserve) * cfg.compaction.threshold) : null;
    return { window, source, reserve, autoCompactAt };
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
    const draft = assembled.segments.find((s) => s.kind === "draft");
    const heuristic = assembled.segments.reduce((s, x) => s + x.tokens, 0);
    const withoutDraft = draft ? assembled.messages.slice(0, -1) : assembled.messages;
    const baseHeuristic = heuristic - (draft?.tokens ?? 0);

    if (opts.exact !== false && provider?.countTokens && withoutDraft.length && withoutDraft.some((m) => m.role !== "system")) {
      const key = cacheKey(model.ref, withoutDraft);
      let exact = countCache.get(key);
      if (!exact || Date.now() - exact.at > 10 * 60_000) {
        try {
          const tokens = await provider.countTokens({ model: model.model, messages: withoutDraft }, opts.signal);
          exact = { at: Date.now(), tokens };
          countCache.set(key, exact);
          if (countCache.size > 200) countCache.delete(countCache.keys().next().value!);
        } catch {
          exact = undefined;
        }
      }
      if (exact) {
        const scale = baseHeuristic > 0 ? exact.tokens / baseHeuristic : 1;
        return { total: exact.tokens + Math.round((draft?.tokens ?? 0) * scale), method: "count_tokens", scale, overhead: 0 };
      }
    }

    // incremental: what the provider counted for the last send on this path, plus the growth since
    const cal = this.deps.store.calibration(calibrationKey(model.ref, !!opts.agent));
    const ratio = cal?.ratio ?? 1;
    const prev = previousSample(assembled, model.ref);
    // a resumed Claude Code session also holds the previous answer's thinking, which we don't send
    const extra = prev && keepsThinking(this.deps.providers.typeOf(model.provider)) ? prev.thinking : 0;
    let total: number | null = null;
    if (prev && heuristic >= prev.heuristic * 0.5) total = Math.round(prev.reported + (heuristic - prev.heuristic + extra) * ratio);
    // without an anchor, the learned ratio (which absorbs per-turn overhead) is kept to plausible tokenizer differences
    else if (cal) total = Math.round(heuristic * Math.min(1.2, Math.max(0.85, ratio)) + cal.offset);
    if (total === null || total <= 0) return { total: heuristic, method: "heuristic", scale: 1, overhead: 0 };
    return { total, method: "calibrated", ...splitOverhead(total, heuristic) };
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
      ...this.costAndBudgets(model, measured.total, win.reserve, conv?.projectId ?? args.projectId ?? null),
    };
  }

  /** Rough price of the next send and the budgets it would go over (API models only). */
  private costAndBudgets(model: ModelInfo, input: number, reserve: number, projectId: string | null): Pick<ContextView, "estimatedCostUsd" | "budgetWarnings"> {
    const { providers, stats } = this.deps;
    if (providers.billingOf(model.provider) !== "api") return { estimatedCostUsd: null, budgetWarnings: [] };
    const price = providers.pricing(model.ref);
    // a typical answer rather than the full reserve
    const cost = price ? costOf(price, { inputTokens: input, outputTokens: Math.min(reserve, 1500) }) : null;
    const budgets = this.deps.config().budgets;
    if (!stats || !budgets.length) return { estimatedCostUsd: cost, budgetWarnings: [] };
    const warnings = stats
      .budgets(budgets)
      .filter(
        (b) =>
          (b.scope === "total" || (b.scope === "provider" && b.id === model.provider) || (b.scope === "project" && b.id === projectId)) &&
          b.spentUsd + (cost ?? 0) > b.limitUsd,
      );
    return { estimatedCostUsd: cost, budgetWarnings: warnings };
  }
}

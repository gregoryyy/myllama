// Context assembly (DESIGN.md §3.1, §3.2): one assembler builds both what a model is sent and what
// the meter shows, so they can't disagree. Order (stable parts first, for prompt caching): global
// AGENTS.md → project AGENTS.md → project modules → chat-level system prompt → model-switch note →
// compaction summary → [web sources] → history → draft. Also how earlier answers and compactions
// read in the history.
import {
  type AttachmentRef,
  type ChatMessage,
  type CompactionInfo,
  type ContextItem,
  type ContextSegment,
  estimateTokens,
  MESSAGE_OVERHEAD_TOKENS,
  type MessageNode,
  nodeText,
} from "@myllama/core";
import type { ContextContribution } from "@myllama/kernel/hooks";
import { keptBlock } from "../compaction.ts";
import { attachmentsOf, type FileResolver, userMessage } from "./attachments.ts";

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

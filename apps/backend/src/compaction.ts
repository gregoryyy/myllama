// Compaction (DESIGN.md §3.5): summarize the history up to a cut point (the last N turns stay verbatim).
// The summary is stored as a `summary` node hanging off the last summarized node; nothing is deleted,
// so the original messages stay visible and branches made before the compaction are unaffected.
import {
  estimateMessages,
  estimateTokens,
  nodeText,
  type ChatEvent,
  type ChatMessage,
  type CompactionInfo,
  type Effort,
  type KeptItem,
  type MessageNode,
  type SummaryPrefs,
  type Usage,
} from "@myllama/core";

/** `rule: …` at the start of a line of your message: kept word for word through compaction. */
const RULE_LINE = /^[ \t]*(?:rule|regel|règle|regla)[ \t]*:[ \t]*(.+)$/gim;

/**
 * What compaction keeps word for word: `rule:` lines of your messages and messages marked Keep,
 * after the ones an earlier summary already kept (each text once).
 */
export function keptFrom(nodes: MessageNode[], earlier: KeptItem[] = []): KeptItem[] {
  const out = [...earlier];
  const seen = new Set(out.map((k) => k.text.trim().toLowerCase()));
  const add = (k: KeptItem) => {
    const key = k.text.trim().toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(k);
  };
  for (const n of nodes) {
    if (n.role !== "user" && n.role !== "assistant") continue;
    const text = nodeText(n).trim();
    if (n.kept && text) add({ text, nodeId: n.id, kind: "message", role: n.role });
    else if (n.role === "user") for (const m of text.matchAll(RULE_LINE)) add({ text: m[1]!.trim(), nodeId: n.id, kind: "rule" });
  }
  return out;
}

/** The kept rules and messages as a block for the summary in the context. */
export function keptBlock(kept: KeptItem[] | undefined): string {
  if (!kept?.length) return "";
  const rules = kept.filter((k) => k.kind === "rule");
  const msgs = kept.filter((k) => k.kind === "message");
  const parts = ["## Kept word for word", "These rules and messages from earlier in the chat still apply exactly as written, however old they are."];
  if (rules.length) parts.push(`Rules:\n${rules.map((r) => `- ${r.text}`).join("\n")}`);
  for (const m of msgs) parts.push(`${m.role === "assistant" ? "Your earlier message" : "The user's message"}:\n\n${m.text}`);
  return parts.join("\n\n");
}

export interface SummarizeDeps {
  llm: (req: { messages: ChatMessage[]; effort?: Effort }, signal: AbortSignal) => AsyncIterable<ChatEvent>;
  onUsage?: (u: Usage) => void;
}

const INSTRUCTIONS = `You compact a conversation between a user and an AI assistant so it can continue with less context.
Write a faithful, dense summary in markdown with these sections (omit a section only if it would be empty):

## Goals
What the user is trying to achieve, including constraints and preferences they stated.
## Decisions and conclusions
What was settled, and why when the reason matters.
## Key facts and details
Names, numbers, versions, code identifiers, URLs, quotes and other specifics later turns may rely on. Keep exact values.
## Files and artifacts
Files, documents, code or outputs referenced or produced, with what each contains.
## Open questions
What is unresolved or was left for later.

Rules: write in the conversation's language; refer to "the user" and "the assistant"; do not invent anything;
do not address the reader; output only the summary.`;

function transcript(nodes: MessageNode[]): string {
  return nodes
    .filter((n) => n.role === "user" || n.role === "assistant")
    .map((n) => ({ role: n.role, text: nodeText(n).trim() }))
    .filter((m) => m.text)
    .map((m) => `### ${m.role === "user" ? "User" : "Assistant"}\n\n${m.text}`)
    .join("\n\n");
}

export function summarizePrompt(previous: string | null, nodes: MessageNode[], focus?: string, prefs?: SummaryPrefs): ChatMessage[] {
  const parts = [
    previous ? `Summary of the conversation before this part (merge it into your summary):\n\n${previous}` : null,
    `Conversation to summarize:\n\n${transcript(nodes)}`,
    focus?.trim() ? `Focus: ${focus.trim()}` : null,
  ].filter(Boolean);
  const extra = [
    'Lines starting with "rule:" and messages the user marked to keep are carried on word for word elsewhere; you don\'t need to repeat them.',
    prefs?.keep?.trim() ? `For this project, the summary must keep: ${prefs.keep.trim()}.` : null,
    prefs?.maxWords ? `Keep the summary under ${prefs.maxWords} words.` : null,
  ].filter(Boolean);
  return [
    { role: "system", content: `${INSTRUCTIONS}\n\n${extra.join("\n")}` },
    { role: "user", content: parts.join("\n\n---\n\n") },
  ];
}

/** Split messages into chunks of at most ~`budget` estimated tokens (a single huge message is its own chunk). */
export function chunkNodes(nodes: MessageNode[], budget: number): MessageNode[][] {
  const out: MessageNode[][] = [];
  let cur: MessageNode[] = [];
  let size = 0;
  for (const n of nodes) {
    const t = estimateTokens(nodeText(n)) + 8;
    if (cur.length && size + t > budget) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(n);
    size += t;
  }
  if (cur.length) out.push(cur);
  return out;
}

async function complete(deps: SummarizeDeps, messages: ChatMessage[], effort: Effort | undefined, signal: AbortSignal): Promise<string> {
  let text = "";
  for await (const ev of deps.llm({ messages, effort }, signal)) {
    if (ev.type === "text_delta") text += ev.text;
    else if (ev.type === "usage") deps.onUsage?.(ev.usage);
    else if (ev.type === "done" && ev.stopReason === "error") throw new Error(ev.error ?? "summarizer failed");
  }
  if (signal.aborted) throw new Error("stopped");
  // drop a stray leading heading or preamble line like "Here is the summary:"
  return text.replace(/^\s*(here(?:'s| is) (?:the|a) (?:compact(?:ed)? )?summary[^\n]*\n)/i, "").trim();
}

/**
 * Summarize `nodes` (merging a previous summary, if any). Long histories are summarized in chunks that
 * fit the summarizer's window, each folding in the summary so far.
 */
export async function summarize(
  deps: SummarizeDeps,
  args: { previous: string | null; nodes: MessageNode[]; focus?: string; summarizerWindow?: number; effort?: Effort; prefs?: SummaryPrefs },
  signal: AbortSignal,
): Promise<string> {
  const window = args.summarizerWindow ?? 32_000;
  const budget = Math.max(2000, Math.floor(window * 0.55) - estimateTokens(args.previous ?? ""));
  let summary = args.previous;
  for (const chunk of chunkNodes(args.nodes, budget)) {
    summary = await complete(deps, summarizePrompt(summary, chunk, args.focus, args.prefs), args.effort, signal);
    if (!summary) throw new Error("the summarizer returned nothing");
  }
  return summary ?? "";
}

export function compactionStats(
  nodes: MessageNode[],
  previous: string | null,
  summary: string,
): Pick<CompactionInfo, "messages" | "tokensBefore" | "tokensAfter"> {
  const msgs = nodes.filter((n) => (n.role === "user" || n.role === "assistant") && nodeText(n));
  return {
    messages: msgs.length,
    tokensBefore: estimateMessages(msgs.map((n) => ({ content: nodeText(n) }))) + estimateTokens(previous ?? ""),
    tokensAfter: estimateTokens(summary),
  };
}

// Sub-chats (DESIGN.md §10.3 M21): the model hands a step to a helper with its own, empty context (the
// task, the documents it may read, the tools that run without asking) and gets back only the result.
// What the helper read never enters the main chat's context: that is the point.
import type { ChatEvent, ChatMessage, ChatRequest, ToolCall, ToolDef, Usage } from "@myllama/core";
import type { BuiltIn } from "../tools.ts";

export const SUBCHAT_PROMPT =
  "You are a helper working on one step of a larger task for another assistant. Do the task below using the tools, then reply with the result only: " +
  "what you found, with the document ids and sections (or pages, URLs) it came from, so it can be checked. Be complete but brief; no greetings, no questions back. " +
  "Read only what the task needs.";

export interface SubchatRun {
  text: string;
  /** one line per tool call: its summary */
  steps: string[];
  rounds: number;
}

/** Run a helper chat: rounds of model calls and tool calls until it answers (at most `maxRounds`). */
export async function runSubchat(o: {
  chat: (req: ChatRequest, signal: AbortSignal) => AsyncIterable<ChatEvent>;
  request: Omit<ChatRequest, "messages" | "tools" | "toolChoice">;
  task: string;
  toolDefs: ToolDef[];
  runTool: (call: ToolCall) => Promise<{ content: string; isError?: boolean; summary?: string }>;
  signal: AbortSignal;
  onUsage?: (u: Usage) => void;
  maxRounds?: number;
}): Promise<SubchatRun> {
  const max = o.maxRounds ?? 6;
  let messages: ChatMessage[] = [
    { role: "system", content: SUBCHAT_PROMPT },
    { role: "user", content: o.task },
  ];
  const steps: string[] = [];
  for (let round = 0; ; round++) {
    const last = round >= max - 1;
    const calls: ToolCall[] = [];
    let raw: unknown;
    let text = "";
    for await (const ev of o.chat({ ...o.request, messages, tools: o.toolDefs.length ? o.toolDefs : undefined, toolChoice: last ? "none" : undefined }, o.signal)) {
      if (ev.type === "text_delta") text += ev.text;
      else if (ev.type === "tool_call") calls.push(ev.call);
      else if (ev.type === "turn_raw") raw = ev.raw;
      else if (ev.type === "usage") o.onUsage?.(ev.usage);
      else if (ev.type === "done" && ev.stopReason === "error") throw new Error(ev.error ?? "the helper's model failed");
    }
    if (!calls.length || last) return { text: text.trim() || "(the helper found nothing to report)", steps, rounds: round + 1 };
    const results: ChatMessage[] = [];
    for (const call of calls) {
      const out = await o.runTool(call);
      steps.push(out.summary ?? call.name);
      results.push({ role: "tool", toolCallId: call.id, toolName: call.name, content: out.content });
    }
    messages = [...messages, { role: "assistant", content: text, toolCalls: calls, raw }, ...results];
  }
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** The delegate tool: the answer's turn provides `ctx.delegate`. */
export function delegateTool(): BuiltIn {
  return {
    local: true,
    info: { name: "delegate", title: "Sub-chats", description: "The model hands a step (reading many documents, a side question) to a helper with its own context, and gets back only the result." },
    def: {
      name: "delegate",
      description:
        "Hand one step to a helper that starts with an empty context: for example, read 20 files of a folder and report the change-of-control clauses with their sources. " +
        "The helper can use the same reading and search tools; only its result comes back to you, so long readings don't fill your context. Give it a complete, self-contained task.",
      parameters: {
        type: "object",
        properties: {
          task: { type: "string", description: "what to do and what to report back, self-contained" },
        },
        required: ["task"],
      },
    },
    async run(args, ctx) {
      const task = str(args.task);
      if (!task) return { content: "Give the helper a task.", summary: "No task for the helper", isError: true };
      if (!ctx.delegate) return { content: "Sub-chats aren't available here.", summary: "No sub-chats here", isError: true };
      const r = await ctx.delegate(task, ctx.signal);
      const head = task.length > 80 ? `${task.slice(0, 77)}…` : task;
      return {
        content: `Result of the helper (${r.steps.length} tool call${r.steps.length === 1 ? "" : "s"}):\n\n${r.text}`,
        summary: `Sub-chat: ${head} · ${r.steps.length} step${r.steps.length === 1 ? "" : "s"}${r.steps.length ? ` (${r.steps.slice(0, 3).join("; ")}${r.steps.length > 3 ? "; …" : ""})` : ""}`,
      };
    },
  };
}

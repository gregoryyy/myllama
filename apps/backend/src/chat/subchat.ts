// Sub-chats (ROAD.md §3 M21): the model hands a step to a helper with its own, empty context (the
// task, the documents it may read, the tools that run without asking) and gets back only the result.
// What the helper read never enters the main chat's context: that is the point.
import type { ChatEvent, ChatMessage, ChatRequest, ToolCall, ToolDef, Usage } from "@myllama/core";
import type { BuiltIn } from "@myllama/tools/tools";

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
    for await (const ev of o.chat(
      { ...o.request, messages, tools: o.toolDefs.length ? o.toolDefs : undefined, toolChoice: last ? "none" : undefined },
      o.signal,
    )) {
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
    info: {
      name: "delegate",
      title: "Sub-chats",
      description: "The model hands a step (reading many documents, a side question) to a helper with its own context, and gets back only the result.",
    },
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

/** Run `fn` over `items`, at most `limit` at a time, keeping the order of the results. */
export async function pool<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
  return out;
}

/** The delegate_each tool: one helper per item (a file, a document, a question), a few at a time. */
export function delegateEachTool(): BuiltIn {
  return {
    local: true,
    info: {
      name: "delegate_each",
      title: "Sub-agents",
      description: "The model runs the same task over many items (files, documents), one helper each, and gets back each result.",
    },
    def: {
      name: "delegate_each",
      description:
        "Run the same task once per item, each by a helper with its own empty context, several at a time: for example summarize each of 50 files. " +
        'Write the task with {item} where the item goes ("Read {item} and summarize it in three sentences, with its parties and amounts"). ' +
        "You get back each item's result; the readings stay out of your context.",
      parameters: {
        type: "object",
        properties: {
          task: { type: "string", description: "the task, with {item} for the item" },
          items: { type: "array", items: { type: "string" }, description: "file paths, document ids or other items (at most 100)" },
        },
        required: ["task", "items"],
      },
    },
    async run(args, ctx) {
      const task = str(args.task);
      const items = (Array.isArray(args.items) ? args.items : []).filter((x): x is string => typeof x === "string" && !!x.trim()).slice(0, 100);
      if (!task || !items.length) return { content: "Give a task and the items.", summary: "No task or items", isError: true };
      if (!ctx.delegate) return { content: "Sub-agents aren't available here.", summary: "No sub-agents here", isError: true };
      const run = ctx.delegate;
      const results = await pool(items, 3, async (item) => {
        const t = task.includes("{item}") ? task.replaceAll("{item}", item) : `${task}\n\nItem: ${item}`;
        try {
          return { item, ok: true, text: (await run(t, ctx.signal)).text };
        } catch (err) {
          return { item, ok: false, text: `(failed: ${(err as Error).message})` };
        }
      });
      const failed = results.filter((r) => !r.ok).length;
      const body = results.map((r) => `## ${r.item}\n${r.text}`).join("\n\n");
      // the whole set is also kept in the chat's scratch store, to read again later
      const kept = ctx.saveScratch?.({ kind: "result", title: `Sub-agents: ${task.slice(0, 80)}`, text: body });
      return {
        content: `${results.length} results${failed ? ` (${failed} failed)` : ""}${kept ? `; also kept as scratch:${kept.id}` : ""}:\n\n${body}`,
        summary: `Sub-agents: ${results.length} item${results.length === 1 ? "" : "s"}${failed ? `, ${failed} failed` : ""} · ${task.length > 60 ? `${task.slice(0, 57)}…` : task}`,
        isError: failed === results.length,
      };
    },
  };
}

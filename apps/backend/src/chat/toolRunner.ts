// Tools in a chat turn (DESIGN.md §10): which ones are offered, running a call (policy, approval,
// pseudonymization, its row in the answer), and the rows and approvals of an agent's own tools.
import type { AgentRequest, AttachmentRef, Conversation, RuleFiring, ServerChatEvent, ToolCall, ToolCallRecord, ToolDef, WebSource } from "@myllama/core";
import { webSearch } from "@myllama/search";
import type { CanvasWriter } from "@myllama/documents/canvasWriter";
import { stripPlaceholders, type NameMap } from "@myllama/privacy/pseudonyms";
import { builtIns, findTool, approvalRemembered, requestApproval, type ToolContext } from "@myllama/tools/tools";
import { checkCall } from "@myllama/agents/guardrails";
import type { RetrievalScope } from "@myllama/tools/retrieval";
import type { ChatCtx, ResolvedModel } from "./models.ts";

/**
 * Tools offered this turn: the ones selected in the composer (if the model can call tools), plus
 * read_attachment whenever files are attached and the skill tools when skills are on. Native web
 * search replaces our web_search.
 */
/** files a skill may run (M32) */
const SCRIPT = /\.(py|sh|bash|js|mjs|ts|rb)$/i;

export function toolsForTurn(
  ctx: ChatCtx,
  rm: ResolvedModel,
  selected: string[],
  hasAttachments: boolean,
  native: boolean,
  projectId: string | null,
  turn: { text?: string; web?: boolean } = {},
): ToolDef[] {
  if (!rm.model.capabilities.tools) return [];
  const want = new Set(selected);
  // web search is on: myllama searches first or the provider does (turn.web), or the model has the web tools
  const web = !!turn.web || want.has("web_search") || want.has("web_fetch");
  if (hasAttachments) want.add("read_attachment");
  if (ctx.skills.enabled(projectId).length) {
    want.add("load_skill");
    want.add("read_skill_file");
    // in agent mode, a skill's scripts can run in the sandbox (M32)
    if (want.has("run_command") && ctx.skills.enabled(projectId).some((s) => s.resources.some((r) => SCRIPT.test(r)))) want.add("run_skill_script");
  }
  if (native) want.delete("web_search");
  // features add theirs (memory offers remember)
  ctx.hooks.each("offer_tools", { projectId, want, text: turn.text, web });
  const policies = ctx.providers.config.toolPolicies;
  // MCP: "mcp:<server>" selects a server's tools; full names (from a retried answer) select one tool
  const mcp = ctx.mcp.defs(want).filter((d) => (policies[d.name] ?? ctx.mcp.defaultPolicy(d.name)) !== "deny");
  // tools from features that change while running (API tools from apis.yaml)
  const extra = ctx.hooks.extraTools(want).filter((d) => policies[d.name] !== "deny");
  return [
    ...builtIns()
      .filter((t) => want.has(t.def.name) && policies[t.def.name] !== "deny")
      .map((t) => t.def),
    ...mcp,
    ...extra,
  ];
}

export interface ToolTurn {
  ctx: ChatCtx;
  conversation: Conversation;
  toolDefs: ToolDef[];
  /** the answer's parts: tool rows are added here, in order with the text */
  writer: CanvasWriter;
  send: (e: ServerChatEvent) => Promise<void>;
  signal: AbortSignal;
  pseudo: NameMap | null;
  attachments: AttachmentRef[];
  /** sources found so far in this answer; web_search adds to it */
  sources: WebSource[];
  /** documents to read by handle and the reading budget (M21) */
  retrieval?: RetrievalScope;
  /** the chat's working folder, for workspace tools (M22) */
  workspace?: { cwd: string };
  /** hand a step to a helper chat (M21) */
  delegate?: (task: string, signal: AbortSignal) => Promise<{ text: string; steps: string[] }>;
  /** an MCP server asks for a model answer while its tool runs (M32) */
  sample?: ToolContext["sample"];
  /** a tool asks you for a key (M46) */
  askSecret?: ToolContext["askSecret"];
  /** what library_search may return (M31) */
  libraryScope?: { library: boolean; folders: string[]; scopes: string[] };
  /** the chat's text so far, as the model has it: web_fetch reads a URL from it without asking (M28) */
  seen?: () => string;
  /** false where nobody can answer an approval (a helper chat): a call that would ask is declined at once */
  interactive?: boolean;
}

/**
 * Whether a URL appeared in the chat (a message, a search result, a page read): such a page is read
 * without asking. A URL the model made up asks first, since it could carry the chat's contents to
 * whoever owns the address (an injected page can ask for exactly that).
 */
export function urlSeen(url: string, text: string): boolean {
  const u = url.trim().replace(/#.*$/, "");
  if (!u) return false;
  const forms = new Set([u, u.replace(/\/$/, ""), u.replace(/&/g, "&amp;")]);
  try {
    forms.add(decodeURI(u));
  } catch {
    /* as it is */
  }
  return [...forms].some((f) => f.length > 8 && text.includes(f));
}

/** Run one tool call: policy, approval, the tool, and its row in the answer. Returns what the model gets. */
export async function runToolCall(t: ToolTurn, call: ToolCall): Promise<{ content: string; isError?: boolean }> {
  const { ctx, pseudo } = t;
  // with pseudonymization the model writes placeholders: tools on this machine get the real values,
  // tools that send things out (web, MCP servers, APIs) keep the placeholders
  const tool = findTool(call.name) ?? ctx.mcp.tool(call.name) ?? ctx.hooks.toolImpl(call.name);
  const offered = !!tool && t.toolDefs.some((d) => d.name === call.name);
  let realArgs = pseudo ? pseudo.mapStrings(call.arguments, (s) => pseudo.restore(s)) : call.arguments;
  const rec: ToolCallRecord = { id: call.id, name: call.name, arguments: realArgs, status: "running" };
  t.writer.parts.push({ type: "tool_call", call: rec });
  let policy =
    ctx.providers.config.toolPolicies[call.name] ??
    tool?.defaultPolicy ??
    (call.name.startsWith("mcp__") ? (ctx.mcp.defaultPolicy(call.name) ?? "ask") : "auto");
  let out: { content: string; summary: string; isError?: boolean; pulled?: number; files?: ToolCallRecord["files"] };
  // rules (hooks) see the real values; they may stop the call, make it ask first, or change its arguments
  const gate = offered ? await ctx.hooks.gate("before_tool", { conversation: t.conversation, call: { ...call, arguments: realArgs } }) : null;
  for (const f of gate?.firings ?? []) t.writer.parts.push({ type: "rule", firing: f });
  if (gate && !gate.block) {
    if (gate.arguments !== realArgs) rec.arguments = realArgs = gate.arguments;
    if (gate.ask && policy === "auto") policy = "ask";
  }
  // a page no message, result or page named asks first, unless web_fetch is set to run on its own in config.yaml
  let why = gate?.ask;
  if (
    call.name === "web_fetch" &&
    policy === "auto" &&
    !ctx.providers.config.toolPolicies.web_fetch &&
    t.seen &&
    !urlSeen(String(realArgs.url ?? ""), t.seen())
  ) {
    policy = "ask";
    why ??= `Read ${String(realArgs.url ?? "")}: an address nothing in this chat named`;
  }
  const runArgs = pseudo && !tool?.local ? pseudo.mapStrings(realArgs, (s) => pseudo.pseudonymize(s)) : realArgs;
  if (!tool || !offered) {
    out = { content: `There is no tool named ${call.name}.`, summary: `Unknown tool ${call.name}`, isError: true };
  } else if (gate?.block) {
    out = {
      content: `This call was blocked by a rule: ${gate.block} Don't try it again in another way; answer without it, or tell the user.`,
      summary: `${tool.info.title}: blocked by a rule (${gate.block})`,
      isError: true,
    };
    rec.status = "denied";
    rec.blocked = true;
  } else if (policy === "deny") {
    out = { content: "This tool is turned off.", summary: `${tool.info.title}: turned off`, isError: true };
    rec.status = "denied";
  } else if (policy === "ask" && t.interactive === false) {
    rec.status = "denied";
    out = {
      content: "This call needs the user's yes, which a helper can't ask for. Leave it out and say so.",
      summary: `${tool.info.title}: needs a yes (not asked in a helper)`,
    };
  } else if (policy === "ask" && !(await approve(t, rec, why, gate?.always))) {
    rec.status = "denied";
    out = { content: "The user declined this tool call. Answer without it, or ask the user.", summary: `${tool.info.title}: declined` };
  } else {
    await t.send({ type: "tool", call: { ...rec } });
    const t0 = performance.now();
    try {
      out = await tool.run(runArgs, {
        signal: t.signal,
        search: async (q, signal) => {
          const r = await webSearch(pseudo ? stripPlaceholders(q) : q, ctx.search(), {
            limit: 6,
            signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
          });
          return { provider: r.provider, results: r.results };
        },
        fetchPage: (url, signal) => ctx.uploads.readPage(url, { signal, maxChars: 20_000 }),
        attachments: t.attachments,
        readAttachment: (sha) => ctx.uploads.text(sha),
        skills: ctx.skills,
        projectId: t.conversation.projectId,
        onSkill: (name) => ctx.store.skillUsed(name),
        sources: t.sources,
        retrieval: t.retrieval,
        delegate: t.delegate,
        workspace: t.workspace,
        libraryScope: t.libraryScope,
        conversationId: t.conversation.id,
        sample: t.sample,
        askSecret: t.askSecret,
        saveScratch: (item) => ctx.scratch.save(t.conversation.id, item),
      });
      if (out.pulled) rec.pulled = out.pulled;
      if (out.files?.length) rec.files = out.files;
    } catch (err) {
      out = { content: `Error: ${(err as Error).message}`, summary: `${tool.info.title} failed: ${(err as Error).message}`, isError: true };
    }
    rec.ms = Math.round(performance.now() - t0);
    // rules on the result (with real values): redact, replace
    const after = await ctx.hooks.afterTool({
      conversation: t.conversation,
      call: { ...call, arguments: realArgs },
      content: pseudo ? pseudo.restore(out.content) : out.content,
      isError: out.isError,
    });
    for (const f of after.firings) t.writer.parts.push({ type: "rule", firing: f });
    if (after.firings.length) out = { ...out, content: pseudo ? pseudo.pseudonymize(after.content) : after.content, isError: after.isError };
  }
  if (rec.status === "running") rec.status = out.isError ? "error" : "done";
  const shown = pseudo ? pseudo.restore(out.content) : out.content;
  rec.summary = pseudo ? pseudo.restore(out.summary) : out.summary;
  rec.result = shown.length > 4000 ? `${shown.slice(0, 4000)}…` : shown;
  if (out.isError && rec.status === "error") rec.error = shown.slice(0, 300);
  await t.send({ type: "tool", call: { ...rec } });
  return { content: pseudo ? pseudo.pseudonymize(out.content) : out.content, isError: out.isError };
}

/** Ask the user about a call (Allow / Deny in the answer). */
async function approve(
  t: Pick<ToolTurn, "send" | "signal">,
  rec: ToolCallRecord,
  summary?: string,
  always?: { label: string; allow: () => void },
): Promise<boolean> {
  const a = requestApproval(t.signal);
  await t.send({
    type: "tool",
    call: { ...rec, ...(summary ? { summary } : {}) },
    approval: { id: a.id, ...(always ? { remember: true, rememberLabel: always.label } : {}) },
  });
  const ok = await a.decision;
  if (ok && always && approvalRemembered(a.id)) always.allow();
  return ok;
}

/**
 * An agent's own tool calls (Claude Code's Read/Edit/Bash, Codex's commands): rows in the answer,
 * shown with real values, and the approvals the agent asks for.
 */
export class AgentRows {
  private rows = new Map<string, ToolCallRecord>();

  constructor(private readonly t: Pick<ToolTurn, "writer" | "send" | "signal" | "pseudo">) {}

  /** Add or update a row; a declined call stays declined. */
  row(raw: ToolCallRecord): ToolCallRecord {
    const p = this.t.pseudo;
    const call = p
      ? {
          ...raw,
          arguments: p.mapStrings(raw.arguments, (s) => p.restore(s)),
          summary: raw.summary && p.restore(raw.summary),
          result: raw.result && p.restore(raw.result),
          error: raw.error && p.restore(raw.error),
        }
      : raw;
    let rec = this.rows.get(call.id);
    if (!rec) {
      rec = { ...call };
      this.rows.set(call.id, rec);
      this.t.writer.parts.push({ type: "tool_call", call: rec });
    } else {
      const denied = rec.status === "denied";
      Object.assign(rec, call);
      if (denied) rec.status = "denied";
    }
    return rec;
  }

  /** The agent-mode request for the provider: the folder, how much asks first, the approval callback and the guardrails. */
  request(settings: NonNullable<Conversation["agent"]>): AgentRequest {
    return {
      cwd: settings.cwd,
      approvals: settings.approvals,
      guard: async (call) => {
        const t = this.t as ToolTurn;
        if (!t.ctx) return null;
        const why = checkCall(t.ctx.providers.config.guardrails, settings.cwd, call);
        if (!why) return null;
        const firing: RuleFiring = {
          rule: "Guardrail",
          source: "config.yaml guardrails",
          event: "before_tool",
          action: "block",
          detail: `Blocked ${call.name}: ${why}`,
          tool: call.name,
          conversationId: t.conversation?.id,
          at: new Date().toISOString(),
        };
        this.t.writer.parts.push({ type: "rule", firing });
        this.row({
          id: call.id || `guard-${Date.now()}`,
          name: call.name,
          arguments: call.arguments,
          status: "denied",
          blocked: true,
          summary: `${call.name}: blocked by a guardrail (${why})`,
        });
        return `${why}. This is a guardrail set by the user; don't try to get around it.`;
      },
      approve: async (call, prompt) => {
        const rec = this.row({
          id: call.id,
          name: call.name,
          arguments: call.arguments,
          status: "running",
          summary: this.rows.get(call.id)?.summary ?? prompt.title ?? call.name,
        });
        const ok = await approve(this.t, rec, prompt.title);
        if (!ok) rec.status = "denied";
        await this.t.send({ type: "tool", call: { ...rec } });
        return ok;
      },
    };
  }
}

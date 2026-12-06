// Rules (ROAD.md §2 M18): rules.yaml, a project's rules.yaml and a loaded skill's rules.yaml,
// enforced on the hook bus around every chat turn. See rules.ts for the file format.
import { join } from "node:path";
import { activePath, nodeText, type ChatMessage, type Conversation, type RuleFiring } from "@myllama/core";
import { broadcast } from "@myllama/kernel/events";
import type { Feature, Kernel } from "../kernel/feature.ts";
import { PROJECTS_DIR } from "../projects.ts";
import { rewrite, rewriteDeep, ruleSandbox, Rules, runCommand, textMatches, type Rule, type RuleEvent } from "@myllama/agents/rules";

/** Skills loaded in a chat: asked for with `/skill name`, or loaded by the model (load_skill). */
export function loadedSkills(k: Pick<Kernel, "store">, conv: Conversation): string[] {
  const path = activePath(k.store.visibleNodes(conv), conv.activeLeafId);
  const out = new Set<string>();
  for (const n of path) {
    if (n.role === "user") {
      const m = /^\/skill\s+([A-Za-z0-9][\w-]{0,63})/.exec(nodeText(n).trimStart());
      if (m) out.add(m[1]!);
    }
    for (const p of n.content)
      if (p.type === "tool_call" && p.call.name === "load_skill" && typeof p.call.arguments.name === "string") out.add(p.call.arguments.name);
  }
  return [...out];
}

const asSystem = (messages: ChatMessage[], note: string): ChatMessage[] => {
  const i = messages.findIndex((m) => m.role === "system");
  if (i < 0) return [{ role: "system", content: note }, ...messages];
  const out = [...messages];
  out[i] = { ...out[i]!, content: `${out[i]!.content}\n\n${note}` };
  return out;
};

export function rulesFeature(): Feature {
  let rules: Rules;
  const fire = (r: Rule, event: RuleEvent, detail: string, conv: Conversation, tool?: string): RuleFiring => {
    const f: RuleFiring = { rule: r.name, source: r.source, event, action: r.action, detail, tool, conversationId: conv.id, at: new Date().toISOString() };
    rules.record(f);
    return f;
  };
  const scope = (k: Kernel, conv: Conversation, event: RuleEvent, tool?: string) =>
    rules.matching({ event, projectId: conv.projectId ?? null, skills: loadedSkills(k, conv), tool });
  const input = (r: Rule, event: RuleEvent, conv: Conversation, extra: Record<string, unknown>) => ({
    event,
    rule: r.name,
    conversationId: conv.id,
    projectId: conv.projectId ?? null,
    ...extra,
  });

  return {
    id: "rules",
    title: "Rules",
    init(k) {
      rules = new Rules({
        projectFile: (id) => join(PROJECTS_DIR, id, "rules.yaml"),
        skillFile: (name, projectId) => {
          const s = k.skills.get(name, projectId);
          return s ? join(s.dir, "rules.yaml") : null;
        },
        onChange: () => broadcast({ type: "rules_changed" }),
      });
      rules.watch(PROJECTS_DIR);
    },
    hooks: (k) => ({
      before_send: async ({ conversation: conv, messages }) => {
        const firings: RuleFiring[] = [];
        let msgs = messages;
        // what you and the tools put in (the system prompt is myllama's own)
        const own = () =>
          msgs
            .filter((m) => m.role !== "system")
            .map((m) => m.content)
            .join("\n\n");
        for (const r of scope(k, conv, "before_send")) {
          if (!textMatches(r, own())) continue;
          if (r.action === "block") {
            const why = r.message ?? `the rule “${r.name}” stops it`;
            firings.push(fire(r, "before_send", `Didn't send the request: ${why}`, conv));
            return { block: why, firings };
          }
          if (r.action === "rewrite") {
            msgs = msgs.map((m) => (m.role === "system" ? m : { ...m, content: rewrite(r, m.content) }));
            firings.push(fire(r, "before_send", `Changed the request before sending (${r.match} → ${JSON.stringify(r.replace)})`, conv));
          } else if (r.action === "note" && r.message) {
            msgs = asSystem(msgs, r.message);
            firings.push(fire(r, "before_send", `Told the model: ${r.message}`, conv));
          } else if (r.action === "command") {
            const last = [...msgs].reverse().find((m) => m.role === "user");
            const res = await runCommand(r.command!, input(r, "before_send", conv, { text: last?.content ?? "" }), r.timeout, undefined, ruleSandbox(r));
            if (res.error) firings.push(fire(r, "before_send", `The rule's command failed (${res.error}); sent anyway`, conv));
            else if (res.decision === "deny") {
              const why = res.message ?? r.message ?? "the rule's command said no";
              firings.push(fire(r, "before_send", `Didn't send the request: ${why}`, conv));
              return { block: why, firings };
            } else if (typeof res.text === "string" && last) {
              msgs = msgs.map((m) => (m === last ? { ...m, content: res.text! } : m));
              firings.push(fire(r, "before_send", res.message ?? "The rule's command changed your message before sending", conv));
            }
          }
        }
        return { messages: msgs, firings };
      },
      before_tool: async ({ conversation: conv, call }) => {
        const firings: RuleFiring[] = [];
        let args = call.arguments;
        let ask: string | undefined;
        for (const r of scope(k, conv, "before_tool", call.name)) {
          if (!textMatches(r, JSON.stringify(args))) continue;
          if (r.action === "block") {
            const why = r.message ?? `the rule “${r.name}” doesn't allow this call`;
            firings.push(fire(r, "before_tool", `Blocked ${call.name}: ${why}`, conv, call.name));
            return { block: why, firings };
          }
          if (r.action === "ask") {
            ask ??= r.message ?? `The rule “${r.name}” asks you to approve this call`;
            firings.push(fire(r, "before_tool", `Asked before ${call.name}: ${r.message ?? r.name}`, conv, call.name));
          } else if (r.action === "rewrite") {
            args = rewriteDeep(r, args);
            firings.push(fire(r, "before_tool", `Changed the arguments of ${call.name}`, conv, call.name));
          } else if (r.action === "command") {
            const res = await runCommand(r.command!, input(r, "before_tool", conv, { tool: call.name, arguments: args }), r.timeout, undefined, ruleSandbox(r));
            if (res.error) firings.push(fire(r, "before_tool", `The rule's command failed (${res.error}); the call went ahead`, conv, call.name));
            else if (res.decision === "deny") {
              const why = res.message ?? r.message ?? "the rule's command said no";
              firings.push(fire(r, "before_tool", `Blocked ${call.name}: ${why}`, conv, call.name));
              return { block: why, firings };
            } else {
              if (res.decision === "ask") ask ??= res.message ?? r.message ?? `The rule “${r.name}” asks you to approve this call`;
              if (res.arguments && typeof res.arguments === "object") args = res.arguments;
              if (res.decision === "ask" || res.arguments)
                firings.push(
                  fire(r, "before_tool", res.decision === "ask" ? `Asked before ${call.name}` : `Changed the arguments of ${call.name}`, conv, call.name),
                );
            }
          }
        }
        return { arguments: args, ask, firings };
      },
      after_tool: async ({ conversation: conv, call, content, isError }) => {
        const firings: RuleFiring[] = [];
        let text = content;
        let err = isError;
        for (const r of scope(k, conv, "after_tool", call.name)) {
          if (!textMatches(r, text)) continue;
          if (r.action === "block") {
            text = `The result was withheld by a rule: ${r.message ?? r.name}.`;
            err = true;
            firings.push(fire(r, "after_tool", `Withheld the result of ${call.name}: ${r.message ?? r.name}`, conv, call.name));
            break;
          }
          if (r.action === "rewrite") {
            text = rewrite(r, text);
            firings.push(fire(r, "after_tool", `Changed the result of ${call.name} before the model saw it`, conv, call.name));
          } else if (r.action === "command") {
            const res = await runCommand(
              r.command!,
              input(r, "after_tool", conv, { tool: call.name, arguments: call.arguments, content: text }),
              r.timeout,
              undefined,
              ruleSandbox(r),
            );
            if (res.error) firings.push(fire(r, "after_tool", `The rule's command failed (${res.error})`, conv, call.name));
            else if (res.decision === "deny") {
              text = `The result was withheld by a rule: ${res.message ?? r.message ?? r.name}.`;
              err = true;
              firings.push(fire(r, "after_tool", `Withheld the result of ${call.name}: ${res.message ?? r.message ?? r.name}`, conv, call.name));
              break;
            } else if (typeof res.text === "string") {
              text = res.text;
              firings.push(fire(r, "after_tool", res.message ?? `Changed the result of ${call.name}`, conv, call.name));
            }
          }
        }
        return firings.length ? { content: text, isError: err, firings } : undefined;
      },
      after_answer: async ({ conversation: conv, text }) => {
        const firings: RuleFiring[] = [];
        for (const r of scope(k, conv, "after_answer")) {
          if (!textMatches(r, text)) continue;
          if (r.action === "note") firings.push(fire(r, "after_answer", r.message ?? r.name, conv));
          else if (r.action === "command") {
            const res = await runCommand(r.command!, input(r, "after_answer", conv, { text }), r.timeout, undefined, ruleSandbox(r));
            if (res.error) firings.push(fire(r, "after_answer", `The rule's command failed (${res.error})`, conv));
            else if (res.decision === "deny" || res.message) firings.push(fire(r, "after_answer", res.message ?? r.message ?? `Flagged by “${r.name}”`, conv));
          }
        }
        return { firings };
      },
    }),
    routes(app, k) {
      app.get("/api/rules", (c) => c.json(rules.view(k.projects.list().map((p) => p.id))));
    },
  };
}

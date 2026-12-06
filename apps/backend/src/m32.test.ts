import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ChatEvent, ServerChatEvent, ToolCallRecord } from "@myllama/core";
import { answerApproval } from "@myllama/tools/tools";
import { sampler } from "./chat/sampling.ts";
import { skillMentions, userMessage } from "./context.ts";
import { projectSkillSwitch } from "./features/tools.ts";
import { resourceFileName } from "./routes/mcpRoutes.ts";
import { Skills } from "./skills.ts";

/** a chat turn whose model answers from a script, and the events it sends */
function turn(reply = "Thursday.") {
  const sent: ServerChatEvent[] = [];
  const asked: unknown[] = [];
  const rm = {
    ref: "ollama:test",
    modelId: "test",
    providerId: "ollama",
    model: { displayName: "Test model" },
    provider: {
      chat: async function* (req: unknown): AsyncGenerator<ChatEvent> {
        asked.push(req);
        yield { type: "text_delta", text: reply };
        yield { type: "done", stopReason: "end" };
      },
    },
  } as never;
  const writer = { parts: [] as Array<{ type: string; call?: ToolCallRecord }> };
  // the chat's model, as modelCalls asks it (the model id filled in)
  const calls = {
    stream: (_ref: string, r: object, o: { signal?: AbortSignal }) =>
      (rm as { provider: { chat: (r: unknown, s?: AbortSignal) => AsyncIterable<ChatEvent> } }).provider.chat({ model: "test", ...r }, o.signal),
  } as never;
  const t = {
    conversationId: `c-${Math.random()}`,
    rm,
    pseudo: null,
    calls,
    writer,
    send: async (e: ServerChatEvent) => void sent.push(e),
    signal: new AbortController().signal,
  };
  return { t, sent, asked, writer };
}
const req = (server = "notes") => ({
  server,
  messages: [{ role: "user" as const, text: "When do we deploy?" }],
  systemPrompt: "One sentence.",
  maxTokens: 50,
  signal: new AbortController().signal,
});
/** answer the approval the sampler is waiting for */
async function answer(sent: ServerChatEvent[], ok: boolean, remember = false) {
  for (let i = 0; i < 50 && !sent.some((e) => e.type === "tool" && e.approval); i++) await new Promise((r) => setTimeout(r, 5));
  const a = sent.find((e) => e.type === "tool" && e.approval) as Extract<ServerChatEvent, { type: "tool" }>;
  expect(a.approval).toMatchObject({ remember: true });
  expect(a.call).toMatchObject({ name: "mcp_sampling", arguments: { server: "notes", prompt: "When do we deploy?", system: "One sentence.", maxTokens: 50 } });
  answerApproval(a.approval!.id, ok, remember);
}

describe("MCP sampling (M32)", () => {
  it("asks first, answers with the chat's model, and remembers 'for this chat'", async () => {
    const { t, sent, asked, writer } = turn();
    const sample = sampler(t);
    const p = sample(req());
    await answer(sent, true, true);
    expect(await p).toEqual({ text: "Thursday.", model: "ollama:test", stopReason: "endTurn" });
    expect(asked[0]).toMatchObject({
      model: "test",
      messages: [
        { role: "system", content: "One sentence." },
        { role: "user", content: "When do we deploy?" },
      ],
      options: { maxOutputTokens: 50 },
    });
    expect(writer.parts.at(-1)).toMatchObject({ type: "tool_call", call: { status: "done", result: "Thursday." } });
    // remembered: the next request from this server in this chat doesn't ask
    sent.length = 0;
    expect((await sample(req())).text).toBe("Thursday.");
    expect(sent.some((e) => e.type === "tool" && e.approval)).toBe(false);
  });

  it("tells the server when you decline", async () => {
    const { t, sent, asked } = turn();
    const p = sampler(t)(req());
    await answer(sent, false);
    await expect(p).rejects.toThrow(/declined/);
    expect(asked).toHaveLength(0);
  });
});

describe("@skill and project switches (M32)", () => {
  it("finds @names and puts the skills named in front of the message", () => {
    expect(skillMentions("Use @pdf-forms and (@notes) but not me@example.com")).toEqual(["pdf-forms", "notes"]);
    const skillText = (n: string) => (n === "pdf-forms" ? "# Skill: pdf-forms\nFill PDF forms." : null);
    const m = userMessage("Please @pdf-forms this, @nobody too", [], { skillText }).message.content;
    expect(m).toMatch(
      /^# Skill: pdf-forms\nFill PDF forms\.\n\n---\nThe user mentioned @pdf-forms: follow this skill \(above\) for this message:\n\nPlease @pdf-forms this, @nobody too$/,
    );
    expect(userMessage("No mention here", [], { skillText }).message.content).toBe("No mention here");
  });

  it("turn a skill on or off for one project, over the global switch", () => {
    const base = mkdtempSync(join(tmpdir(), "myllama-m32s-"));
    for (const n of ["notes", "pdf-forms"]) {
      mkdirSync(join(base, "skills", n), { recursive: true });
      writeFileSync(join(base, "skills", n, "SKILL.md"), `---\nname: ${n}\ndescription: ${n} skill\n---\nDo ${n}.`);
    }
    const switches: Record<string, { off: string[]; on: string[] }> = { a: { off: ["notes"], on: [] }, b: { off: [], on: ["pdf-forms"] } };
    const skills = new Skills(
      () => [{ dir: join(base, "skills"), kind: "myllama", depth: 1 }],
      () => ["pdf-forms"],
      undefined,
      undefined,
      (id) => switches[id] ?? null,
    );
    const on = (p?: string) => skills.enabled(p).map((s) => s.name);
    expect(on()).toEqual(["notes"]);
    expect(on("a")).toEqual([]);
    expect(on("b")).toEqual(["notes", "pdf-forms"]);
    expect(skills.list("b").find((s) => s.name === "pdf-forms")?.projectSwitch).toBe("on");
    expect(projectSkillSwitch({ off: ["notes"], on: [] }, "notes", true)).toEqual({ off: [], on: ["notes"] });
    expect(projectSkillSwitch({ off: ["notes"], on: [] }, "notes", null)).toEqual({ off: [], on: [] });
  });

  it("names an attached resource after it, with an extension its type implies", () => {
    expect(resourceFileName("Team readme", "text/markdown")).toBe("Team readme.md");
    expect(resourceFileName("report.pdf", "application/pdf")).toBe("report.pdf");
    expect(resourceFileName("../../etc", "text/plain")).toBe("etc.txt");
  });
});

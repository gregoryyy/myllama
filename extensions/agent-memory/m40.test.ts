import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@myllama/core";
import { Episodes, parseEpisode, parseReflection, transcript } from "./server/episodes.ts";
import { sparingEpisodes, type Known } from "./server/extract.ts";
import { Proposals } from "./server/proposals.ts";
import { AgentMemory } from "./server/store.ts";

type Req = { messages: ChatMessage[] };
const text = (m: ChatMessage) => (typeof m.content === "string" ? m.content : "");

/** A memory extension's context with one chat in a project and a model that answers from a script. */
function setup(replies: Array<(req: Req) => string>, opts: { exchanges?: number; projectId?: string | null } = {}) {
  const db = new DatabaseSync(":memory:");
  const mem = new AgentMemory(db);
  const proposals = new Proposals(db, mem);
  const n = opts.exchanges ?? 2;
  const nodes = Array.from({ length: n * 2 }, (_, i) => ({
    id: `n${i}`,
    conversationId: "c1",
    parentId: i ? `n${i - 1}` : null,
    role: i % 2 ? "assistant" : "user",
    content: [{ type: "text", text: i % 2 ? `Answer ${i}` : i === 0 ? "Should we take the train or fly to Lisbon?" : "Then let's book the night train." }],
    modelRef: i % 2 ? "ollama:x" : undefined,
    createdAt: `2026-11-30T10:0${i}:00.000Z`,
  }));
  const conv = { id: "c1", title: "Trip plan", projectId: opts.projectId === undefined ? "trip" : opts.projectId, activeLeafId: nodes.at(-1)!.id, updatedAt: "2026-11-30T10:09:00.000Z" };
  const asked: string[] = [];
  const ctx = {
    db,
    config: () => ({ memoryEnabled: true, memoryExtract: { enabled: true, confirm: "all", model: "ollama:x" } }),
    chats: { getConversation: (id: string) => (id === "c1" ? conv : undefined), ancestors: () => nodes, listConversations: () => [conv] },
    models: {
      resolve: async () => ({
        ref: "ollama:x",
        providerId: "ollama",
        modelId: "x",
        provider: {
          chat: async function* (req: Req) {
            asked.push(req.messages.map(text).join("\n"));
            yield { type: "text_delta", text: replies.shift()?.(req) ?? "{}" };
            yield { type: "done", stopReason: "end" };
          },
        },
      }),
      billing: () => "local",
      options: () => ({}),
      list: async () => [],
    },
  } as never;
  return { db, mem, proposals, episodes: new Episodes(ctx, mem, proposals), asked, conv };
}

const EPISODE = '{"summary":"The user asked whether to take the train or fly to Lisbon and decided to book the night train.","about":["Lisbon","night train"]}';
const idIn = (req: Req) => /\[(i_[0-9a-f]{8})\]/.exec(req.messages.map(text).join("\n"))?.[1] ?? "";

describe("episodes (M40)", () => {
  it("record what a chat did, once, and tell the project's next chat", async () => {
    const reflection = (req: Req) => `{"items":[{"kind":"decision","text":"The user travels to Lisbon by night train.","because":["${idIn(req)}"],"about":["Lisbon"]}]}`;
    const { mem, proposals, episodes, asked } = setup([() => EPISODE, reflection]);
    expect(await episodes.write("c1")).toBe(true);
    const [ep] = mem.itemsOfKind(["episode"], { projectId: "trip", conversationId: null });
    expect(ep?.text).toBe("Chat “Trip plan” (2026-11-30): The user asked whether to take the train or fly to Lisbon and decided to book the night train.");
    expect(ep?.scope).toBe("project");
    expect(asked[0]).toContain("User: Should we take the train or fly to Lisbon?");
    // nothing new: no second episode, no model call
    expect(await episodes.write("c1")).toBe(false);
    expect(asked).toHaveLength(2);

    // reflection's decision waits in the inbox, showing the episode it rests on
    const [s] = proposals.list({ status: "pending" });
    expect(s?.source).toBe("reflection");
    expect(s?.label).toBe("The user travels to Lisbon by night train.");
    expect(s?.quote).toContain("Chat “Trip plan”");
    const kept = proposals.accept(s!.id);
    expect(mem.item(kept.resultId!)?.kind).toBe("decision");
    expect(mem.edgesOf(kept.resultId!).some((e) => e.rel === "because" && e.dst === ep!.id)).toBe(true);

    // another chat in the project is told what happened last time; the chat itself isn't
    expect(mem.card("What's next?", { projectId: "trip", conversationId: "c2" })?.text).toContain(`Last time in this project: ${ep!.text}`);
    expect(mem.card("What's next?", { projectId: "trip", conversationId: "c1" })?.text ?? "").not.toContain("Last time in this project");
    expect(mem.card("What's next?", { projectId: "other", conversationId: "c3" })?.text ?? "").not.toContain("Last time in this project");
  });

  it("skip a chat of one exchange, and keep chats outside projects in the user's memory without reflecting", async () => {
    const one = setup([() => EPISODE], { exchanges: 1 });
    expect(await one.episodes.write("c1")).toBe(false);
    expect(one.asked).toHaveLength(0);
    const loose = setup([() => EPISODE], { projectId: null });
    expect(await loose.episodes.write("c1")).toBe(true);
    expect(loose.mem.itemsOfKind(["episode"], { projectId: null, conversationId: null })[0]?.scope).toBe("user");
    expect(loose.asked).toHaveLength(1);
  });

  it("find chats that have gone quiet, once per change", async () => {
    const { episodes, asked } = setup([() => EPISODE, () => '{"items":[]}']);
    const t = Date.parse("2026-11-30T10:09:00.000Z");
    episodes.sweep(t + 3600_000);
    await episodes.settled();
    expect(asked).toHaveLength(0);
    episodes.sweep(t + 4 * 3600_000);
    await episodes.settled();
    expect(asked).toHaveLength(2);
    episodes.sweep(t + 5 * 3600_000);
    await episodes.settled();
    expect(asked).toHaveLength(2);
    // weeks later the chat is left alone
    expect(setup([]).episodes.sweep(t + 30 * 24 * 3600_000)).toBeUndefined();
  });

  it("are never updated or retired by the suggestions after an answer", () => {
    const known: Known[] = [
      { id: "i_0000000e", text: "Chat “Trip” (2026-11-30): the user decided to fly.", date: "2026-11-30", episode: true },
      { id: "i_0000000f", text: "The user flies to Porto.", date: "2026-11-30" },
    ];
    const base = { source: "user_said" as const, quote: null, date: null };
    const got = sparingEpisodes(
      [
        { ...base, kind: "retire", data: { text: "x", by: null }, bearing: "updates", against: "i_0000000e" },
        { ...base, kind: "item", data: { text: "The user takes the train.", kind: "fact", about: [], scope: "user", importance: 5 }, bearing: "updates", against: "i_0000000e", others: [{ id: "i_0000000f" }, { id: "i_0000000e" }] },
        { ...base, kind: "retire", data: { text: "y", by: null }, bearing: "updates", against: "i_0000000f" },
      ],
      known,
    );
    expect(got.map((s) => [s.kind, s.bearing, s.against, s.others?.map((o) => o.id)])).toEqual([
      ["item", "new", null, ["i_0000000f"]],
      ["retire", "updates", "i_0000000f", undefined],
    ]);
  });

  it("read the start and the end of a long chat, and parse what the model says", () => {
    const long = Array.from({ length: 40 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", text: `message ${i} ${"x".repeat(900)}` }) as const);
    const t = transcript(long, 6000);
    expect(t.startsWith("User: message 0")).toBe(true);
    expect(t).toContain("messages left out");
    expect(t.trimEnd().endsWith(`message 39 ${"x".repeat(900)}`)).toBe(true);
    expect(parseEpisode('{"summary":"short"}')).toBeNull();
    expect(parseEpisode(EPISODE)?.about).toEqual(["Lisbon", "night train"]);
    const eps = [{ id: "i_00000001", date: "2026-11-30", text: "Chat “A”: …" }];
    const got = parseReflection(
      '{"items":[{"kind":"lesson","text":"Night trains need booking a month ahead.","because":["i_00000001","i_99999999"]},{"kind":"decision","text":"Uncited decision here.","because":["i_99999999"]},{"kind":"fact","text":"Not a lesson or a decision.","because":["i_00000001"]},{"kind":"decision","text":"Already kept decision.","because":["i_00000001"]}]}',
      eps,
      [{ text: "Already kept decision." }],
    );
    expect(got.map((s) => s.kind === "item" && [s.data.kind, s.data.because])).toEqual([["lesson", ["i_00000001"]]]);
  });
});

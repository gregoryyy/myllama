import { describe, expect, it } from "vitest";
import { activePath, type MessageNode } from "@myllama/core";
import { Store } from "./db.ts";

function turn(store: Store, conversationId: string, parentId: string | null, q: string, a: string) {
  const u = store.insertNode({ conversationId, parentId, role: "user", content: [{ type: "text", text: q }] });
  const r = store.insertNode({ conversationId, parentId: u.id, role: "assistant", content: [{ type: "text", text: a }] });
  return { u, r };
}

const ids = (nodes: MessageNode[]) => nodes.map((n) => n.id);

describe("Store branching", () => {
  it("a branch sees the origin's path up to the branch point, and only that", () => {
    const s = new Store(":memory:");
    const c = s.createConversation("orig");
    const t1 = turn(s, c.id, null, "q1", "a1");
    const t2 = turn(s, c.id, t1.r.id, "q2", "a2");
    const retry = s.insertNode({ conversationId: c.id, parentId: t1.u.id, role: "assistant", content: [] }); // sibling of a1

    const b = s.branchConversation(t1.r.id, "orig");
    expect(b.branchedFrom).toBe(t1.r.id);
    expect(b.rootId).toBe(t1.u.id);
    expect(b.activeLeafId).toBe(t1.r.id);
    expect(ids(s.visibleNodes(b))).toEqual([t1.u.id, t1.r.id]);
    expect(s.isVisible(b, t2.u.id)).toBe(false);
    expect(s.isVisible(b, retry.id)).toBe(false);

    // continuing the branch adds nodes owned by the branch, parented on the shared node
    const t3 = turn(s, b.id, t1.r.id, "q3", "a3");
    expect(ids(activePath(s.visibleNodes(b), t3.r.id))).toEqual([t1.u.id, t1.r.id, t3.u.id, t3.r.id]);
    // the origin doesn't see the branch's nodes
    expect(s.visibleNodes(s.getConversation(c.id)!).some((n) => n.id === t3.u.id)).toBe(false);
  });

  it("deleting an origin with branches hides it; deleting the last branch purges both", () => {
    const s = new Store(":memory:");
    const c = s.createConversation("orig");
    const t1 = turn(s, c.id, null, "q1", "a1");
    const b = s.branchConversation(t1.r.id, "orig");
    const t2 = turn(s, b.id, t1.r.id, "q2", "a2");

    expect(s.deleteConversation(c.id)).toBe(true);
    expect(s.getConversation(c.id)).toBeUndefined(); // hidden
    expect(s.listConversations().map((x) => x.id)).toEqual([b.id]);
    // the branch still has its full history
    expect(ids(activePath(s.visibleNodes(b), t2.r.id))).toEqual([t1.u.id, t1.r.id, t2.u.id, t2.r.id]);

    expect(s.deleteConversation(b.id)).toBe(true);
    expect(s.getNode(t1.u.id)).toBeUndefined(); // origin purged once nothing depends on it
    expect(s.getConversation(c.id, { includeDeleted: true })).toBeUndefined();
  });

  it("switching the active leaf doesn't bump updated_at", () => {
    const s = new Store(":memory:");
    const c = s.createConversation("x");
    const t1 = turn(s, c.id, null, "q", "a");
    const before = s.updateConversation(c.id, { activeLeafId: t1.r.id })!.updatedAt;
    const after = s.updateConversation(c.id, { activeLeafId: t1.u.id }, { touch: false })!;
    expect(after.updatedAt).toBe(before);
    expect(after.activeLeafId).toBe(t1.u.id);
    expect(after.title).toBe("x");
  });
});

describe("chat settings and answer details", () => {
  it("keeps a chat's library setting (also on branches) and how each answer was made", () => {
    const s = new Store(":memory:");
    const c = s.createConversation("lib", { library: true });
    expect(s.getConversation(c.id)!.library).toBe(true);
    expect(s.updateConversation(c.id, { library: null })!.library).toBeNull();
    s.updateConversation(c.id, { library: false });
    const u = s.insertNode({ conversationId: c.id, parentId: null, role: "user", content: [] });
    const a = s.insertNode({
      conversationId: c.id,
      parentId: u.id,
      role: "assistant",
      content: [],
      modelRef: "ollama:qwen3:8b",
      params: { providerType: "ollama", effort: "low", temperature: 0.2, contextWindow: 32768, webSearch: false, library: false },
    });
    expect(a.params).toMatchObject({ effort: "low", temperature: 0.2, contextWindow: 32768 });
    s.setNodeParams(a.id, { ...a.params, tools: ["calculator"] });
    expect(s.getNode(a.id)!.params!.tools).toEqual(["calculator"]);
    expect(s.branchConversation(a.id, "lib", s.getConversation(c.id)!).library).toBe(false);
  });
});

describe("starred answers", () => {
  it("stars and unstars answers and lists each with a chat that still shows it", () => {
    const s = new Store(":memory:");
    const c = s.createConversation("orig");
    const t1 = turn(s, c.id, null, "q1", "a1");
    const t2 = turn(s, c.id, t1.r.id, "q2", "a2");
    expect(s.setStarred(t1.r.id, true)!.starredAt).toBeTruthy();
    s.setStarred(t2.r.id, true);
    expect(
      s
        .starredNodes()
        .map((x) => x.node.id)
        .sort(),
    ).toEqual([t1.r.id, t2.r.id].sort());
    s.setStarred(t2.r.id, false);
    expect(s.getNode(t2.r.id)!.starredAt).toBeUndefined();
    // the origin is deleted while a branch still uses a1: the branch shows the starred answer
    const b = s.branchConversation(t1.r.id, "orig", s.getConversation(c.id)!);
    s.deleteConversation(c.id);
    expect(s.starredNodes()).toEqual([expect.objectContaining({ conversation: expect.objectContaining({ id: b.id }) })]);
  });
});

describe("search across chats", () => {
  it("finds messages by every word (the last as a prefix), keeps the index current, and matches titles", () => {
    const s = new Store(":memory:");
    const a = s.createConversation("Lisbon trip");
    const t1 = turn(s, a.id, null, "Where should we stay in Lisbon?", "Alfama is quiet and close to the Sé.");
    const b = s.createConversation("Bread");
    turn(s, b.id, null, "A sourdough schedule please", "Feed the starter at 8, mix at noon.");
    expect(s.searchChats("alfama").map((r) => r.conversation.id)).toEqual([a.id]);
    expect(s.searchChats("sourdough sched")[0]!.hits[0]!.snippet).toContain("\u0001sourdough\u0002");
    expect(s.searchChats("alfama bread")).toEqual([]);
    // an answer that changes is searchable by its new text
    s.finishNode(t1.r.id, {
      content: [{ type: "text", text: "Try Graça for the views." }],
      usage: undefined,
      stopReason: "end",
      error: undefined,
      providerState: undefined,
    });
    expect(s.searchChats("graça").map((r) => r.conversation.id)).toEqual([a.id]);
    expect(s.searchChats("alfama")).toEqual([]);
    // a title alone is a match
    expect(s.searchChats("lisbon trip")[0]).toMatchObject({ titleMatch: true });
    expect(s.searchChats("   ")).toEqual([]);
  });
});

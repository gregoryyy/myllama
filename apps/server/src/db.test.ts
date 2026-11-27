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

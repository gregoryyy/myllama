import { describe, expect, it } from "vitest";
import { activePath, latestLeaf, siblingsOf, type MessageNode } from "./index.ts";

let t = 0;
function node(id: string, parentId: string | null, role: MessageNode["role"]): MessageNode {
  t += 1;
  return { id, conversationId: "c", parentId, role, content: [], createdAt: new Date(1_700_000_000_000 + t * 1000).toISOString() };
}

//  u1 ─ a1 ─ u2 ─ a2
//     └ a1b         └ a2b ─ u3 ─ a3
//  u1b (edited first message) ─ a4
const nodes = [
  node("u1", null, "user"),
  node("a1", "u1", "assistant"),
  node("u2", "a1", "user"),
  node("a2", "u2", "assistant"),
  node("a1b", "u1", "assistant"),
  node("a2b", "u2", "assistant"),
  node("u3", "a2b", "user"),
  node("a3", "u3", "assistant"),
  node("u1b", null, "user"),
  node("a4", "u1b", "assistant"),
];
const byId = (id: string) => nodes.find((n) => n.id === id)!;

describe("tree helpers", () => {
  it("activePath walks leaf → root", () => {
    expect(activePath(nodes, "a3").map((n) => n.id)).toEqual(["u1", "a1", "u2", "a2b", "u3", "a3"]);
    expect(activePath(nodes, null)).toEqual([]);
  });

  it("siblingsOf returns same-parent nodes oldest first, including root-level user nodes", () => {
    expect(siblingsOf(nodes, byId("a1b")).map((n) => n.id)).toEqual(["a1", "a1b"]);
    expect(siblingsOf(nodes, byId("u1")).map((n) => n.id)).toEqual(["u1", "u1b"]);
    expect(siblingsOf(nodes, byId("u3")).map((n) => n.id)).toEqual(["u3"]);
  });

  it("latestLeaf follows the newest child down", () => {
    expect(latestLeaf(nodes, "a1")).toBe("a3");
    expect(latestLeaf(nodes, "a2")).toBe("a2");
    expect(latestLeaf(nodes, "u1b")).toBe("a4");
  });
});

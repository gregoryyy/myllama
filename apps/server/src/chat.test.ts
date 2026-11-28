import { describe, expect, it } from "vitest";
import type { MessageNode } from "@myllama/core";
import { toChatMessages } from "./chat/index.ts";

const node = (role: MessageNode["role"], text: string, modelRef?: string): MessageNode => ({
  id: Math.random().toString(36),
  conversationId: "c",
  parentId: null,
  role,
  content: text ? [{ type: "text", text }] : [],
  modelRef,
  createdAt: "",
});

describe("toChatMessages model-switch note", () => {
  const path = [node("user", "who are you"), node("assistant", "I'm Flint", "ollama:flint:40b"), node("user", "who are you")];

  it("adds no note when the model is unchanged", () => {
    const msgs = toChatMessages(path, null, "ollama:flint:40b");
    expect(msgs[0]!.role).toBe("user");
  });

  it("names the earlier and current model in one system message after the global prompt", () => {
    const msgs = toChatMessages(path, "Be brief.", "ollama:inkling-2-mini:latest");
    expect(msgs.filter((m) => m.role === "system")).toHaveLength(1);
    expect(msgs[0]!.content).toMatch(/^Be brief\.\n\nNote: this conversation switched models/);
    expect(msgs[0]!.content).toContain("(flint:40b)");
    expect(msgs[0]!.content).toContain("You are inkling-2-mini:latest");
  });

  it("ignores failed answers with no text", () => {
    const msgs = toChatMessages([node("user", "hi"), node("assistant", "", "ollama:other"), node("user", "hi")], null, "ollama:x");
    expect(msgs[0]!.role).toBe("user");
  });
});

import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { ChatEvent, ChatRequest } from "@myllama/core";
import { handleRewrite } from "./rewrite.ts";
import type { HookBus } from "@myllama/kernel/hooks";
import { modelCalls } from "../modelCalls.ts";
import type { Providers } from "../providers.ts";
import type { ChatCtx } from "./models.ts";

describe("⌘K rewrite in a chat not created yet (M28)", () => {
  it("is masked as the chat will be: its project and switches", async () => {
    const asked: unknown[] = [];
    const sent: ChatRequest[] = [];
    const provider = {
      chat: async function* (r: ChatRequest): AsyncGenerator<ChatEvent> {
        sent.push(r);
        yield { type: "text_delta", text: "Shorter." } as ChatEvent;
        yield { type: "done", stopReason: "end" } as ChatEvent;
      },
    };
    const providers = {
      get: () => provider,
      model: async () => ({ capabilities: { chat: true } }),
      billingOf: () => "api",
      override: () => undefined,
      typeOf: () => "anthropic",
      config: { maxOutputTokens: 1000 },
    } as unknown as Providers;
    const hooks = {
      first: (_name: string, a: { conv: unknown }) => {
        asked.push(a.conv);
        return null;
      },
    } as unknown as HookBus;
    const ctx = {
      store: { getConversation: () => undefined },
      calls: modelCalls({ providers, store: { insertUsage: () => {} }, hooks, budgets: () => [] }),
    } as unknown as ChatCtx;
    const app = new Hono();
    app.post("/api/rewrite", (c) => handleRewrite(c, ctx));
    const res = await app.request("/api/rewrite", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: "A long sentence about Anna.",
        instruction: "shorter",
        modelRef: "anthropic:claude-x",
        conversationId: null,
        projectId: "p1",
        pseudonymize: true,
        mask: null,
      }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ text: "Shorter." });
    // the masking rules are asked for: before M28 a chat not created yet sent the text as it was
    expect(asked).toEqual([{ projectId: "p1", pseudonymize: true, mask: null }]);
    expect(sent).toHaveLength(1);
  });
});

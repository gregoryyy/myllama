import { describe, expect, it } from "vitest";
import { toolsForTurn } from "./toolRunner.ts";
import type { ChatCtx, ResolvedModel } from "./models.ts";

/** What features hear in offer_tools for a turn with these choices. */
function offered(selected: string[], turn: { text?: string; web?: boolean }) {
  const seen: Array<{ web?: boolean; text?: string }> = [];
  const ctx = {
    skills: { enabled: () => [] },
    hooks: { each: (_: string, s: { web?: boolean; text?: string }) => seen.push({ web: s.web, text: s.text }), extraTools: () => [] },
    providers: { config: { toolPolicies: {} } },
    mcp: { defs: () => [], defaultPolicy: () => undefined },
  } as unknown as ChatCtx;
  const rm = { model: { capabilities: { tools: true } } } as unknown as ResolvedModel;
  toolsForTurn(ctx, rm, selected, false, false, null, turn);
  return seen[0];
}

describe("tools for a turn (M46)", () => {
  it("tells features web search is on when the model has the web tools, not only when myllama searches", () => {
    expect(offered(["web_search", "web_fetch"], { text: "hi" })).toEqual({ web: true, text: "hi" });
    expect(offered([], { web: true })).toMatchObject({ web: true });
    expect(offered(["calculator"], {})).toMatchObject({ web: false });
  });
});

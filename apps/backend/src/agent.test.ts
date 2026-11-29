import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { agentFolder } from "./routes/agentRoutes.ts";
import { Store } from "@myllama/store/db";

describe("agent mode", () => {
  it("accepts existing folders only, not / or the home folder itself", () => {
    const dir = mkdtempSync(join(tmpdir(), "myllama-agent-"));
    mkdirSync(join(dir, "proj"));
    writeFileSync(join(dir, "file.txt"), "x");
    expect(agentFolder(join(dir, "proj"))).toMatch(/proj$/);
    expect(() => agentFolder(join(dir, "nope"))).toThrow(/doesn't exist/);
    expect(() => agentFolder(join(dir, "file.txt"))).toThrow(/isn't a folder/);
    expect(() => agentFolder("/")).toThrow(/project folder/);
    expect(() => agentFolder(homedir())).toThrow(/project folder/);
    expect(() => agentFolder("~")).toThrow(/project folder/);
  });

  it("stores a chat's agent settings, keeps them on branches, and clears them", () => {
    const s = new Store(join(mkdtempSync(join(tmpdir(), "myllama-agentdb-")), "t.db"));
    const c = s.createConversation("x", { agent: { cwd: "/w", approvals: "edits" } });
    expect(s.getConversation(c.id)!.agent).toEqual({ cwd: "/w", approvals: "edits" });
    const n = s.insertNode({ conversationId: c.id, parentId: null, role: "user", content: [{ type: "text", text: "hi" }] });
    expect(s.branchConversation(n.id, "b", s.getConversation(c.id)).agent).toEqual({ cwd: "/w", approvals: "edits" });
    expect(s.updateConversation(c.id, { agent: null })!.agent).toBeNull();
  });

  it("knows when a Codex thread was continued by another answer", () => {
    const s = new Store(join(mkdtempSync(join(tmpdir(), "myllama-agentdb-")), "t.db"));
    const c = s.createConversation("x");
    const u = s.insertNode({ conversationId: c.id, parentId: null, role: "user", content: [{ type: "text", text: "hi" }] });
    const a = s.insertNode({ conversationId: c.id, parentId: u.id, role: "assistant", content: [] });
    s.finishNode(a.id, { content: [{ type: "text", text: "1" }], stopReason: "end", providerState: { threadId: "th", turns: 1 } });
    expect(s.threadAdvanced("th", 1)).toBe(false);
    const a2 = s.insertNode({ conversationId: c.id, parentId: u.id, role: "assistant", content: [] });
    s.finishNode(a2.id, { content: [{ type: "text", text: "2" }], stopReason: "end", providerState: { threadId: "th", turns: 2 } });
    expect(s.threadAdvanced("th", 1)).toBe(true);
    expect(s.threadAdvanced("other", 0)).toBe(false);
  });
});

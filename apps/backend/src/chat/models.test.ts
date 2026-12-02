import { describe, expect, it } from "vitest";
import { chatLibrary, workspaceFor } from "./models.ts";

function ctx(projectLibrary: boolean, indexed: number) {
  return {
    projects: { exists: (id: string) => id === "p", get: () => ({ library: projectLibrary }) },
    library: { status: () => ({ indexed }) },
  } as unknown as Parameters<typeof chatLibrary>[0];
}

describe("chatLibrary", () => {
  it("takes the chat's setting, else its project's, and never searches an empty library", () => {
    expect(chatLibrary(ctx(true, 5), { library: null, projectId: "p" })).toBe(true);
    expect(chatLibrary(ctx(true, 5), { library: false, projectId: "p" })).toBe(false);
    expect(chatLibrary(ctx(false, 5), { library: true, projectId: "p" })).toBe(true);
    expect(chatLibrary(ctx(true, 5), { library: null, projectId: null })).toBe(false);
    expect(chatLibrary(ctx(true, 0), { library: true, projectId: "p" })).toBe(false);
    // a request may still ask for it explicitly
    expect(chatLibrary(ctx(false, 5), { library: false, projectId: null }, true)).toBe(true);
  });
});

describe("workspaceFor (M22, M30)", () => {
  const agent = { cwd: "/w" };
  it("gives models that call tools the folder, and agents only when the chat masks and their own tools can be turned off", () => {
    expect(workspaceFor({ agent, providerType: "ollama", masking: false, callsTools: true })).toEqual(agent);
    expect(workspaceFor({ agent, providerType: "ollama", masking: false, callsTools: false })).toBeNull();
    expect(workspaceFor({ agent, providerType: "claude-code", masking: false, callsTools: true })).toBeNull();
    expect(workspaceFor({ agent, providerType: "claude-code", masking: true, callsTools: true })).toEqual(agent);
    expect(workspaceFor({ agent, providerType: "vibe", masking: true, callsTools: false })).toEqual(agent);
    expect(workspaceFor({ agent, providerType: "codex", masking: true, callsTools: true })).toBeNull();
    expect(workspaceFor({ agent: null, providerType: "ollama", masking: true, callsTools: true })).toBeNull();
  });
});

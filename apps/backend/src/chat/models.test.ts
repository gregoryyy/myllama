import { describe, expect, it } from "vitest";
import { chatLibrary } from "./models.ts";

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

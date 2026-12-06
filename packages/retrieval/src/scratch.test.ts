import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Store } from "@myllama/store/db";
import { docSource } from "@myllama/tools/retrieval";
import { pageExcerpt, Scratch, scratchTools } from "./scratch.ts";

describe("scratch store", () => {
  it("keeps pages and notes per chat, finds them by keyword and offers them as documents", async () => {
    const store = new Store(join(mkdtempSync(join(tmpdir(), "myllama-scratch-")), "t.db"));
    const a = store.createConversation("A");
    const b = store.createConversation("B");
    const s = new Scratch(store.db);
    const page = s.save(a.id, {
      kind: "page",
      title: "EU AI Act summary",
      text: "# AI Act\n## Risk classes\nHigh-risk systems need conformity assessment.",
      source: "https://example.org/ai-act",
    });
    s.save(b.id, { kind: "note", title: "other chat", text: "conformity assessment elsewhere" });
    expect(s.list(a.id).map((i) => i.title)).toEqual(["EU AI Act summary"]);
    expect(s.search(a.id, "conformity").map((h) => h.id)).toEqual([page.id]);
    expect(s.search(a.id, "conformity")[0]!.snippet).toContain("«conformity»");
    const [save, search] = scratchTools(s);
    const ctx = { conversationId: a.id, signal: AbortSignal.timeout(1000) } as never;
    expect((await save!.run({ title: "Findings", text: "Deadline: 2 August 2026" }, ctx)).content).toMatch(/^Saved as scratch:\d+/);
    expect((await search!.run({ query: "deadline" }, ctx)).content).toContain("Findings");
    const source = docSource({
      library: null,
      projectDocs: [],
      attachments: [],
      attachmentText: () => null,
      scratch: { docs: () => s.docs(a.id), text: (id) => s.text(a.id, id) },
    });
    expect(source.list().map((d) => d.id)).toEqual([`scratch:${page.id}`, `scratch:${page.id + 2}`]);
    expect(source.text(`scratch:${page.id}`)).toContain("Risk classes");
    expect(source.text(`scratch:${page.id + 1}`)).toBeNull(); // the other chat's
  });

  it("sends the start of a long page with a handle for the rest", () => {
    const text = "word ".repeat(2000);
    const out = pageExcerpt({ url: "https://x.org", title: "X", text }, 4, 2500, 100);
    expect(out.length).toBeLessThan(400);
    expect(out).toContain("saved as scratch:4");
    expect(pageExcerpt({ url: "u", title: "t", text: "short" }, 1, 2)).not.toContain("scratch:");
  });
});

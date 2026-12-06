import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Store } from "@myllama/store/db";
import { Annotations } from "./server/annotations.ts";
import { chatMarkdown, cleanTags, notesMarkdown } from "./server/notes.ts";

function chat() {
  const store = new Store(join(mkdtempSync(join(tmpdir(), "myllama-notes-")), "t.db"));
  const conv = store.createConversation("Lisbon trip");
  const u = store.insertNode({ conversationId: conv.id, parentId: null, role: "user", content: [{ type: "text", text: "Which museums on a rainy day?" }] });
  const a = store.insertNode({
    conversationId: conv.id,
    parentId: u.id,
    role: "assistant",
    modelRef: "ollama:x",
    content: [{ type: "text", text: "The Gulbenkian has a superb collection. The Tile Museum is in Xabregas." }],
  });
  store.updateConversation(conv.id, { activeLeafId: a.id, rootId: u.id });
  const notes = new Annotations(store.db);
  // chat search asks the notes extension for its hits, as the chat_search hook does
  const search = (q: string) => store.searchChats(q, 30, (m) => notes.searchHits(m));
  const tags = () => notes.tags(store.listConversations().map((c) => c.tags ?? []));
  return { store, notes, search, tags, conv: store.getConversation(conv.id)!, a };
}

describe("highlights and notes", () => {
  it("stores a highlight with a note and tags, finds it by search, lists it per tag", () => {
    const { store, notes, search, tags, conv, a } = chat();
    const h = notes.add({
      conversationId: conv.id,
      nodeId: a.id,
      quote: "The Tile Museum is in Xabregas",
      occurrence: 0,
      note: "Take the 759 bus from Rossio",
      color: "green",
      tags: cleanTags(["#Transport", "rainy day"]),
    });
    expect(h.tags).toEqual(["transport", "rainy-day"]);
    expect(h.chatTitle).toBe("Lisbon trip");
    // search finds the note, and the quote
    const byNote = search("759 bus");
    expect(byNote).toHaveLength(1);
    expect(byNote[0]!.hits[0]).toMatchObject({ role: "note", nodeId: a.id, annotationId: h.id });
    expect(byNote[0]!.hits[0]!.snippet).toContain("“The Tile Museum is in Xabregas”");
    expect(search("Xabregas")[0]!.hits.some((x) => x.role === "note")).toBe(true);
    // per tag
    expect(notes.list({ tag: "transport" }).map((x) => x.id)).toEqual([h.id]);
    expect(notes.list({ tag: "food" })).toEqual([]);
    expect(tags()).toEqual([
      { tag: "rainy-day", highlights: 1, chats: 0 },
      { tag: "transport", highlights: 1, chats: 0 },
    ]);
    // editing re-indexes; deleting removes it from search
    notes.update(h.id, { note: "Tram 28 doesn't go there" });
    expect(search("759")).toEqual([]);
    expect(search("tram")[0]!.hits[0]!.role).toBe("note");
    expect(notes.delete(h.id)).toBe(true);
    expect(search("tram")).toEqual([]);
  });

  it("tags and colours chats, and finds chats by tag", () => {
    const { store, search, tags, conv } = chat();
    store.updateConversation(conv.id, { tags: cleanTags(["Travel", "2027"]), color: "blue" });
    const c = store.getConversation(conv.id)!;
    expect([c.tags, c.color]).toEqual([["travel", "2027"], "blue"]);
    const r = search("travel");
    expect(r[0]!.tagMatch).toEqual(["travel"]);
    expect(tags().find((t) => t.tag === "travel")).toEqual({ tag: "travel", highlights: 0, chats: 1 });
  });

  it("exports a chat with its highlights, and notes by tag", () => {
    const { store, notes, search, tags, conv, a } = chat();
    store.updateConversation(conv.id, { tags: ["travel"] });
    notes.add({
      conversationId: conv.id,
      nodeId: a.id,
      quote: "superb collection",
      occurrence: 0,
      note: "Closed Tuesdays",
      color: "yellow",
      tags: ["museums"],
    });
    const md = chatMarkdown(store, store.getConversation(conv.id)!, notes.list({ conversationId: conv.id }));
    expect(md).toContain("# Lisbon trip\n\n#travel\n\n## You\n\nWhich museums on a rainy day?");
    expect(md).toContain("## Answer (ollama:x)");
    expect(md).toContain("**Highlights**\n\n> superb collection\n\nClosed Tuesdays\n\n#museums");
    const byTag = notesMarkdown(notes.list());
    expect(byTag).toContain("## #museums\n\n> superb collection");
    expect(byTag).toContain("— Lisbon trip, ");
  });
});

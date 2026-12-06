import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { marksIn } from "./server/context.ts";
import { addFacts } from "./server/feed.ts";
import { pendingUpdates } from "./server/job.ts";
import { Sources, sourceTitle, sourceUrl, setSources } from "./server/sources.ts";
import { GraphStore } from "./server/store.ts";

const fresh = () => {
  const db = new DatabaseSync(":memory:");
  return { db, store: new GraphStore(db), sources: new Sources(db) };
};

describe("sources besides library files (M43)", () => {
  it("get negative ids, keep their title and link current, and name places", () => {
    const { sources } = fresh();
    setSources(sources);
    const a = sources.get("chat:c1", "chat", "chat “Trip”", "/c/c1?node=n1");
    const b = sources.get("doc:d1", "document", "Plan", "/d/d1");
    expect([a.id, b.id]).toEqual([-1, -2]);
    expect(sources.get("chat:c1", "chat", "chat “Trip to Basel”", "/c/c1?node=n2").id).toBe(-1);
    expect([sourceTitle(-1), sourceUrl(-1), sourceUrl(-2), sourceTitle(4)]).toEqual(["chat “Trip to Basel”", "/c/c1?node=n2", "/d/d1", null]);
    expect(sourceUrl(4, 2, "a quote")).toMatch(/^\/library\/f\/4\?page=2/);
  });

  it("leave library updates alone", () => {
    const { store } = fresh();
    store.beginFile(-3, "x", 1);
    store.beginFile(5, "y", 1);
    const lib = { file: () => null, fileText: () => null, files: () => [] } as never;
    expect(pendingUpdates(store, lib).removed).toEqual([5]);
  });
});

describe("chat facts (M43)", () => {
  it("go in as things and relations cited to the chat, once per quote", () => {
    const { store, sources } = fresh();
    setSources(sources);
    const chat = sources.get("chat:c1", "chat", "chat “Moving”", "/c/c1");
    const f = {
      entities: [{ name: "the user" }, { name: "Zurich", type: "Place" }],
      relations: [{ src: "the user", rel: "lives in", dst: "Zurich" }],
      quote: "The user lives in Zurich.",
    };
    expect(addFacts(store, chat.id, f)).toEqual({ entities: 2, relations: 1 });
    expect(addFacts(store, chat.id, f)).toEqual({ entities: 0, relations: 0 });
    const zurich = store.findByName("zurich")!;
    expect(zurich.type).toBe("place");
    expect(store.mentionsOf(zurich.id).map((m) => [m.fileId, m.quote])).toEqual([[-1, "The user lives in Zurich."]]);
    expect(store.neighbors(zurich.id).map((r) => [r.predicate, r.direction, r.other.label])).toEqual([["lives_in", "in", "the user"]]);
  });

  it("are marked in answers with what the graph says and where it was found", () => {
    const { store, sources } = fresh();
    setSources(sources);
    const chat = sources.get("chat:c1", "chat", "chat “Moving”", "/c/c1?node=n1");
    addFacts(store, chat.id, {
      entities: [{ name: "Zurich" }],
      relations: [{ src: "Lena", rel: "visits", dst: "Zurich" }],
      quote: "Lena visits Zurich in May.",
    });
    const marks = marksIn(store, "Lena will like Zürich in spring. zurich is small.", (id) => sourceTitle(id) ?? `file ${id}`);
    expect(marks.map((m) => m.label).sort()).toEqual(["Lena", "Zurich"]);
    const z = marks.find((m) => m.label === "Zurich")!;
    expect(z.places).toEqual([{ title: "chat “Moving”", url: "/c/c1?node=n1", snippet: "Lena visits Zurich in May." }]);
    expect(z.related).toEqual([{ predicate: "visits", direction: "in", other: "Lena" }]);
    expect(z.names).toEqual(["Zürich", "zurich", "Zurich"].filter((n, i, a) => a.findIndex((x) => x.toLowerCase() === n.toLowerCase()) === i));
  });

  it("leave the graph with their chat (M41)", () => {
    const { store, sources } = fresh();
    const lib = 7;
    store.mention({ kind: "entity", targetId: store.resolve("Lisbon", {}).id, fileId: lib, start: 0, end: 6, page: null, quote: "Lisbon" });
    const chat = sources.get("chat:c9", "chat", "chat “Trip”", "/c/c9");
    addFacts(store, chat.id, {
      entities: [{ name: "Lisbon" }, { name: "Lisboa Plaza", type: "Hotel" }],
      relations: [{ src: "Lisboa Plaza", rel: "located in", dst: "Lisbon" }],
      quote: "The hotel is the Lisboa Plaza in Lisbon.",
    });
    expect(sources.idOf("chat:c9")).toBe(chat.id);
    store.forgetFile(chat.id);
    sources.remove(chat.id);
    expect(store.findByName("lisboa plaza")).toBeNull();
    expect(store.mentionsOf(store.findByName("lisbon")!.id).map((m) => m.fileId)).toEqual([lib]);
    expect(sources.idOf("chat:c9")).toBeNull();
    expect(sources.keys("chat")).toEqual([]);
  });
});

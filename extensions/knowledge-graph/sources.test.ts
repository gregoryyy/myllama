import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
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

import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { FLOOR, Forgetting, strength } from "./server/forgetting.ts";
import { Proposals, type Suggestion } from "./server/proposals.ts";
import { AgentMemory } from "./server/store.ts";

const DAY = 86_400_000;
const A = { projectId: "trip", conversationId: "A" };
const B = { projectId: "trip", conversationId: "B" };

function setup() {
  const db = new DatabaseSync(":memory:");
  const m = new AgentMemory(db);
  return { db, m, p: new Proposals(db, m), f: new Forgetting(db, m) };
}
const fact = (text: string): Suggestion => ({
  kind: "item",
  data: { text, kind: "fact", about: [], scope: "user", importance: 5 },
  source: "user_said",
  bearing: "new",
  against: null,
  quote: text,
  date: null,
});

describe("forgetting (M41)", () => {
  it("lets unused memories fade into the archive, slower with each use; profile and preferences stay", () => {
    const { m, f } = setup();
    const parked = m.memorize({ text: "The user parked on level 3.", about: ["car park"] }, A).item;
    const train = m.memorize({ text: "The user's train leaves at 9.", about: ["train"] }, A).item;
    const seat = m.memorize({ text: "The user likes window seats.", kind: "preference" }, A).item;
    m.used([train.id]);
    m.used([train.id]);
    const t = Date.now();
    expect(strength({ importance: 5, uses: 0, lastUse: new Date(t).toISOString() }, t + 75 * DAY)).toBeGreaterThan(FLOOR);
    expect(strength({ importance: 5, uses: 0, lastUse: new Date(t).toISOString() }, t + 80 * DAY)).toBeLessThan(FLOOR);

    expect(f.decay(t + 90 * DAY)).toEqual([parked.id]);
    expect(m.item(train.id)?.status).toBe("active");
    expect(m.item(seat.id)?.status).toBe("active");
    expect(f.archived().map((a) => [a.id, a.why])).toEqual([[parked.id, "faded"]]);
    expect(m.card("Where is the car park?", A)?.text ?? "").not.toContain("level 3");

    // restored, it is linked to what it is about again
    expect(m.restore(parked.id, A)).toBe(true);
    const park = m.find("car park", A)!;
    expect(m.itemsAbout(park.id, A).map((i) => i.id)).toEqual([parked.id]);
    expect(f.archived()).toEqual([]);
  });

  it("forgets what rests only on a forgotten memory, but fading takes nothing along", () => {
    const { m } = setup();
    const ep1 = m.memorize({ text: "Chat “Trip” (2026-11-01): the user booked the night train.", kind: "episode", scope: "project" }, A).item;
    const ep2 = m.memorize({ text: "Chat “Trip 2” (2026-11-08): the night train was late.", kind: "episode", scope: "project" }, B).item;
    const both = m.memorize({ text: "Night trains need a buffer day.", kind: "lesson", source: "reflection", scope: "project" }, A).item;
    const one = m.memorize({ text: "The user goes by night train.", kind: "decision", source: "reflection", scope: "project" }, A).item;
    for (const [src, dst] of [
      [both, ep1],
      [both, ep2],
      [one, ep1],
    ] as const)
      m.relate({ src: src.id, rel: "because", dst: dst.id }, A);

    m.forget(ep1.id, A);
    expect(m.item(one.id)?.status).toBe("archived");
    expect(m.item(both.id)?.status).toBe("active");
    m.forget(ep2.id, A, "faded", false);
    expect(m.item(both.id)?.status).toBe("active");
  });

  it("removes for good what only a deleted chat supported, and keeps what another chat also said", () => {
    const { db, m, p, f } = setup();
    const hotel = m.memorize({ text: "The user's hotel is the Lisboa Plaza.", about: ["Lisboa Plaza"] }, A).item;
    const flight = m.memorize({ text: "The user flies on 12 March.", about: ["Lisbon"] }, A).item;
    m.memorize({ text: "The user flies on 12 March.", about: ["Lisbon"] }, B);
    const three = m.memorize({ text: "The user stays three nights.", about: ["Lisbon"] }, B).item;
    const four = m.memorize({ text: "The user stays four nights.", about: ["Lisbon"], replaces: three.id }, A).item;
    const note = m.memorize({ text: "Ask about the late checkout.", scope: "chat" }, A).item;
    m.relate({ src: "the user", rel: "booked", dst: "Lisboa Plaza" }, A);
    m.setAttr({ entity: "Lisboa Plaza", key: "stars", value: "4", type: "number" }, A);
    p.add(fact("The user wants a quiet room."), { ...A, nodeId: "a1" }, false);
    p.add(fact("The user's flight is at 7."), { ...B, nodeId: "b1" }, false);
    expect(m.item(three.id)?.status).toBe("superseded");

    const r = f.forgetChat("A");
    expect(m.item(hotel.id)).toBeNull();
    expect(m.item(four.id)).toBeNull();
    expect(m.item(note.id)).toBeNull();
    expect(m.item(flight.id)?.status).toBe("active");
    expect(m.item(three.id)?.status).toBe("active");
    expect(m.find("Lisboa Plaza", B)).toBeNull();
    expect(m.find("Lisbon", B)).not.toBeNull();
    expect(m.recall("hotel Lisboa Plaza", B).items).toEqual([]);
    expect(p.list({ conversationId: "A" })).toEqual([]);
    expect(p.list({ conversationId: "B" })).toHaveLength(1);
    expect(db.prepare("SELECT count(*) AS n FROM amem_log WHERE conversation_id = 'A'").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT count(*) AS n FROM amem_attr").get()).toEqual({ n: 0 });
    // relations: "booked", and the about links of the hotel and four-nights facts
    expect(r).toMatchObject({ items: 3, relations: 3, restored: 1, suggestions: 1 });
    expect(r.entities).toBeGreaterThanOrEqual(1);
  });

  it("keeps the messages a branch still shows, and a reflection while an episode it cites is left", () => {
    const { m, f } = setup();
    const early = m.memorize({ text: "The user travels with a dog.", nodeId: "n1" }, A).item;
    const ep1 = m.memorize({ text: "Chat “Trip”: the user booked the night train.", kind: "episode", scope: "project" }, A).item;
    const ep2 = m.memorize({ text: "Chat “Trip 2”: the train was late.", kind: "episode", scope: "project" }, B).item;
    const lesson = m.memorize({ text: "Night trains need a buffer day.", kind: "lesson", source: "reflection", scope: "project" }, A).item;
    for (const ep of [ep1, ep2]) m.relate({ src: lesson.id, rel: "because", dst: ep.id }, A);

    f.forgetChat("A", new Map([["n1", "C"]]));
    expect(m.item(early.id)?.status).toBe("active");
    expect(m.item(ep1.id)).toBeNull();
    expect(m.item(lesson.id)?.status).toBe("active");
    f.forgetChat("B");
    expect(m.item(lesson.id)).toBeNull();
    f.forgetChat("C");
    expect(m.item(early.id)).toBeNull();
  });

  it("finds chats that were deleted while it was off", () => {
    const { m, f } = setup();
    m.memorize({ text: "The user flies on 12 March." }, A);
    m.memorize({ text: "The user stays three nights." }, B);
    expect(f.orphans((id) => id === "B")).toEqual(["A"]);
  });

  it("exports everything as JSON, and what is current as JSON-LD", () => {
    const { m, f } = setup();
    const hotel = m.memorize({ text: "The user's hotel is the Lisboa Plaza.", about: ["Lisboa Plaza"] }, A).item;
    const old = m.memorize({ text: "The user parked on level 3." }, A).item;
    m.forget(old.id, A);
    m.relate({ src: "the user", rel: "booked", dst: "Lisboa Plaza", dstType: "hotel" }, A);
    m.setAttr({ entity: "Lisboa Plaza", key: "stars", value: "4", type: "number" }, A);

    const all = f.toJson() as {
      format: string;
      items: Array<{ id: string; status: string }>;
      entities: Array<{ name: string; aliases: string[] }>;
      evidence: Array<{ recordId: string; conversationId: string }>;
    };
    expect(all.format).toBe("myllama-agent-memory");
    expect(all.items.map((i) => [i.id, i.status])).toEqual([
      [hotel.id, "active"],
      [old.id, "archived"],
    ]);
    expect(all.entities.find((e) => e.name === "Lisboa Plaza")?.aliases).toEqual(["lisboa plaza"]);
    expect(all.evidence.some((e) => e.recordId === hotel.id && e.conversationId === "A")).toBe(true);

    const ld = f.toJsonLd() as { "@context": Record<string, unknown>; "@graph": Array<Record<string, unknown>> };
    const plaza = m.find("Lisboa Plaza", A)!;
    const node = (id: string) => ld["@graph"].find((n) => n["@id"] === `mem:${id}`);
    expect(node(old.id)).toBeUndefined();
    expect(node(hotel.id)).toMatchObject({ "@type": "m:Fact", text: hotel.text, about: { "@id": `mem:${plaza.id}` }, wasDerivedFrom: ["chat:A"] });
    expect(node(plaza.id)).toMatchObject({ "@type": "m:Hotel", name: "Lisboa Plaza", "m:stars": 4 });
    expect(node(m.find("the user", A)!.id)).toMatchObject({ "m:booked": { "@id": `mem:${plaza.id}` } });
    expect(ld["@context"].prov).toBe("http://www.w3.org/ns/prov#");
  });
});

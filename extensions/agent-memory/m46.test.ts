import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { ApiProfile } from "@myllama/extension-api/server";
import { apiText, factsOf, Proposals, type Suggestion } from "./server/proposals.ts";
import { AgentMemory } from "./server/store.ts";

const PROFILE: ApiProfile = {
  name: "open-meteo",
  title: "Open-Meteo",
  summary: "weather forecasts by coordinates",
  baseUrl: "https://api.open-meteo.com",
  auth: "none",
  docs: ["https://open-meteo.com/en/docs"],
  operations: [{ id: "forecast", method: "GET", path: "/v1/forecast", summary: "Forecast" }],
  spec: "apis/open-meteo.yaml",
  version: 1,
  tested: "2026-12-03T09:00:00.000Z",
};

const suggestion = (p: ApiProfile, against: string | null): Suggestion => ({
  kind: "api",
  data: p,
  source: "model_inferred",
  bearing: against ? "updates" : "new",
  against,
  quote: null,
  date: null,
});

describe("learned APIs in memory (M46)", () => {
  it("keeps a profile as an api thing with its values and a procedure, and a new version replaces it", () => {
    const db = new DatabaseSync(":memory:");
    const m = new AgentMemory(db);
    const decided: string[] = [];
    const p = new Proposals(db, m, undefined, undefined, (x) => x.kind === "api" && decided.push(x.data.name));
    const w = { projectId: null, conversationId: "c1" };

    const first = p.add(suggestion(PROFILE, null), { ...w, nodeId: null }, false);
    expect(first).toMatchObject({ status: "pending", kind: "api", label: apiText(PROFILE) });
    expect(first.label).toContain(
      "API Open-Meteo: weather forecasts by coordinates. Base URL https://api.open-meteo.com, no key; operations forecast (GET /v1/forecast)",
    );
    const kept = p.accept(first.id);
    expect(decided).toEqual(["open-meteo"]);
    const item = m.item(kept.resultId!)!;
    expect(item).toMatchObject({ kind: "procedure", status: "active" });
    const e = m.find("open-meteo", w)!;
    expect(e).toMatchObject({ name: "Open-Meteo", type: "api", summary: "weather forecasts by coordinates" });
    expect(p.lastApiItem("open-meteo")).toBe(kept.resultId);

    // learned again: the next version updates the first
    const v2 = { ...PROFILE, version: 2, operations: [...PROFILE.operations, { id: "archive", method: "GET", path: "/v1/archive", summary: "Past weather" }] };
    const second = p.add(suggestion(v2, p.lastApiItem("open-meteo")), { ...w, conversationId: "c2", nodeId: null }, false);
    expect(second.againstLabel).toContain("forecast (GET /v1/forecast)");
    const kept2 = p.accept(second.id);
    expect(m.item(kept.resultId!)!.status).toBe("superseded");
    expect(m.item(kept2.resultId!)!.text).toContain("archive (GET /v1/archive)");
    expect(p.lastApiItem("open-meteo")).toBe(kept2.resultId);
    expect(m.recall("open-meteo", w).items.map((i) => i.id)).toContain(kept2.resultId);
  });

  it("gives the knowledge graph the service as a thing", () => {
    const db = new DatabaseSync(":memory:");
    const p = new Proposals(db, new AgentMemory(db));
    const x = p.add(suggestion(PROFILE, null), { projectId: null, conversationId: "c1", nodeId: null }, false);
    expect(factsOf(x)).toEqual({ entities: [{ name: "Open-Meteo", type: "api" }], relations: [], quote: x.label });
  });
});

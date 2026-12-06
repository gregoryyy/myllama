import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { fixable, itemPrompt, judge, nextLevel, parseVerdict, settle, type Attempt, type NumberedSource } from "./server/checklist.ts";
import { classifyPrompt, parseClass } from "./server/pipeline.ts";
import { reportBody, SourceList } from "./server/report.ts";
import { TemplateStore } from "./server/store.ts";
import { copyToProject, listTemplates, projectTemplate, type ChecklistItem } from "./server/template.ts";

const criteria = { minSources: 1, quotes: true, minConfidence: "medium" as const };
const sources: NumberedSource[] = [
  {
    n: 1,
    title: "supply-agreement.md",
    url: "/library/f/2",
    text: "A change of control at Acme Corp lets Northwind Logistics end the Supply Agreement within 90 days.",
  },
  { n: 2, title: "overview.md", url: "/library/f/1", text: "Acme Corp is selling 60% of its shares to Beta Holding." },
];
const item: ChecklistItem = {
  id: "change-of-control",
  question: "Can a counterparty end an agreement on a change of control?",
  escalate: ["library", "web", "research"],
};

describe("the due-diligence template (M27)", () => {
  it("ships a valid template and copies it into a project", () => {
    const home = mkdtempSync(join(tmpdir(), "tmpl-"));
    const t = listTemplates(home).find((x) => x.id === "due-diligence")!;
    expect(t).toMatchObject({ source: "built-in", name: "Due diligence on a deal room" });
    expect(t.error).toBeUndefined();
    copyToProject(t, home, "deal");
    expect(existsSync(join(home, "projects/deal/ontology.csv"))).toBe(true);
    const { template } = projectTemplate(home, "deal");
    expect(template.checklist.items.find((i) => i.id === "litigation")!.escalate).toEqual(["library", "web", "research"]);
    expect(template.checklist.items.find((i) => i.id === "change-of-control")!.escalate).toEqual(["library"]);
    expect(readFileSync(join(home, "projects/deal/ontology.csv"), "utf8")).toContain("company,class,,a company or other organization,,party");
  });

  it("judges an answer: decisive, cited, quotes in the source, confident enough", () => {
    const good = parseVerdict(
      '```json\n{"status":"risk","finding":"Northwind can end it within 90 days [1].","confidence":"high","citations":[{"n":1,"quote":"lets Northwind Logistics end the Supply Agreement"}]}\n```',
    );
    expect(judge(good, sources, criteria)).toEqual({ good: true, why: [] });
    const invented = parseVerdict(
      '{"status":"risk","finding":"x","confidence":"medium","citations":[{"n":1,"quote":"more than 50% of the shares"},{"n":7,"quote":"y"}]}',
    );
    expect(judge(invented, sources, criteria).why).toEqual(["cites sources it wasn't given", "1 quote isn't in the cited source"]);
    const unsure = parseVerdict('{"status":"Not found","finding":"","confidence":"low","citations":[]}');
    expect(judge(unsure, sources, criteria).why).toEqual(["the sources don't cover it", "cites 0 sources, 1 needed", "confidence low, medium needed"]);
    expect(judge(null, sources, criteria)).toEqual({ good: false, why: ["no readable answer"] });
    // a wrong quote or an unreadable reply is asked for again; missing information escalates
    expect(fixable(["1 quote isn't in the cited source"])).toBe(true);
    expect(fixable(["no readable answer"])).toBe(true);
    expect(fixable(["cites sources it wasn't given", "1 quote isn't in the cited source"])).toBe(true);
    expect(fixable(["the sources don't cover it", "cites 0 sources, 1 needed"])).toBe(false);
    expect(fixable([])).toBe(false);
    expect(itemPrompt(item, { target: "Acme", level: "library", sources, feedback: ["1 quote isn't in the cited source"] })).toContain(
      "Your last answer to this had these problems: 1 quote isn't in the cited source.",
    );
    expect(parseVerdict("no json")).toBeNull();
  });

  it("escalates until an answer is good, and keeps the best one when none is", () => {
    const a = (level: Attempt["level"], status: "fine" | "risk" | "unclear" | "not_found" | null, good = false): Attempt => ({
      level,
      verdict: status ? { status, finding: status, confidence: "medium", citations: [] } : null,
      good,
      why: [],
      sources: [],
      at: "",
    });
    expect(nextLevel(item, [])).toBe("library");
    expect(nextLevel(item, [a("library", "unclear")])).toBe("web");
    expect(nextLevel(item, [a("library", "unclear"), a("web", "fine", true)])).toBeNull();
    expect(nextLevel({ ...item, escalate: ["library"] }, [a("library", "not_found")])).toBeNull();
    expect(settle([a("library", "not_found"), a("web", "risk"), a("research", "unclear")])!.level).toBe("web");
    expect(settle([a("library", "risk", true), a("web", "fine", true)])!.level).toBe("library");
    expect(settle([])).toBeNull();
    const p = itemPrompt(item, { target: "Acme Corp", level: "web", sources, background: "- **Acme Corp** (company)" });
    expect(p).toContain("due diligence on Acme Corp");
    expect(p).toContain("[2] overview.md\nAcme Corp is selling");
    expect(p).toContain("background, not a source to cite");
  });

  it("sorts documents into the template's types", () => {
    const home = mkdtempSync(join(tmpdir(), "tmpl-"));
    copyToProject(listTemplates(home).find((x) => x.id === "due-diligence")!, home, "deal");
    const { template } = projectTemplate(home, "deal");
    expect(classifyPrompt(template, "supply.md", "text")).toContain("- contract: Contract (an agreement between parties");
    expect(parseClass('{"type":"Contract","summary":"A supply agreement."}', template)).toEqual({ type: "contract", summary: "A supply agreement." });
    expect(parseClass('{"type":"poem"}', template)).toEqual({ type: "other", summary: null });
  });

  it("builds the report's sections with one numbered source list", () => {
    const home = mkdtempSync(join(tmpdir(), "tmpl-"));
    copyToProject(listTemplates(home).find((x) => x.id === "due-diligence")!, home, "deal");
    const { template } = projectTemplate(home, "deal");
    const store = new TemplateStore(new DatabaseSync(":memory:"));
    const attempt: Attempt = {
      level: "library",
      verdict: {
        status: "risk",
        finding: "Northwind can end it [2]; the sale is a change of control [1][2].",
        confidence: "high",
        citations: [{ n: 2, quote: "q" }],
      },
      good: true,
      why: [],
      sources: [
        { n: 1, title: "overview.md", url: "/library/f/1" },
        { n: 2, title: "supply-agreement.md", url: "/library/f/2" },
      ],
      at: "",
    };
    store.setItem("deal", "change-of-control", [attempt], attempt);
    // a finding without [n] in its text gets its citations' sources
    const bare: Attempt = { ...attempt, verdict: { ...attempt.verdict!, status: "fine", finding: "Liability is capped.", citations: [{ n: 1, quote: "q" }] } };
    store.setItem("deal", "liability", [bare], bare);
    const list = new SourceList();
    const r = reportBody(
      {
        template,
        setup: { target: "Acme Corp", folder: "~/deals/acme", templateId: "due-diligence" },
        documents: [{ fileId: 2, rel: "supply-agreement.md", type: "contract", summary: "Supply agreement, 2025." }],
        entities: {
          party: [{ label: "Acme Corp", type: "company", description: "a supplier", places: [{ title: "supply-agreement.md", url: "/library/f/2" }] }],
        },
        checklist: store.checklist("deal"),
        open: [],
      },
      list,
    );
    expect(r.checklist).toContain(
      "- **Risk: Does any agreement let a counterparty end or change it if the target changes owner (change of control)?** Northwind can end it [1]; the sale is a change of control [2][1]. *(from the deal room)*",
    );
    expect(r.checklist).toContain("**Which agreements can a counterparty end early, with what notice, and on what grounds?** — not checked yet.");
    expect(r.sections).toContain("### Contract (1)\n\n- **supply-agreement.md**: Supply agreement, 2025.");
    expect(r.checklist).toContain("Liability is capped. [2] *(from the deal room)*");
    expect(r.sections).toContain("## Parties\n\n- **Acme Corp** (company): a supplier [1]");
    expect(list.list.map((x) => x.title)).toEqual(["supply-agreement.md", "overview.md"]);
  });
});

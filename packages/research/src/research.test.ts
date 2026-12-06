import { describe, expect, it } from "vitest";
import type { ChatEvent, ChatMessage, WebSource } from "@myllama/core";
import { checkUrl, htmlToText, isPrivateAddress, fetchPageText } from "./pages.ts";
import {
  answersNote,
  DEFAULT_BUDGET,
  graphLinesFor,
  parseClarify,
  parsePlan,
  renumber,
  researchBudgetFrom,
  runResearch,
  type ResearchDeps,
  type ResearchOut,
} from "./research.ts";

async function* reply(text: string, extra: ChatEvent[] = []): AsyncGenerator<ChatEvent> {
  for (const e of extra) yield e;
  yield { type: "text_delta", text };
  yield { type: "usage", usage: { inputTokens: 10, outputTokens: 5 } };
  yield { type: "done", stopReason: "end" };
}

const isPlan = (m: ChatMessage[]) => m.at(-1)!.content.includes("Reply with JSON only");
const isReport = (m: ChatMessage[]) => m.at(-1)!.content.includes("Research notes:");

async function run(deps: ResearchDeps, mode: "native" | "myllama" = "myllama", signal = new AbortController().signal) {
  const outs: ResearchOut[] = [];
  for await (const o of runResearch({ question: "What changed in X?", context: [], system: null, mode, budget: DEFAULT_BUDGET }, deps, signal)) outs.push(o);
  return outs;
}

describe("parsePlan", () => {
  it("reads JSON in fences or prose, caps the count, and falls back to the question", () => {
    expect(parsePlan('Sure!\n```json\n{"subquestions":[{"question":"A?","query":"a"},{"question":"B?"}]}\n```', "Q", 5)).toEqual([
      { question: "A?", query: "a" },
      { question: "B?", query: "B?" },
    ]);
    expect(parsePlan('["one","two","three"]', "Q", 2)).toEqual([
      { question: "one", query: "one" },
      { question: "two", query: "two" },
    ]);
    expect(parsePlan("no json here", "What is Q?", 5)).toEqual([{ question: "What is Q?", query: "What is Q?" }]);
  });
});

describe("clarifying questions (M14)", () => {
  it("reads the questions in fences or prose, caps them at four, and reads 'specific' as none", () => {
    const five = Array.from({ length: 5 }, (_, i) => ({ question: `Q${i}?`, suggestion: `s${i}` }));
    expect(parseClarify(`\`\`\`json\n${JSON.stringify({ specific: false, questions: five })}\n\`\`\``)).toHaveLength(4);
    expect(parseClarify('{"specific": true, "questions": [{"question": "x?"}]}')).toEqual([]);
    expect(parseClarify("no JSON here")).toEqual([]);
    expect(parseClarify('{"specific":false,"questions":[{"question":"  Who for? ","suggestion":" a report for my team "},{"suggestion":"x"}]}')).toEqual([
      { question: "Who for?", suggestion: "a report for my team" },
    ]);
  });

  it("lists only the questions that got an answer", () => {
    expect(
      answersNote([
        { question: "Region?", answer: "Portugal" },
        { question: "Depth?", answer: "  " },
      ]),
    ).toBe("Before the research, the user clarified:\n- Region? Portugal\n\n");
    expect(answersNote([])).toBe("");
    expect(answersNote(undefined)).toBe("");
  });
});

describe("renumber", () => {
  it("maps a step's local [k] markers to global numbers", () => {
    const local: WebSource[] = [
      { title: "a", url: "https://a", snippet: "" },
      { title: "b", url: "https://b", snippet: "" },
    ];
    const global = ["https://b", "https://a"];
    expect(renumber("x [1] y [2] z", local, (u) => global.indexOf(u) + 1)).toBe("x [2] y [1] z");
    expect(renumber("r [1–2] l [1, 2] d [2-1]", local, (u) => global.indexOf(u) + 1)).toBe("r [2][1] l [2][1] d [2-1]");
  });
  it("drops numbers with no local source instead of letting them point at another global source", () => {
    const local: WebSource[] = [{ title: "a", url: "https://a", snippet: "" }];
    const idx = () => 7;
    expect(renumber("fact [1][4]. other [5]. both [1, 6].", local, idx)).toBe("fact [7]. other. both [7].");
    // code and links are left alone
    expect(renumber("`a[1]` and [x](http://y)", local, idx)).toBe("`a[1]` and [x](http://y)");
  });
});

describe("researchBudgetFrom", () => {
  it("reads and clamps config values", () => {
    expect(researchBudgetFrom({ research: { concurrency: 4, maxSubquestions: 99, budget: { maxMinutes: 20, maxSources: 2 } } })).toMatchObject({
      concurrency: 4,
      maxSubquestions: 8,
      maxMinutes: 20,
      maxSources: 5,
    });
    expect(researchBudgetFrom({})).toEqual(DEFAULT_BUDGET);
  });
});

describe("runResearch (myllama mode)", () => {
  it("plans, searches, reads pages, writes notes and streams a report with global citations", async () => {
    const calls: ChatMessage[][] = [];
    const fetched: string[] = [];
    const deps: ResearchDeps = {
      llm: (req) => {
        calls.push(req.messages);
        if (isPlan(req.messages)) return reply('{"subquestions":[{"question":"Q1","query":"q1"},{"question":"Q2","query":"q2"}]}');
        if (isReport(req.messages)) return reply("Answer [1][3].");
        return reply("- fact [1]\n- other [2]");
      },
      search: async (q) => ({
        provider: "searxng",
        results: [
          { title: `${q}-a`, url: `https://${q}.test/a`, snippet: "s" },
          { title: "shared", url: "https://shared.test", snippet: "s" },
        ],
      }),
      fetchPage: async (url) => {
        fetched.push(url);
        return { url, title: "t", text: `body of ${url}` };
      },
    };
    const outs = await run(deps);

    const states = outs.filter((o) => o.type === "state").map((o) => (o as Extract<ResearchOut, { type: "state" }>).state);
    expect(states[0]!.status).toBe("planning");
    expect(states.at(-1)).toMatchObject({ status: "done", mode: "myllama", sources: 3 });
    expect(states.at(-1)!.steps.map((s) => [s.question, s.status])).toEqual([
      ["Q1", "done"],
      ["Q2", "done"],
    ]);
    expect(fetched.sort()).toEqual(["https://q1.test/a", "https://q2.test/a", "https://shared.test", "https://shared.test"].sort());

    // notes from each step were renumbered into the global list before the report
    const report = calls.find(isReport)!.at(-1)!.content;
    expect(report).toContain("## Q1\n- fact [1]\n- other [2]");
    expect(report).toContain("## Q2\n- fact [3]\n- other [2]");
    expect(report).toContain("[2] shared — https://shared.test");
    // page text reached the note writer
    expect(calls.some((m) => m[0]!.content.includes("body of https://q1.test/a"))).toBe(true);

    expect(
      outs
        .filter((o) => o.type === "text")
        .map((o) => (o as { text: string }).text)
        .join(""),
    ).toBe("Answer [1][3].");
    expect(outs.filter((o) => o.type === "usage")).toHaveLength(4); // plan + 2 steps + report
    expect(outs.at(-1)).toMatchObject({ type: "done", ok: true });
  });

  it("searches the user's library with each sub-question, first among the sources, and without the web when there is none", async () => {
    const calls: ChatMessage[][] = [];
    const searched: string[] = [];
    const lib = async (q: string) => [{ source: { title: "notes.md", url: `/library/f/1?q=${q}`, snippet: "" }, text: `our notes on ${q}` }];
    const deps: ResearchDeps = {
      llm: (req) => {
        calls.push(req.messages);
        if (isPlan(req.messages)) return reply('{"subquestions":[{"question":"Q1","query":"q1"}]}');
        if (isReport(req.messages)) return reply("Answer [1][2].");
        return reply("- from the library [1]\n- from the web [2]");
      },
      search: async (q) => {
        searched.push(q);
        return { provider: "searxng", results: [{ title: "web", url: "https://web.test", snippet: "s" }] };
      },
      library: lib,
      fetchPage: async (url) => ({ url, title: "t", text: `body of ${url}` }),
    };
    await run(deps);
    expect(calls.find(isPlan)!.at(-1)!.content).toContain("in the user's own document library and the web");
    const notes = calls.find((m) => m[0]!.content.includes("our notes on q1"))!;
    expect(notes[0]!.content).toMatch(/\[1\] notes\.md \(the user's library\)[\s\S]*\[2\] web/);
    expect(calls.find(isReport)!.at(-1)!.content).toContain("[1] notes.md — /library/f/1?q=q1");

    // only the library: no web search at all
    searched.length = 0;
    calls.length = 0;
    const outs: ResearchOut[] = [];
    for await (const o of runResearch(
      { question: "Q?", context: [], system: null, mode: "myllama", web: false, budget: DEFAULT_BUDGET },
      deps,
      new AbortController().signal,
    ))
      outs.push(o);
    expect(searched).toEqual([]);
    expect(calls.find(isPlan)!.at(-1)!.content).toContain("in the user's own document library.");
    expect(outs.at(-1)).toMatchObject({ type: "done", ok: true });
  });

  it("falls back to one sub-question when the plan isn't JSON, and survives a failing step", async () => {
    let n = 0;
    const deps: ResearchDeps = {
      llm: (req) => (isPlan(req.messages) ? reply("I would research these things…") : isReport(req.messages) ? reply("ok") : reply("- n [1]")),
      search: async () => {
        if (n++ === 0) return { provider: "x", results: [{ title: "a", url: "https://a.test", snippet: "" }] };
        throw new Error("down");
      },
      fetchPage: async () => {
        throw new Error("blocked");
      },
    };
    const outs = await run(deps);
    const last = outs.filter((o) => o.type === "state").at(-1) as Extract<ResearchOut, { type: "state" }>;
    expect(last.state.steps).toHaveLength(1);
    expect(last.state.status).toBe("done");
  });
});

describe("runResearch (native mode)", () => {
  it("lets the model search per step and collects its sources", async () => {
    const native: boolean[] = [];
    const deps: ResearchDeps = {
      llm: (req) => {
        native.push(!!req.nativeWebSearch);
        if (isPlan(req.messages)) return reply('{"subquestions":[{"question":"Q1","query":"q1"}]}');
        if (isReport(req.messages)) return reply("Report [1].");
        return reply("- fact (https://n.test)", [{ type: "search", status: "done", results: [{ title: "N", url: "https://n.test", snippet: "" }] }]);
      },
      search: async () => {
        throw new Error("myllama search must not be used in native mode");
      },
      fetchPage: async () => {
        throw new Error("no page fetching in native mode");
      },
    };
    const outs = await run(deps, "native");
    expect(native).toEqual([false, true, false]);
    expect(outs.find((o) => o.type === "sources")).toMatchObject({ sources: [{ url: "https://n.test" }] });
    expect(outs.at(-1)).toMatchObject({ type: "done", ok: true });
  });

  it("lists every source the notes cite, even past the source cap", async () => {
    const many = Array.from({ length: 50 }, (_, k) => ({ title: `T${k}`, url: `https://s${k}.test`, snippet: "" }));
    let report = "";
    const deps: ResearchDeps = {
      llm: (req) => {
        if (isPlan(req.messages)) return reply('{"subquestions":[{"question":"Q1","query":"q1"}]}');
        if (isReport(req.messages)) {
          report = req.messages.at(-1)!.content;
          return reply("ok");
        }
        return reply("- fact (https://s45.test)", [{ type: "search", status: "done", results: many }]);
      },
      search: async () => ({ provider: "x", results: [] }),
      fetchPage: async () => ({ url: "", title: "", text: "" }),
    };
    const outs = await run(deps, "native");
    expect(report).toContain("[41] T45 — https://s45.test");
    const last = outs.filter((o) => o.type === "state").at(-1) as Extract<ResearchOut, { type: "state" }>;
    expect(last.state.limited).toBeUndefined();
  });

  it("stops cleanly when aborted", async () => {
    const ac = new AbortController();
    const deps: ResearchDeps = {
      llm: (req) => {
        if (isPlan(req.messages)) return reply('{"subquestions":[{"question":"Q1","query":"q1"}]}');
        ac.abort();
        return reply("");
      },
      search: async () => ({ provider: "x", results: [] }),
      fetchPage: async () => ({ url: "", title: "", text: "" }),
    };
    const outs = await run(deps, "native", ac.signal);
    expect(outs.at(-1)).toMatchObject({ type: "done", ok: false, error: "stopped" });
  });
});

describe("page fetching safety", () => {
  it("knows private addresses", () => {
    for (const ip of [
      "127.0.0.1",
      "10.1.2.3",
      "192.168.1.5",
      "172.20.0.1",
      "169.254.169.254",
      "100.64.0.1",
      "::1",
      "fd00::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "0.0.0.0",
    ])
      expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ["93.184.216.34", "1.1.1.1", "2606:4700::1111"]) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it("rejects unsafe URLs before fetching", async () => {
    const pub = async () => ["93.184.216.34"];
    await expect(checkUrl("file:///etc/passwd", pub)).rejects.toThrow(/http/);
    await expect(checkUrl("http://localhost/x", pub)).rejects.toThrow(/local/);
    await expect(checkUrl("http://user:pw@example.com/", pub)).rejects.toThrow(/credentials/);
    await expect(checkUrl("http://example.com:8080/", pub)).rejects.toThrow(/port/);
    await expect(checkUrl("http://192.168.1.1/", pub)).rejects.toThrow(/private/);
    await expect(checkUrl("http://evil.test/", async () => ["127.0.0.1"])).rejects.toThrow(/private/); // DNS rebinding to loopback
    await expect(checkUrl("https://example.com/a", pub)).resolves.toBeInstanceOf(URL);
  });

  it("re-checks redirects and reduces HTML to text", async () => {
    const resolve = async (h: string) => (h === "inside.test" ? ["10.0.0.1"] : ["93.184.216.34"]);
    const redirecting = (async () => new Response(null, { status: 302, headers: { location: "http://inside.test/admin" } })) as unknown as typeof fetch;
    await expect(fetchPageText("https://ok.test/", { fetch: redirecting, resolve })).rejects.toThrow(/private/);

    const page = (async () =>
      new Response("<html><head><title>T &amp; U</title><script>evil()</script></head><body><nav>menu</nav><h1>Hello</h1><p>World &lt;3</p></body></html>", {
        headers: { "content-type": "text/html; charset=utf-8" },
      })) as unknown as typeof fetch;
    const r = await fetchPageText("https://ok.test/", { fetch: page, resolve });
    expect(r).toMatchObject({ title: "T & U", text: "Hello\nWorld <3" });
    expect(htmlToText("<p>a</p><style>x{}</style><p>b</p>").text).toBe("a\nb");
  });
});

describe("runResearch jobs: checkpoints, resume, budgets", () => {
  const planOf = (n: number) => JSON.stringify({ subquestions: Array.from({ length: n }, (_, i) => ({ question: `Q${i + 1}`, query: `q${i + 1}` })) });
  const searchFake: ResearchDeps["search"] = async (q) => ({ provider: "x", results: [{ title: q, url: `https://${q}.test`, snippet: "s" }] });
  const fetchFake: ResearchDeps["fetchPage"] = async (url) => ({ url, title: "t", text: "body" });
  async function go(deps: ResearchDeps, extra: Partial<Parameters<typeof runResearch>[0]> = {}, budget = DEFAULT_BUDGET) {
    const outs: ResearchOut[] = [];
    for await (const o of runResearch(
      { question: "Q?", context: [], system: null, mode: "myllama", budget: { ...budget, concurrency: 1 }, ...extra },
      deps,
      new AbortController().signal,
    ))
      outs.push(o);
    return outs;
  }
  const lastState = (outs: ResearchOut[]) => (outs.filter((o) => o.type === "state").at(-1) as Extract<ResearchOut, { type: "state" }>).state;
  const lastCheckpoint = (outs: ResearchOut[]) =>
    (outs.filter((o) => o.type === "checkpoint").at(-1) as Extract<ResearchOut, { type: "checkpoint" }>).checkpoint;

  it("asks clarifying questions about a vague question and pauses; the answers shape the plan and the report (M14)", async () => {
    const isClarify = (m: ChatMessage[]) => m.at(-1)!.content.includes("decide whether it needs clarifying");
    const prompts = { clarify: [] as string[], plan: [] as string[], report: [] as string[] };
    const deps: ResearchDeps = {
      llm: (req) => {
        const last = req.messages.at(-1)!.content;
        if (isClarify(req.messages)) {
          prompts.clarify.push(last);
          return reply(
            'Sure: {"specific":false,"questions":[{"question":"Which region?","suggestion":"Europe"},{"question":"Since when?","suggestion":"the last five years"}]}',
          );
        }
        if (isPlan(req.messages)) prompts.plan.push(last);
        if (isReport(req.messages)) prompts.report.push(last);
        return isPlan(req.messages) ? reply(planOf(1)) : isReport(req.messages) ? reply("Done [1].") : reply("- n [1]");
      },
      search: searchFake,
      fetchPage: fetchFake,
    };
    const first = await go(deps, { clarify: true });
    expect(first.at(-1)).toMatchObject({ type: "done", ok: false, paused: true });
    const asked = lastState(first);
    expect(asked.status).toBe("awaiting_answers");
    expect(asked.clarify?.questions).toEqual([
      { question: "Which region?", suggestion: "Europe" },
      { question: "Since when?", suggestion: "the last five years" },
    ]);
    expect(prompts.plan).toEqual([]);
    // answered: it plans and reports with the answers, and doesn't ask again
    const answers = [
      { question: "Which region?", answer: "Portugal" },
      { question: "Since when?", answer: "" },
    ];
    const second = await go(deps, { clarify: true, questions: asked.clarify!.questions, answers });
    expect(prompts.clarify).toHaveLength(1);
    expect(prompts.plan[0]).toContain("the user clarified:\n- Which region? Portugal\n");
    expect(prompts.plan[0]).not.toContain("Since when?");
    expect(prompts.report[0]).toContain("- Which region? Portugal");
    expect(lastState(second)).toMatchObject({ status: "done", clarify: { answers } });
  });

  it("goes straight to planning when the model finds the question specific, or its reply can't be read", async () => {
    for (const answer of ['{"specific":true}', "I can't tell.", '{"specific":false,"questions":[]}']) {
      const calls: string[] = [];
      const deps: ResearchDeps = {
        llm: (req) => {
          const last = req.messages.at(-1)!.content;
          if (last.includes("decide whether it needs clarifying")) return (calls.push("clarify"), reply(answer));
          calls.push(isPlan(req.messages) ? "plan" : isReport(req.messages) ? "report" : "step");
          return isPlan(req.messages) ? reply(planOf(1)) : isReport(req.messages) ? reply("Done [1].") : reply("- n [1]");
        },
        search: searchFake,
        fetchPage: fetchFake,
      };
      const outs = await go(deps, { clarify: true });
      expect(calls).toEqual(["clarify", "plan", "step", "report"]);
      expect(lastState(outs).status).toBe("done");
    }
  });

  it("pauses after the plan for review, then resumes from the (edited) plan without planning again", async () => {
    const asked: string[] = [];
    const deps: ResearchDeps = {
      llm: (req) => {
        const last = req.messages.at(-1)!.content;
        asked.push(isPlan(req.messages) ? "plan" : isReport(req.messages) ? "report" : (/Your part: (.*)/.exec(last)?.[1] ?? "?"));
        return isPlan(req.messages) ? reply(planOf(2)) : isReport(req.messages) ? reply("Done [1].") : reply("- n [1]");
      },
      search: searchFake,
      fetchPage: fetchFake,
    };
    const first = await go(deps, { reviewPlan: true });
    expect(first.at(-1)).toMatchObject({ type: "done", ok: false, paused: true });
    expect(lastState(first).status).toBe("awaiting_plan");
    const cp = lastCheckpoint(first);
    expect(cp.steps.map((s) => s.question)).toEqual(["Q1", "Q2"]);
    // the user edits the plan: one question changed, one added
    cp.steps = [
      { question: "Q1 edited", query: "q1e", status: "pending", sources: 0 },
      ...cp.steps.slice(1),
      { question: "Q3", query: "q3", status: "pending", sources: 0 },
    ];
    cp.results = [null, null, null];
    asked.length = 0;
    const second = await go(deps, { checkpoint: cp });
    expect(asked).toEqual(["Q1 edited", "Q2", "Q3", "report"]);
    expect(lastState(second).status).toBe("done");
  });

  it("resumes a stopped run without redoing finished sub-questions", async () => {
    const asked: string[] = [];
    const deps: ResearchDeps = {
      llm: (req) => {
        asked.push(isPlan(req.messages) ? "plan" : isReport(req.messages) ? "report" : "step");
        return isPlan(req.messages) ? reply(planOf(3)) : isReport(req.messages) ? reply("R [1][2][3]") : reply("- n [1]");
      },
      search: searchFake,
      fetchPage: fetchFake,
    };
    const cp = {
      steps: [
        { question: "Q1", query: "q1", status: "done" as const, sources: 1 },
        { question: "Q2", query: "q2", status: "error" as const, sources: 0, error: "stopped" },
        { question: "Q3", query: "q3", status: "pending" as const, sources: 0 },
      ],
      results: [{ notes: "- old [1]", sources: [{ title: "q1", url: "https://q1.test", snippet: "" }] }, null, null],
      elapsedMs: 120_000,
      spentUsd: 0.5,
      tokens: { input: 100, output: 50 },
    };
    const outs = await go(deps, { checkpoint: cp });
    expect(asked).toEqual(["step", "step", "report"]);
    const st = lastState(outs);
    expect(st.status).toBe("done");
    expect(st.sources).toBe(3);
    expect(st.tokens).toEqual({ input: 130, output: 65 });
    expect(st.spentUsd).toBe(0.5);
    // earlier time counts toward elapsed
    expect(Date.now() - Date.parse(st.startedAt)).toBeGreaterThanOrEqual(120_000);
  });

  it("stops gathering at the cost limit, skips the rest, and still writes the report", async () => {
    const deps: ResearchDeps = {
      llm: (req) => (isPlan(req.messages) ? reply(planOf(4)) : isReport(req.messages) ? reply("Partial [1].") : reply("- n [1]")),
      search: searchFake,
      fetchPage: fetchFake,
      cost: () => 0.3,
    };
    const outs = await go(deps, {}, { ...DEFAULT_BUDGET, maxCostUsd: 0.5 });
    const st = lastState(outs);
    // plan 0.30, Q1 0.60 → limit; Q2–Q4 skipped; report written
    expect(st.steps.map((s) => s.status)).toEqual(["done", "skipped", "skipped", "skipped"]);
    expect(st.limited).toBe("cost limit ($0.50)");
    expect(st.status).toBe("done");
    expect(st.spentUsd).toBeCloseTo(0.9, 6);
    expect(outs.filter((o) => o.type === "text").length).toBeGreaterThan(0);
  });

  it("doesn't start, or doesn't write the report, while a Stats budget is used up", async () => {
    let over: string | null = "monthly budget reached";
    const deps: ResearchDeps = {
      llm: (req) => (isPlan(req.messages) ? reply(planOf(1)) : isReport(req.messages) ? reply("R") : reply("- n [1]")),
      search: searchFake,
      fetchPage: fetchFake,
      blocked: () => over,
    };
    const a = await go(deps);
    expect(lastState(a)).toMatchObject({ status: "stopped", limited: "monthly budget reached" });
    let calls = 0;
    over = null;
    const b = await go({ ...deps, blocked: () => (++calls > 2 ? "daily budget reached" : null) });
    expect(lastState(b)).toMatchObject({ status: "stopped", limited: "daily budget reached" });
    expect(b.filter((o) => o.type === "text")).toHaveLength(0);
  });
});

describe("steering a research run", () => {
  it("gives what the user added to the steps after it and to the report", async () => {
    const added: string[] = [];
    const prompts: string[] = [];
    const deps: ResearchDeps = {
      llm: (req) => {
        const last = req.messages.at(-1)!.content;
        prompts.push(last);
        if (isPlan(req.messages)) {
          added.push("Focus on costs in euros."); // arrives while the run goes on
          return reply('{"subquestions":[{"question":"What did it cost?","query":"x cost"}]}');
        }
        return reply(isReport(req.messages) ? "report" : "- note [1]");
      },
      search: async () => ({ provider: "x", results: [{ title: "a", url: "https://a.test", snippet: "s" }] }),
      fetchPage: async (url) => ({ url, title: "a", text: "page" }),
      added: () => added,
    };
    await run(deps);
    expect(prompts.filter((p) => p.includes("Focus on costs in euros."))).toHaveLength(2); // the step's notes and the report
    expect(prompts.find((p) => p.includes("Reply with JSON only"))).not.toContain("Focus on costs");
  });
});

describe("a knowledge graph as the basis (M17)", () => {
  const graph = {
    text: [
      "# From the knowledge graph",
      "",
      "What the knowledge graph “Deals” says…",
      "",
      "- **Acme Corp** (party), also Acme: A supplier. Relations: party to Supply Agreement [[g2]]. Found in deal.md [[g1]].",
      "- **Supply Agreement** (contract): Signed in 2025. Found in contract.pdf, p. 3 [[g2]].",
    ].join("\n"),
    sources: [
      { title: "deal.md", url: "/library/f/1?q=acme", snippet: "Acme" },
      { title: "contract.pdf, p. 3", url: "/library/f/2?p=3", snippet: "agreement" },
    ],
    entities: ["Acme Corp", "Supply Agreement"],
    relations: 1,
    from: "knowledge graph “Deals”",
  };

  it("picks the lines a sub-question names, by name or other name, whole words only", () => {
    expect(graphLinesFor(graph.text, "What does acme owe?")).toEqual([
      "- **Acme Corp** (party), also Acme: A supplier. Relations: party to Supply Agreement. Found in deal.md.",
    ]);
    expect(graphLinesFor(graph.text, "Acmexyz news")).toEqual([]);
  });

  it("plans from the graph, gives workers what their part names, and cites its places first in the report", async () => {
    const seen: ChatMessage[][] = [];
    const deps: ResearchDeps = {
      llm: (req) => {
        seen.push(req.messages);
        if (isPlan(req.messages)) return reply('{"subquestions":[{"question":"What does Acme Corp owe under it?","query":"acme obligations"}]}');
        if (isReport(req.messages)) return reply("Acme owes deliveries [1][3].");
        return reply("- Deliveries are due monthly [1].");
      },
      search: async () => ({ provider: "test", results: [{ title: "news", url: "https://news", snippet: "acme" }] }),
      fetchPage: async (url) => ({ url, title: "news", text: "Acme delivers monthly." }),
    };
    const outs: ResearchOut[] = [];
    for await (const o of runResearch(
      { question: "What are Acme's obligations?", context: [], system: null, mode: "myllama", budget: DEFAULT_BUDGET, graph },
      deps,
      new AbortController().signal,
    ))
      outs.push(o);
    const plan = seen.find(isPlan)!.at(-1)!.content;
    expect(plan).toContain("already says about it:\n- **Acme Corp** (party)");
    expect(plan).not.toContain("[[g");
    const worker = seen.find((m) => !isPlan(m) && !isReport(m))!;
    expect(worker[0]!.content).toContain("background to check");
    expect(worker[0]!.content).toContain("**Acme Corp**");
    expect(worker[0]!.content).not.toContain("Supply Agreement** (contract)");
    const report = seen.find(isReport)!.at(-1)!.content;
    // the graph's places are [1] and [2]; the web page found by the step comes after them
    expect(report).toContain(
      "## From the knowledge graph (knowledge graph “Deals”)\n- **Acme Corp** (party), also Acme: A supplier. Relations: party to Supply Agreement [2]. Found in deal.md [1].",
    );
    expect(report).toContain("[1] deal.md — /library/f/1?q=acme\n[2] contract.pdf, p. 3 — /library/f/2?p=3\n[3] news — https://news");
    expect(report).toContain("Deliveries are due monthly [3]");
    const last = outs.filter((o): o is Extract<ResearchOut, { type: "state" }> => o.type === "state").at(-1)!.state;
    expect(last.graph).toEqual({ from: "knowledge graph “Deals”", entities: 2, relations: 1 });
    const done = outs.at(-1) as Extract<ResearchOut, { type: "done" }>;
    expect(done.notes).toContain("from the knowledge graph “Deals” (2 entities)");
  });
});

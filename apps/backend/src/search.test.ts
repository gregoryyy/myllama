import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const home = mkdtempSync(join(tmpdir(), "myllama-search-"));
process.env.MYLLAMA_HOME = home;
process.env.MYLLAMA_SECRETS = "file";
const { Settings } = await import("./config.ts");
const { Secrets } = await import("./secrets.ts");
const { activeSearchProvider, configuredProvider, queryFrom, searchSettings, sourcesBlock } = await import("./search.ts");

afterAll(() => rmSync(home, { recursive: true, force: true }));

describe("search settings", () => {
  it("reads provider (or the older `backend` key), SearXNG block and keys", async () => {
    writeFileSync(join(home, "config.yaml"), "search:\n  backend: searxng\n  searxng:\n    url: http://127.0.0.1:8888\n    maxResults: 5\n");
    const settings = new Settings();
    const secrets = await Secrets.create(home);
    secrets.set("brave", "test-brave");
    expect(configuredProvider(settings)).toBe("searxng");
    const s = searchSettings(settings, secrets);
    expect(s.searxng).toMatchObject({ url: "http://127.0.0.1:8888", maxResults: 5 });
    expect(s.keys?.brave).toBe("test-brave");
    expect(activeSearchProvider(s)).toBe("searxng");
  });

  it("falls back to auto for unknown providers and ignores an invalid SearXNG block", async () => {
    writeFileSync(join(home, "config.yaml"), "search:\n  provider: bing\n  searxng:\n    url: not a url\n");
    const settings = new Settings();
    const s = searchSettings(settings, await Secrets.create(home));
    expect(s.provider).toBe("auto");
    expect(s.searxng).toBeUndefined();
    expect(activeSearchProvider(s)).not.toBe("searxng");
  });
});

describe("sources block", () => {
  it("numbers sources and asks for [n] citations", () => {
    const b = sourcesBlock(
      "q",
      [
        { title: "A", url: "https://a.test", snippet: "aa" },
        { title: "B", url: "https://b.test", snippet: "bb" },
      ],
      new Date("2026-11-27"),
    );
    expect(b).toContain('query: "q", retrieved 2026-11-27');
    expect(b).toContain("[1] A\nhttps://a.test\naa");
    expect(b).toContain("[2] B");
    expect(b).toContain("like [1] or [2][3]");
  });
  it("builds a compact query", () => {
    expect(queryFrom("  what is\n\n  new  ")).toBe("what is new");
    expect(queryFrom("x".repeat(1000))).toHaveLength(400);
  });
});

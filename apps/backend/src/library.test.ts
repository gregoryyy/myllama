import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AppConfig } from "./config.ts";
import { Store } from "@myllama/store/db";
import { globToRegExp } from "@myllama/common/glob";
import { embedPrefixes, ftsQuery, hitLabel, Library } from "@myllama/retrieval/library";
import type { Providers } from "./providers.ts";
import type { Worker } from "@myllama/retrieval/worker";

describe("helpers", () => {
  it("matches globs against relative paths", () => {
    expect(globToRegExp("**/*.pdf").test("a/b/c.pdf")).toBe(true);
    expect(globToRegExp("**/*.pdf").test("c.pdf")).toBe(true);
    expect(globToRegExp("drafts/**").test("drafts/x/y.md")).toBe(true);
    expect(globToRegExp("*.md").test("notes/x.md")).toBe(false);
  });
  it("builds a safe FTS query", () => {
    expect(ftsQuery('How "much" can I spend on a hotel?')).toBe('"how" OR "much" OR "can" OR "spend" OR "on" OR "hotel"');
    expect(ftsQuery("?!")).toBeNull();
  });
  it("knows query prefixes of common embedding models", () => {
    expect(embedPrefixes("qwen3-embedding:0.6b").query).toMatch(/^Instruct:/);
    expect(embedPrefixes("nomic-embed-text").doc).toBe("search_document: ");
    expect(embedPrefixes("other").query).toBe("");
  });
  it("labels citations with file and page", () => {
    expect(hitLabel({ rel: "a/report.pdf", pageFrom: 3, pageTo: 3 })).toBe("report.pdf, p. 3");
    expect(hitLabel({ rel: "a/report.pdf", pageFrom: 3, pageTo: 5 })).toBe("report.pdf, pp. 3–5");
    expect(hitLabel({ rel: "notes.md", pageFrom: null, pageTo: null })).toBe("notes.md");
  });
});

describe("Library", () => {
  it("indexes a folder, follows changes, and finds passages by keyword", async () => {
    const base = mkdtempSync(join(tmpdir(), "myllama-lib-"));
    const root = join(base, "docs");
    mkdirSync(join(root, "notes"), { recursive: true });
    mkdirSync(join(root, ".hidden"), { recursive: true });
    writeFileSync(join(root, "notes", "travel.md"), "# Travel\n\nHotels up to 140 euros per night are fine.");
    writeFileSync(join(root, "notes", "office.md"), "# Office\n\nA second office opens in Porto in spring 2027.");
    writeFileSync(join(root, ".hidden", "secret.md"), "hotel secret");
    writeFileSync(join(root, "image.png"), "x");
    const store = new Store(join(base, "t.db"));
    const config = { library: { roots: [{ path: root }], embedModel: null, topK: 5 } } as unknown as AppConfig;
    const providers = { models: async () => [], config: { providers: [] } } as unknown as Providers;
    const worker = { handles: () => false, settled: async () => undefined, status: { state: "off" } } as unknown as Worker;
    const lib = new Library({ store, worker, providers, config: () => config, cacheDir: base });
    lib.start();
    await lib.idle();
    const st = lib.status();
    expect(st).toMatchObject({ files: 2, indexed: 2, errors: 0, embedModel: null, vectors: false });
    const hits = await lib.search("hotel per night");
    expect(hits[0]).toMatchObject({ rel: "notes/travel.md", heading: "Travel" });
    expect(hits.some((h) => h.rel.includes("secret"))).toBe(false);

    // other names from the knowledge graph are searched too
    expect(await lib.search("LX branch")).toEqual([]);
    const aliased = new Library({
      store,
      worker,
      providers,
      config: () => config,
      cacheDir: base,
      expand: (q) => (q.includes("LX branch") ? ["second office"] : []),
    });
    expect((await aliased.search("LX branch"))[0]).toMatchObject({ rel: "notes/office.md" });

    // a removed root drops its files
    (config.library as { roots: unknown[] }).roots = [];
    lib.reindex();
    await lib.idle();
    expect(lib.status().files).toBe(0);
    expect(await lib.search("hotel")).toEqual([]);
    lib.stopWatching();
  });
});

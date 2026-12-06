import { describe, expect, it } from "vitest";
import { clean, cut, fetchPageText, pageKind, readabilityMarkdown, type PageDoc } from "./pages.ts";

const resolve = async () => ["93.184.216.34"];
const para = (n: number) => `<p>${"This paragraph is the article's own text about extraction, long enough to count. ".repeat(3)}${n}</p>`;
const ARTICLE = `<html><head><title>Extraction | Example News</title></head><body>
<header><nav><a href="/">Home</a> <a href="/news">News</a> <a href="/login">Sign in</a></nav></header>
<div class="cookie">We use cookies to improve your experience. <button>Accept all cookies</button></div>
<main><article><h1>How pages become text</h1>${para(1)}<h2>Tables</h2>
<table><tr><th>Step</th><th>Tool</th></tr><tr><td>HTML</td><td>trafilatura</td></tr></table>${para(2)}${para(3)}
<ul><li>first point</li><li>second point</li></ul></article></main>
<aside><h3>Related articles</h3><a href="/x">Something else entirely</a></aside>
<footer>© 2026 Example News. All rights reserved.</footer></body></html>`;
const page = (body: string | Uint8Array, type: string) =>
  (async () => new Response(body, { status: 200, headers: { "content-type": type } })) as unknown as typeof fetch;

describe("the page pipeline", () => {
  it("knows which content types it reads", () => {
    expect(pageKind("text/html; charset=utf-8")).toBe("html");
    expect(pageKind("application/pdf")).toBe("document");
    expect(pageKind("application/vnd.openxmlformats-officedocument.wordprocessingml.document")).toBe("document");
    expect(pageKind("text/plain")).toBe("text");
    expect(pageKind("image/png")).toBeNull();
  });

  it("keeps the article as Markdown with Readability: headings, a table and a list, without menus or footer", () => {
    const r = readabilityMarkdown(ARTICLE, "https://news.test/a")!;
    expect(r.markdown).toContain("## Tables");
    expect(r.markdown).toMatch(/\| Step \| Tool \|\n\| --- \| --- \|\n\| HTML \| trafilatura \|/);
    expect(r.markdown).toContain("- first point\n- second point");
    expect(r.markdown).not.toContain("Sign in");
    expect(r.markdown).not.toContain("All rights reserved");
  });

  it("uses the worker when it's ready, Readability when it isn't or finds too little", async () => {
    const worker = {
      html: async () => ({
        markdown: `# From the worker\n\n${"Worker text. ".repeat(30)}`,
        title: "Worker title",
        date: "2026-11-30",
        extractor: "trafilatura 2.4.0",
      }),
    };
    const a = await fetchPageText("https://news.test/a", { fetch: page(ARTICLE, "text/html"), resolve, extractors: worker });
    expect(a).toMatchObject({ title: "Worker title", date: "2026-11-30", extractor: "trafilatura 2.4.0" });
    expect(a.text.startsWith("# From the worker")).toBe(true);
    // not ready, or too little: the next step
    for (const extractors of [{ html: async () => null }, { html: async () => ({ markdown: "short", title: null, extractor: "trafilatura" }) }, {}]) {
      const b = await fetchPageText("https://news.test/a", { fetch: page(ARTICLE, "text/html"), resolve, extractors });
      expect(b.extractor).toMatch(/^readability → clean/);
      expect(b.text).toContain("How pages become text");
      // the cookie notice Readability kept next to the article is page furniture
      expect(b.text).not.toMatch(/cookies/i);
    }
  });

  it("sends PDF and Office pages to the file pipeline, under the page's own name", async () => {
    let got: { name: string; mime: string; size: number } | null = null;
    const file = async (bytes: Uint8Array, name: string, mime: string) => {
      got = { name, mime, size: bytes.length };
      return { markdown: "<!-- page 1 -->\nAnnual report text", title: null, extractor: "pdfplumber" };
    };
    const r = await fetchPageText("https://ir.test/files/annual%20report.pdf", {
      fetch: page(new Uint8Array([37, 80, 68, 70]), "application/pdf"),
      resolve,
      extractors: { file },
    });
    expect(got).toEqual({ name: "annual report.pdf", mime: "application/pdf", size: 4 });
    expect(r).toMatchObject({ title: "annual report.pdf", extractor: "pdfplumber" });
    const arxiv = await fetchPageText("https://arxiv.test/pdf/1706.03762", {
      fetch: page(new Uint8Array([1]), "application/pdf"),
      resolve,
      extractors: { file },
    });
    expect(arxiv.title).toBe("1706.03762.pdf");
    await expect(fetchPageText("https://ir.test/a.pdf", { fetch: page(new Uint8Array([1]), "application/pdf"), resolve })).rejects.toThrow(
      /can't read application\/pdf/,
    );
    await expect(fetchPageText("https://ir.test/a.png", { fetch: page(new Uint8Array([1]), "image/png"), resolve })).rejects.toThrow(/not a page/);
  });

  it("cleans page furniture and repeated short lines, keeping headings and table rows", async () => {
    const doc: PageDoc = {
      url: "u",
      kind: "html",
      contentType: "text/html",
      body: "",
      title: "",
      date: null,
      steps: ["readability"],
      markdown: "# Title\n\nAccept all cookies\nRead more\nText one.\nRead more\n| a |\n| a |\nShare\n\n\n\n© 2026 Example. All rights reserved.",
    };
    const r = await clean(doc, { extractors: {}, signal: new AbortController().signal });
    expect(r.markdown).toBe("# Title\n\nRead more\nText one.\n| a |\n| a |");
    expect(r.steps).toEqual(["readability", "clean (4 lines)"]);
  });

  it("drops a page's own footnote markers, keeps brackets in code and text", async () => {
    const doc: PageDoc = {
      url: "u",
      kind: "html",
      contentType: "text/html",
      body: "",
      title: "",
      date: null,
      steps: [],
      markdown: "BM25 is a ranking function<sup>\\[1\\]</sup> used widely\\[2\\]\\[citation needed\\].\n\n```\nconst x = arr[1];\n```",
    };
    const r = await clean(doc, { extractors: {}, signal: new AbortController().signal });
    expect(r.markdown).toBe("BM25 is a ranking function used widely.\n\n```\nconst x = arr[1];\n```");
    const wiki = await clean({ ...doc, markdown: "## The ranking function\n\n\\[edit\\]\n\nText." }, { extractors: {}, signal: new AbortController().signal });
    expect(wiki.markdown).toBe("## The ranking function\n\nText.");
  });

  it("keeps one header row per table and code blocks whole", () => {
    const html = `<article><h1>Doc</h1>${para(1)}<table><thead><tr><th>Version</th><th>Change</th></tr></thead><tbody><tr><td>v2</td><td>stable</td></tr><tr><td>v1</td><td>added</td></tr></tbody></table><pre><input type="checkbox"><code><span>import</span> x <span>from</span> 'y';\n</code></pre>${para(2)}</article>`;
    const md = readabilityMarkdown(`<html><body>${html}</body></html>`, "https://x.test/")!.markdown;
    expect(md).toContain("| Version | Change |\n| --- | --- |\n| v2 | stable |\n| v1 | added |");
    expect(md).toContain("```\nimport x from 'y';\n```");
  });

  it("cuts at a paragraph boundary near the limit", () => {
    const text = `${"a".repeat(70)}\n\n${"b".repeat(50)}`;
    expect(cut(text, 100)).toBe(`${"a".repeat(70)}\n…`);
    expect(cut("short", 100)).toBe("short");
  });
});

# 6. Web search

Part of the [design](../DESIGN.md).

**Why:** Answers about current events need the web, through the model's own search where it has one and a local backend where it hasn't.


- Native search when the model has it (Anthropic `web_search_20260209`, OpenAI `web_search`) and the
  user hasn't forced the local backend.
- Otherwise a myllama `web_search` + `web_fetch` tool pair with pluggable backends: SearXNG (local,
  default for offline-friendly setups), Brave Search, Tavily, DuckDuckGo and Wikipedia.
- Pages are read by the **page pipeline** (`packages/research/src/pages.ts`), built like the file
  pipeline (§4): fetch → detect → extract → clean → cut, each step a `PageStep` that leaves a page it
  doesn't handle as it is. Everything that reads a page goes through `Uploads.readPage`, which gives
  the pipeline the file pipeline's extractors: `web_fetch`, the citation check, deep research and
  extensions (`ctx.search.page`).
  - **Fetch:** public http(s) addresses only, redirects re-checked, 20 s; 2 MB for HTML and text,
    20 MB for documents.
  - **HTML:** the worker's trafilatura (`POST /page`) when the worker is ready, else Readability on
    linkedom with turndown to Markdown, else plain HTML-to-text; the first with at least 200
    characters wins. A page is read while an answer waits, so it never waits for a worker that is
    still starting. Headings, lists, tables and code blocks stay Markdown; links and images go.
  - **PDF and Office pages** go to the file pipeline (`extractPath`: pdfplumber or markitdown in the
    worker, else its fallbacks), so a linked PDF is read like an uploaded one.
  - **Clean:** cookie banners, sign-in and share lines, copyright lines, short lines repeated through
    the page, and the page's own footnote markers (`<sup>`, `\[1\]`, `\[edit\]`, which would read
    as myllama's citations); code blocks are left as they are.
  - **Cut** at a paragraph boundary; the result says which steps ran (`trafilatura 2.4.0 → clean`).
- Results are rendered as numbered citations.

*Not built:* Exa as a backend, a page cache (URL → content, 24h).

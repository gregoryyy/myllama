# 6. Web search

Part of the [design](../DESIGN.md).

**Why:** Answers about current events need the web, through the model's own search where it has one and a local backend where it hasn't.


- Native search when the model has it (Anthropic `web_search_20260209`, OpenAI `web_search`) and the
  user hasn't forced the local backend.
- Otherwise a myllama `web_search` + `web_fetch` tool pair with pluggable backends: SearXNG (local,
  default for offline-friendly setups), Brave Search, Tavily, DuckDuckGo and Wikipedia.
- `web_fetch` is the server's own HTML-to-text (`packages/research/src/pages.ts`), locked down to
  public http(s) addresses with size, time and redirect limits.
- Results are rendered as numbered citations.

*Not built:* Exa and Ollama web search as backends, `trafilatura`/Readability extraction, a result
cache (URL → content, 24h).

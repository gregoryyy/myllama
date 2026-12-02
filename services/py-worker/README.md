# myllama extraction worker

Optional Python service that turns uploaded files into markdown for the models (DESIGN.md §4):

- PDF: pymupdf4llm (text, tables as markdown tables, `<!-- page N -->` markers)
- pages without a text layer: macOS text recognition (ocrmac), table rows kept together
- Word, PowerPoint, Excel, HTML: markitdown
- web pages (HTML the server fetched): trafilatura, the main text as Markdown

The myllama server starts it with `uv run --project services/py-worker --extra ocr python -m myllama_worker --socket <path>`
and talks to it over a Unix socket (`GET /health`, `POST /extract {path}`, `POST /page {html, url}`, for images in chats that mask `POST /ocr-words {data}` and `POST /redact {data, boxes}`, and for the library `POST /rerank {query, texts, labels, model}` with the `rerank` extra). Nothing here touches the network:
the server fetches pages and sends their HTML.

Development:

```
uv sync --extra ocr
uv run python tests/make_fixture.py      # rebuild the test PDFs
uv run python -m unittest discover tests
```

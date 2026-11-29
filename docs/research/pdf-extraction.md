# PDF extraction libraries

Research note, 29 November 2026. Question: can the Python worker replace PyMuPDF, which is AGPL, so
that myllama can be published under MIT or Apache-2.0 ([open-source-licensing.md](open-source-licensing.md))?

## How myllama uses PyMuPDF today

The worker (`services/py-worker/myllama_worker/extract.py`) uses it for two things:

- **`pymupdf4llm`** turns a PDF's text layer into Markdown, with headings and tables as Markdown
  tables. Library indexing and uploads use this text.
- **`pymupdf`** renders pages without a text layer to images, which macOS text recognition (`ocrmac`)
  then reads.

Office and HTML files go through MarkItDown (MIT). Without the worker, the backend falls back to
`pdfjs-dist` (Apache-2.0) for PDFs and `mammoth` (BSD-2) for Word files.

## The candidates

| | PyMuPDF / pymupdf4llm | pypdf | pdfplumber |
|---|---|---|---|
| License | AGPL-3.0, or a paid commercial license | BSD-3 | MIT |
| Speed | fast | as fast or faster on plain text in one benchmark | slowest of the three |
| Plain text | good | about equal | good; reading order failed on multi-column pages in one test |
| Tables | weak on borderless tables, multi-level headers and merged cells | none | the usual choice for tables |
| Markdown for LLMs | built in (`pymupdf4llm`) | text only | words and lines with positions; Markdown has to be built |
| Rendering pages to images (for OCR) | yes | no | yes, through pypdfium2 (Apache-2.0 / BSD-3) |

Reported numbers, from small benchmarks that disagree with each other: one measured 17 ms per
document for pypdf, 34 ms for PyMuPDF and 244 ms for pdfplumber
([parser-bench](https://seanlikesdata.github.io/parser-bench/results/dashboard.html),
[onlyoneaman](https://dev.to/onlyoneaman/i-tested-7-python-pdf-extractors-so-you-dont-have-to-2025-edition-akm)).
A vendor comparison claims about 850 pages per second for PyMuPDF and several times less for the
others, with no method shown ([pdf.oxide](https://pdf.oxide.fyi/docs/comparison/pdfplumber-vs-pymupdf)).
Text accuracy was close in all of them; reading-order settings mattered more than the library. On
tables, pdfplumber found tables PyMuPDF missed ([Nutrient](https://www.nutrient.io/blog/best-python-pdf-libraries/)).

## Other options

- **MarkItDown's own PDF path** (pdfminer.six, MIT): already a dependency; Markdown output, weaker on
  tables.
- **pypdfium2** (Apache-2.0 / BSD-3): Google's PDFium; fast text and page rendering, no tables. It
  replaces `pymupdf` for the OCR step.
- **Docling** (MIT): layout and table models; much heavier (PyTorch), better tables.

## Proposal

Replace PyMuPDF with **pdfplumber for text and tables** and **pypdfium2 for rendering pages for OCR**,
and write the Markdown assembly (headings by font size, tables from `extract_tables()`) ourselves.
Both are permissive. Decide on a measurement, not on the published benchmarks:

1. Run the current worker and the replacement on `services/py-worker/tests/fixtures/` and on about
   ten PDFs from a real library (papers with two columns, reports with tables, a scanned file).
2. Compare time per page, retrieval quality (the library's search answers for a fixed set of
   questions) and table fidelity by eye.
3. Accept the replacement if retrieval quality is not worse; slower indexing is acceptable, since it
   runs in the background.

## As built (2026-11-29)

pdfplumber is the worker's PDF engine; pypdfium2 renders scanned pages for OCR. Headings come from type
size (1.5× the page's median: `#`, 1.2×: `##`); a "table" of one column or one row is treated as ruled
lines around text, not a table. PyMuPDF is an optional extension (`extensions/optional/pymupdf`,
`just extension add pymupdf`): the worker installs pymupdf4llm with `uv run --with` and loads the
extension's module instead. Extracted text is cached by content; a cached PDF made by the other engine is
extracted again the next time the library indexes it, so adding or removing the extension takes
effect with "Rebuild index".

Measured on the worker's fixtures and the README as a 20-page PDF:

| File | pdfplumber | PyMuPDF |
|---|---|---|
| report.pdf (2 pages, 2 tables) | 2 tables, 4 headings, 92 ms | 2 tables, 4 headings, 381 ms |
| scanned.pdf (1 page, OCR) | same text, 336 ms | same text, 466 ms |
| README.md.pdf (20 pages) | 4 tables, 25 headings, 1.34 s | 5 tables, 35 headings, 1.47 s |

pdfplumber was faster on all three; PyMuPDF found more headings and one more table. Before the
one-column filter, pdfplumber took a page's ruled frame for a table that held the whole page (21
"tables" in the README). *Not measured yet:* retrieval quality on a real library.

**Decision (2026-11-29):** the owner's own installation uses PyMuPDF through the extension. Richer
Markdown from pdfplumber (heading levels by size rank, bold and italic, lists, code, links, running
headers, two columns), measured against PyMuPDF's output, waits until other users depend on the
default.

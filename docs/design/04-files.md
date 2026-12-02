# 4. File upload and extraction pipeline

Part of the [design](../DESIGN.md).

**Why:** Attached files have to reach every model in a form it can read, whatever the file type and whatever the model supports.


```mermaid
flowchart LR
  U[Upload / paste / drop] --> S[Store blob\n~/.myllama/data/files/sha256]
  S --> D{Detect type}
  D -->|image| I[Resize ≤ provider limit] --> V{model has vision?}
  V -->|yes| Native[Send as image part]
  V -->|no| OCR[OCR / caption via local vision model]
  D -->|pdf docx pptx xlsx html md csv code| X[py-worker extract]
  X --> T[Markdown + tables + page map]
  T --> Z{fits budget?\n< inline limit}
  Z -->|yes| Inline[Inline into context\nas a file block]
  Z -->|no| Cut[Cut at a page boundary;\nread_attachment reads the rest]
```

- Content-addressed storage (sha256), so the same file is extracted once. Uploads are keyed by
  sha256 in an `uploads` table; extraction runs in the background and the send waits for it.
- The worker is FastAPI over a Unix socket (`services/py-worker`, `uv run`), with pdfplumber (PDF
  text, tables and headings by type size, page markers; pypdfium2 renders scanned pages), markitdown (Office/HTML) and ocrmac (Apple Vision) for pages without a
  text layer; rows are grouped by position so tables stay readable. docling is not used (heavy).
  PyMuPDF (pymupdf4llm, AGPL-3.0) is an optional extension (`extensions/optional/pymupdf`): it has the
  worker install it with `uv run --with` and load its module (`MYLLAMA_PDF_MODULE`) instead of
  pdfplumber; faster on large files and better at headings (docs/research/pdf-extraction.md). The fallback is pdfjs-dist / mammoth / HTML-to-text.
- Extraction output: markdown with page markers, extracted tables, metadata (title, pages, author),
  and an extraction-quality flag (text layer vs OCR).
- Images are scaled down with macOS `sips` above 4.5 MB. Native PDF input to providers isn't used:
  every PDF is extracted, so all models get the same text.
- Inline limit is configurable (default: 25% of the model's context). Above it, a file is cut at a
  page boundary and the `read_attachment` tool reads the rest.
- The file chip shows type, pages, tokens and "inline" vs "indexed"; click opens the extracted text.

**Audio and long attachments (M31).** A sound file attached through the upload route is transcribed
in the background by the voice extension's whisper.cpp (`Provided.transcriber`, the dictation model
and Silero VAD, up to 30 minutes per file); the transcript is the upload's text (`<sha>.md`,
extractor `whisper.cpp (<model>)`) and goes to the model as `<attachment kind="transcript">`. Files
a tool makes (`text_to_speech`) aren't transcribed. Without a transcriber the file stays a sound
file; a failed transcription is noted on the upload and the message still goes. A document
attachment longer than the inline limit is indexed like a library file in the scope `att:<sha>`
(`libraryScope` in `chat/models.ts`), so `library_search` and the automatic search find its passages
in the chat that has it, also with the Library switch off; no separate `file_search`.

*Not built:* OCR or captioning of images through a local vision model for models without vision.

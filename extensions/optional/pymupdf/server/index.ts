// PyMuPDF as the worker's PDF engine (an optional extension, at the user's own choice: PyMuPDF is
// AGPL-3.0). The worker installs pymupdf4llm with `uv run --with` and loads worker/pdf_pymupdf.py
// instead of its built-in pdfplumber engine. Added with `just extension add pymupdf`.
import { join } from "node:path";
import { defineExtension } from "@myllama/extension-api/server";

const MODULE = join(import.meta.dirname, "..", "worker", "pdf_pymupdf.py");

export default defineExtension({
  init(ctx) {
    ctx.worker.addRuntime(() => ({ with: ["pymupdf4llm>=0.0.17"], env: { MYLLAMA_PDF_MODULE: MODULE } }));
  },
});

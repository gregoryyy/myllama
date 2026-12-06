// Uploads (DESIGN.md §4).

// ---------- uploads (DESIGN.md §4) ----------

export interface UploadInfo {
  sha: string;
  /** the name it was first uploaded under */
  name: string;
  mime: string;
  size: number;
  kind: "image" | "document" | "audio";
  status: "pending" | "ready" | "error";
  /** pymupdf4llm, markitdown, pdfjs, mammoth, text… */
  extractor?: string | null;
  pages?: number | null;
  tables?: number | null;
  tokens?: number | null;
  /** "text" (text layer), "ocr" or "mixed" */
  quality?: string | null;
  title?: string | null;
  error?: string | null;
}

export interface WorkerStatus {
  state: "off" | "starting" | "ready" | "unavailable";
  detail?: string;
  capabilities?: {
    pdf?: string;
    office?: string;
    ocr?: string | null;
    extensions?: string[];
    page?: string | null;
    ner?: string | null;
    tts?: string | null /** words in images with their boxes (M30) */;
    redact?: string | null /** cross-encoders for library hits (M31) */;
    rerank?: string | null;
  };
}

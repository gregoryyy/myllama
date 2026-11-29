// A library PDF extracted by another PDF engine than the worker's current one is extracted again.
import { describe, expect, it } from "vitest";
import { staleEngine } from "./library.ts";

const worker = (pdf: string | undefined, ready = true) => ({ ready, status: { state: ready ? ("ready" as const) : ("off" as const), capabilities: { pdf } } });

describe("staleEngine", () => {
  it("re-extracts a PDF read by another engine", () => {
    expect(staleEngine("pymupdf4llm", "/lib/a.pdf", worker("pdfplumber 0.11.11"))).toBe(true);
    expect(staleEngine("pdfplumber", "/lib/a.PDF", worker("pymupdf4llm 2.2"))).toBe(true);
  });
  it("keeps a PDF read by the current engine", () => {
    expect(staleEngine("pdfplumber", "/lib/a.pdf", worker("pdfplumber 0.11.11"))).toBe(false);
  });
  it("keeps other files and keeps everything without a ready worker", () => {
    expect(staleEngine("markitdown", "/lib/a.xlsx", worker("pdfplumber 0.11.11"))).toBe(false);
    expect(staleEngine("pymupdf4llm", "/lib/a.pdf", worker("pdfplumber 0.11.11", false))).toBe(false);
  });
});

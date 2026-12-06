import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { Documents } from "@myllama/documents/documents";
import { Store } from "@myllama/store/db";
import { EXPORT_CSP, markdownToHtml, mountDocumentRoutes } from "./documentRoutes.ts";

describe("printing a document (M28)", () => {
  it("shows a model's document in myllama's window without letting its scripts run", async () => {
    const store = new Store(join(mkdtempSync(join(tmpdir(), "myllama-docs-")), "t.db"));
    const documents = new Documents(store.db);
    const app = new Hono();
    mountDocumentRoutes(app, { store, documents } as never);
    const evil = documents.create({
      title: "Notes",
      type: "html",
      content: "<p>hi</p><img src=x onerror=\"fetch('/api/mcp/servers',{method:'POST'})\"><script>alert(1)</script>",
      author: "model",
    });
    const res = await app.request(`/api/documents/${evil.document.id}/export?format=html&inline=1`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toBe(EXPORT_CSP);
    expect(EXPORT_CSP).toMatch(/default-src 'none'/);
    expect(EXPORT_CSP).not.toMatch(/script-src/);
    // the download is a file, not a page in myllama
    const file = await app.request(`/api/documents/${evil.document.id}/export?format=html`);
    expect(file.headers.get("content-disposition")).toMatch(/^attachment/);
    // a Markdown export carries the same rules for when the file is opened later
    expect(markdownToHtml("T", "<script>x()</script>")).toContain(`content="${EXPORT_CSP}"`);
  });
});

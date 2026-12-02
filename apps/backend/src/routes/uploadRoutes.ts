// Upload endpoints (DESIGN.md §4, §11):
//   POST /api/uploads            multipart "file" (one or more) → UploadInfo[] (extraction continues in the background)
//   GET  /api/uploads/:sha       UploadInfo
//   GET  /api/uploads/:sha/text  extracted markdown
//   GET  /api/uploads/:sha/raw   the file itself (images, download)
//   GET  /api/worker             extraction worker status
import { readFileSync } from "node:fs";
import type { Hono } from "hono";
import type { Uploads } from "@myllama/retrieval/uploads";
import type { Worker } from "@myllama/retrieval/worker";

const SHA = /^[a-f0-9]{64}$/;

export function mountUploadRoutes(app: Hono, uploads: Uploads, worker: Worker): void {
  app.post("/api/uploads", async (c) => {
    const form = await c.req.formData().catch(() => null);
    if (!form) return c.json({ error: "send the files as multipart form data (field: file)" }, 400);
    const out = [];
    const errors: string[] = [];
    for (const v of form.getAll("file")) {
      if (typeof v === "string") continue;
      try {
        // a sound file you attach is transcribed for the model (M31)
        out.push({ ...uploads.add(v.name, new Uint8Array(await v.arrayBuffer()), v.type, { transcribe: true }), name: v.name });
      } catch (err) {
        errors.push((err as Error).message);
      }
    }
    return c.json({ files: out, errors }, out.length ? 201 : 400);
  });

  app.get("/api/uploads/:sha", (c) => {
    const sha = c.req.param("sha");
    const info = SHA.test(sha) ? uploads.get(sha) : undefined;
    return info ? c.json(info) : c.json({ error: "not found" }, 404);
  });

  app.get("/api/uploads/:sha/text", (c) => {
    const sha = c.req.param("sha");
    const text = SHA.test(sha) ? uploads.text(sha) : null;
    return text === null ? c.json({ error: "no extracted text" }, 404) : c.text(text);
  });

  app.get("/api/uploads/:sha/raw", (c) => {
    const sha = c.req.param("sha");
    const info = SHA.test(sha) ? uploads.get(sha) : undefined;
    if (!info) return c.json({ error: "not found" }, 404);
    const safeName = info.name.replace(/["\\\r\n]/g, "_");
    // images and sound files show inline (a sound made by a tool plays in the answer, M25)
    const inline = info.kind === "image" || info.kind === "audio";
    return c.body(readFileSync(uploads.blobPath(sha, info.name)), 200, {
      "content-type": inline ? info.mime : "application/octet-stream",
      "content-disposition": `${inline ? "inline" : "attachment"}; filename="${safeName}"`,
      "cache-control": "private, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    });
  });

  app.get("/api/worker", (c) => c.json(worker.status));
}

// Canvas documents and project documents over HTTP (DESIGN.md §12.2, §12.3, §11).
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context, Hono } from "hono";
import { marked } from "marked";
import { z } from "zod";
import { activePath, DOC_TYPES, type CanvasDocument, type DocType } from "@myllama/core";
import type { Store } from "@myllama/store/db";
import { DocumentConflict, type Documents } from "@myllama/documents/documents";
import { broadcast } from "@myllama/kernel/events";
import type { ProjectDocs } from "../projectDocs.ts";
import { ProjectError, slugify, type Projects } from "../projects.ts";

interface Deps {
  store: Store;
  documents: Documents;
  projectDocs: ProjectDocs;
  projects: Projects;
}

const EXT: Record<string, string> = {
  python: "py",
  javascript: "js",
  typescript: "ts",
  tsx: "tsx",
  jsx: "jsx",
  java: "java",
  go: "go",
  rust: "rs",
  ruby: "rb",
  php: "php",
  c: "c",
  cpp: "cpp",
  "c++": "cpp",
  csharp: "cs",
  "c#": "cs",
  swift: "swift",
  kotlin: "kt",
  sql: "sql",
  bash: "sh",
  shell: "sh",
  sh: "sh",
  css: "css",
  json: "json",
  yaml: "yaml",
  html: "html",
  latex: "tex",
  r: "r",
  scala: "scala",
  lua: "lua",
};

export function fileExtension(doc: Pick<CanvasDocument, "type" | "language">): string {
  switch (doc.type) {
    case "markdown":
      return "md";
    case "html":
      return "html";
    case "csv":
      return "csv";
    case "svg":
      return "svg";
    case "mermaid":
      return "mmd";
    case "notebook":
      return "md";
    case "graph":
      return "json";
    default:
      return EXT[(doc.language ?? "").toLowerCase()] ?? (doc.language && /^[a-z0-9]{1,6}$/i.test(doc.language) ? doc.language.toLowerCase() : "txt");
  }
}

/**
 * What an exported page may do (M28): show itself, its styles and its embedded images; no scripts,
 * no loading from anywhere. Documents are written by models, which read the web.
 */
export const EXPORT_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";

/** Self-contained HTML for a markdown document (export, print to PDF). */
export function markdownToHtml(title: string, md: string): string {
  const body = marked.parse(md, { async: false, gfm: true }) as string;
  const esc = title.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]!);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${EXPORT_CSP}"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc}</title>
<style>
body{font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;max-width:46rem;margin:2.5rem auto;padding:0 1rem;color:#1f2328}
h1,h2,h3{line-height:1.25}pre{background:#f6f8fa;padding:12px;border-radius:8px;overflow:auto}code{font-family:ui-monospace,Menlo,monospace;font-size:.9em}
:not(pre)>code{background:#f0f1f3;padding:.1em .3em;border-radius:4px}table{border-collapse:collapse}th,td{border:1px solid #d0d7de;padding:4px 10px}
blockquote{margin:0;padding-left:1em;border-left:3px solid #d0d7de;color:#57606a}img{max-width:100%}
@media print{body{margin:0;max-width:none}}
</style></head><body>
${body}
</body></html>`;
}

const Create = z.object({
  title: z.string().max(200).default("Untitled"),
  type: z.enum(DOC_TYPES as [DocType, ...DocType[]]).default("markdown"),
  language: z.string().max(40).optional(),
  content: z.string().max(5_000_000).default(""),
  conversationId: z.string().optional(),
  nodeId: z.string().nullable().optional(),
  open: z.boolean().optional(),
});
const Content = z.object({ content: z.string().max(5_000_000), baseVersionId: z.string(), nodeId: z.string().nullable().optional() });
const Restore = z.object({ versionId: z.string(), nodeId: z.string().nullable().optional() });
const SaveToProject = z.object({ projectId: z.string(), context: z.enum(["pinned", "manual", "off"]).optional() });
const DocContext = z.object({ context: z.enum(["pinned", "manual", "off"]) });
const NewProjectDoc = z.object({
  title: z.string().min(1).max(200),
  content: z.string().max(5_000_000).default(""),
  context: z.enum(["pinned", "manual", "off"]).optional(),
});

async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new ProjectError(400, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return parsed.data;
}

function wrap(fn: (c: Context) => Promise<Response> | Response) {
  return async (c: Context) => {
    try {
      return await fn(c);
    } catch (err) {
      if (err instanceof ProjectError) return c.json({ error: err.message }, err.status);
      if (err instanceof DocumentConflict) return c.json({ error: err.message, current: err.current }, 409);
      throw err;
    }
  };
}

export function mountDocumentRoutes(app: Hono, d: Deps): void {
  const { store, documents, projectDocs, projects } = d;

  /** node ids on the branch ending at `leaf` (for versions that follow the conversation tree) */
  const pathIds = (doc: CanvasDocument, leaf: string | undefined): Set<string> | null => {
    if (!leaf || !doc.conversationId) return null;
    const conv = store.getConversation(doc.conversationId);
    if (!conv) return null;
    return new Set(activePath(store.visibleNodes(conv), leaf).map((n) => n.id));
  };
  const need = (id: string): CanvasDocument => {
    const doc = documents.get(id);
    if (!doc) throw new ProjectError(404, "document not found");
    return doc;
  };
  const setOpen = (conversationId: string, id: string, open: boolean) => {
    const conv = store.getConversation(conversationId);
    if (!conv) return;
    const list = (conv.openDocuments ?? []).filter((x) => x !== id);
    if (open) list.push(id);
    store.updateConversation(conversationId, { openDocuments: list }, { touch: false });
  };

  app.get("/api/conversations/:id/documents", (c) => c.json(documents.list(c.req.param("id"))));

  app.post(
    "/api/documents",
    wrap(async (c) => {
      const b = await body(c, Create);
      if (b.conversationId && !store.getConversation(b.conversationId)) throw new ProjectError(404, "conversation not found");
      const view = documents.create({ ...b, conversationId: b.conversationId ?? null, author: "user", nodeId: b.nodeId ?? null });
      if (b.conversationId && b.open !== false) setOpen(b.conversationId, view.document.id, true);
      broadcast({ type: "document_changed", id: view.document.id, versionId: view.version.id });
      return c.json(view, 201);
    }),
  );

  app.get(
    "/api/documents/:id",
    wrap((c) => {
      const doc = need(c.req.param("id")!);
      return c.json(documents.resolve(doc.id, pathIds(doc, c.req.query("leaf"))));
    }),
  );

  app.get(
    "/api/documents/:id/versions/:vid",
    wrap((c) => {
      const meta = documents.versionMeta(c.req.param("vid")!);
      if (!meta || meta.documentId !== c.req.param("id")) throw new ProjectError(404, "version not found");
      return c.json({ version: meta, content: documents.content(meta.id) });
    }),
  );

  app.put(
    "/api/documents/:id/content",
    wrap(async (c) => {
      const doc = need(c.req.param("id")!);
      const b = await body(c, Content);
      const meta = documents.userEdit(doc.id, b.content, b.baseVersionId, b.nodeId ?? null);
      documentChanged(d, doc.id, meta.id, b.content);
      return c.json({ version: meta });
    }),
  );

  app.post(
    "/api/documents/:id/restore",
    wrap(async (c) => {
      const doc = need(c.req.param("id")!);
      const b = await body(c, Restore);
      const old = documents.versionMeta(b.versionId);
      if (!old || old.documentId !== doc.id) throw new ProjectError(404, "version not found");
      const content = documents.content(old.id);
      const meta = documents.addVersion(doc.id, {
        content,
        author: "user",
        nodeId: b.nodeId ?? null,
        parentVersionId: doc.currentVersionId,
        note: `restored v${old.number}`,
      });
      documentChanged(d, doc.id, meta.id, content);
      return c.json({ version: meta });
    }),
  );

  app.patch(
    "/api/documents/:id",
    wrap(async (c) => {
      const doc = need(c.req.param("id")!);
      const b = await body(c, z.object({ title: z.string().min(1).max(200) }));
      const updated = documents.update(doc.id, { title: b.title });
      broadcast({ type: "document_changed", id: doc.id });
      return c.json(updated);
    }),
  );

  app.delete(
    "/api/documents/:id",
    wrap((c) => {
      const doc = need(c.req.param("id")!);
      if (doc.conversationId) setOpen(doc.conversationId, doc.id, false);
      documents.delete(doc.id);
      broadcast({ type: "document_changed", id: doc.id });
      return c.body(null, 204);
    }),
  );

  /** Save to project: a markdown document becomes a project doc (later versions keep the file updated). */
  app.post(
    "/api/documents/:id/save-to-project",
    wrap(async (c) => {
      const doc = need(c.req.param("id")!);
      const b = await body(c, SaveToProject);
      if (!projects.exists(b.projectId)) throw new ProjectError(404, "project not found");
      const view = documents.resolve(doc.id)!;
      const samePath = doc.path?.startsWith(`projects/${b.projectId}/docs/`);
      let file: string;
      if (samePath) {
        file = doc.path!.split("/").pop()!;
        projectDocs.writeBody(b.projectId, file, view.content);
      } else if (doc.type === "markdown") {
        file = projectDocs.addMarkdown(b.projectId, {
          title: doc.title,
          content: view.content,
          context: b.context,
          source: doc.conversationId ?? undefined,
          documentId: doc.id,
        });
      } else {
        const name = `${slugify(doc.title) || "document"}.${fileExtension(doc)}`;
        file = projectDocs.upload(b.projectId, name, new TextEncoder().encode(view.content));
        if (b.context) projectDocs.setContext(b.projectId, file, b.context);
      }
      const updated = documents.update(doc.id, { path: `projects/${b.projectId}/docs/${file}`, projectId: b.projectId });
      broadcast({ type: "projects_changed" });
      return c.json({ document: updated, file });
    }),
  );

  /** md | html | docx (Pandoc) | file (code etc. with its extension). PDF: print the HTML. */
  app.get(
    "/api/documents/:id/export",
    wrap((c) => {
      const doc = need(c.req.param("id")!);
      const vid = c.req.query("version");
      const content = vid ? documents.content(vid) : documents.resolve(doc.id)!.content;
      const format = c.req.query("format") ?? "file";
      const base = slugify(doc.title) || "document";
      const download = (data: string | Uint8Array, name: string, type: string) =>
        c.body(data as never, 200, { "content-type": type, "content-disposition": `attachment; filename="${name}"` });
      if (format === "html") {
        const html =
          doc.type === "markdown"
            ? markdownToHtml(doc.title, content)
            : doc.type === "html"
              ? content
              : markdownToHtml(doc.title, `\`\`\`\n${content}\n\`\`\``);
        // shown in myllama's own window to print it: the policy keeps a script in the document from running there
        if (c.req.query("inline")) return c.html(html, 200, { "content-security-policy": EXPORT_CSP, "x-content-type-options": "nosniff" });
        return download(html, `${base}.html`, "text/html; charset=utf-8");
      }
      if (format === "docx") {
        if (doc.type !== "markdown") throw new ProjectError(400, "Word export is for markdown documents");
        const dir = mkdtempSync(join(tmpdir(), "myllama-export-"));
        try {
          writeFileSync(join(dir, "in.md"), content);
          const r = spawnSync("pandoc", [join(dir, "in.md"), "-f", "gfm", "-o", join(dir, "out.docx"), "--metadata", `title=${doc.title}`], {
            timeout: 30_000,
          });
          if (r.error || r.status !== 0)
            throw new ProjectError(400, r.error ? "Word export needs Pandoc (brew install pandoc)" : `pandoc failed: ${r.stderr.toString().slice(0, 200)}`);
          return download(readFileSync(join(dir, "out.docx")), `${base}.docx`, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }
      const ext = format === "md" ? "md" : fileExtension(doc);
      return download(content, `${base}.${ext}`, ext === "svg" ? "image/svg+xml" : ext === "html" ? "text/html; charset=utf-8" : "text/plain; charset=utf-8");
    }),
  );

  // ----- project documents (DESIGN.md §12.3)

  app.get(
    "/api/projects/:id/docs",
    wrap((c) => c.json(projectDocs.list(c.req.param("id")!))),
  );

  app.post(
    "/api/projects/:id/docs",
    wrap(async (c) => {
      const id = c.req.param("id")!;
      const files: string[] = [];
      if ((c.req.header("content-type") ?? "").includes("multipart/form-data")) {
        const form = await c.req.formData();
        const errors: string[] = [];
        for (const v of form.getAll("file")) {
          if (typeof v === "string") continue;
          try {
            files.push(projectDocs.upload(id, v.name, new Uint8Array(await v.arrayBuffer())));
          } catch (err) {
            errors.push((err as Error).message);
          }
        }
        broadcast({ type: "projects_changed" });
        return c.json({ files, errors, docs: projectDocs.list(id) }, files.length ? 201 : 400);
      }
      const b = await body(c, NewProjectDoc);
      files.push(projectDocs.addMarkdown(id, { title: b.title, content: b.content, context: b.context }));
      broadcast({ type: "projects_changed" });
      return c.json({ files, errors: [], docs: projectDocs.list(id) }, 201);
    }),
  );

  app.patch(
    "/api/projects/:id/docs/:file",
    wrap(async (c) => {
      const id = c.req.param("id")!;
      projectDocs.setContext(id, c.req.param("file")!, (await body(c, DocContext)).context);
      broadcast({ type: "projects_changed" });
      return c.json(projectDocs.list(id));
    }),
  );

  app.delete(
    "/api/projects/:id/docs/:file",
    wrap((c) => {
      const id = c.req.param("id")!;
      projectDocs.remove(id, c.req.param("file")!);
      broadcast({ type: "projects_changed" });
      return c.json(projectDocs.list(id));
    }),
  );
}

/** A document got a new version: tell other windows, and update its project file if it was saved to one. */
export function documentChanged(ctx: { documents: Documents; projectDocs: ProjectDocs }, id: string, versionId: string, content: string): void {
  broadcast({ type: "document_changed", id, versionId });
  const doc = ctx.documents.get(id);
  const m = doc?.path ? /^projects\/([a-z0-9][a-z0-9-]*)\/docs\/(.+)$/.exec(doc.path) : null;
  if (m) {
    try {
      ctx.projectDocs.writeBody(m[1]!, m[2]!, content);
    } catch {
      /* the project file was removed: the document stays in the chat */
    }
  }
}

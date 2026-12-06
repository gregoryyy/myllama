// Notebooks (ROAD.md §2 M19): a canvas document type, Markdown with ```python cells that run in the
// browser. The server keeps each version's outputs and tells models how to write a notebook.
// Routes, under /api/ext/notebook:
//   GET /outputs/:documentId              every version's outputs: { [versionId]: CellOutput[] }
//   PUT /outputs/:documentId/:versionId   { cells: CellOutput[] }  the outputs of one version (replaces them)
import { HttpError, parse, withErrors } from "@myllama/extension-api/http";
import { defineExtension, type ExtensionContext } from "@myllama/extension-api/server";
import { z } from "zod";
import { migrate } from "@myllama/extension-api/migrate";

/** What models are told about the notebook type (added to the canvas instructions). */
export const NOTEBOOK_INSTRUCTIONS = `type="notebook" is a Python notebook the user runs in the canvas: Markdown text with code cells in \`\`\`python fences, run in order in the browser (Pyodide). Use it when the user wants to analyse data or compute something they will run and change themselves. The cells have the standard library, numpy, pandas, matplotlib and other Pyodide packages, but no network and no files except the chat's attached files, readable at /data/<file name> (for example pd.read_csv("/data/sales.csv")). A cell shows the value of its last expression (a DataFrame shows as a table) and every matplotlib figure it draws. Keep each cell short and explain what comes next in the Markdown between them.`;

/** Outputs of one version, at most this big (charts are PNG data). */
const MAX_BYTES = 8_000_000;

const CellOutput = z
  .object({
    index: z.number().int().min(0).max(1000),
    hash: z.string().max(64),
    ranAt: z.string().max(40),
    ms: z.number().min(0).optional(),
    stdout: z.string().max(200_000).optional(),
    stderr: z.string().max(200_000).optional(),
    error: z.string().max(50_000).optional(),
    result: z
      .object({
        text: z.string().max(200_000).optional(),
        table: z
          .object({ columns: z.array(z.string().max(500)).max(200), rows: z.array(z.array(z.string().max(2000)).max(200)).max(500), total: z.number().int() })
          .optional(),
      })
      .optional(),
    images: z.array(z.string().max(4_000_000)).max(20).optional(),
  })
  .strict();
const PutBody = z.object({ cells: z.array(CellOutput).max(500) });

/** The table, created on first start (an extension's own table, M34). */
export function createTables(ctx: Pick<ExtensionContext, "db">): void {
  migrate(ctx.db, "notebook.outputs", [
    `CREATE TABLE IF NOT EXISTS notebook_outputs (
    version_id TEXT PRIMARY KEY REFERENCES document_versions(id) ON DELETE CASCADE,
    document_id TEXT NOT NULL,
    cells TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS notebook_outputs_document ON notebook_outputs (document_id);`,
  ]);
}

export default defineExtension({
  init(ctx) {
    createTables(ctx);
  },
  hooks: () => ({
    context: () => ({ canvasTypes: NOTEBOOK_INSTRUCTIONS }),
  }),
  routes(app, ctx) {
    const notebook = (id: string) => {
      const doc = ctx.documents.get(id);
      if (doc?.type !== "notebook") throw new HttpError(404, "notebook not found");
      return doc;
    };
    const get = withErrors<null>(async (c) => {
      const doc = notebook(c.req.param("documentId")!);
      const rows = ctx.db.prepare("SELECT version_id, cells FROM notebook_outputs WHERE document_id = ?").all(doc.id) as Array<{
        version_id: string;
        cells: string;
      }>;
      return c.json(Object.fromEntries(rows.map((r) => [r.version_id, JSON.parse(r.cells) as unknown])));
    });
    app.get("/outputs/:documentId", (c) => get(c, null));
    const put = withErrors<null>(async (c) => {
      const doc = notebook(c.req.param("documentId")!);
      const versionId = c.req.param("versionId")!;
      if (ctx.documents.versionMeta(versionId)?.documentId !== doc.id) throw new HttpError(404, "version not found in this notebook");
      const { cells } = await parse(c, PutBody);
      const json = JSON.stringify(cells);
      if (json.length > MAX_BYTES) throw new HttpError(413, "the outputs are too big to keep (8 MB at most); draw fewer or smaller charts");
      ctx.db
        .prepare(
          "INSERT INTO notebook_outputs (version_id, document_id, cells, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(version_id) DO UPDATE SET cells = excluded.cells, updated_at = excluded.updated_at",
        )
        .run(versionId, doc.id, json, new Date().toISOString());
      return c.json({ ok: true });
    });
    app.put("/outputs/:documentId/:versionId", (c) => put(c, null));
  },
});

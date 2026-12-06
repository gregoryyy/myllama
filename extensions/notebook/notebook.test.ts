import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { Documents } from "@myllama/documents/documents";
import type { ExtensionContext } from "@myllama/extension-api/server";
import { HookBus } from "@myllama/kernel/hooks";
import { Store } from "@myllama/store/db";
import notebook, { NOTEBOOK_INSTRUCTIONS } from "./server/index.ts";
import { cellsOf, hashCode, outputFor, type CellOutput } from "./web/cells.ts";

const NB = [
  "# Sales",
  "Load the file.",
  "```python",
  "import pandas as pd",
  'df = pd.read_csv("/data/sales.csv")',
  "df.head()",
  "```",
  "Then the totals.",
  "```py",
  "df.groupby('region').sum()",
  "```",
].join("\n");

describe("notebook cells", () => {
  it("splits Markdown and ```python cells, numbering the code cells", () => {
    const cells = cellsOf(NB);
    expect(cells.map((c) => [c.kind, c.index])).toEqual([
      ["markdown", -1],
      ["code", 0],
      ["markdown", -1],
      ["code", 1],
    ]);
    expect(cells[1]!.source).toBe('import pandas as pd\ndf = pd.read_csv("/data/sales.csv")\ndf.head()');
    // other fences stay Markdown; an unclosed python fence is a cell still being written
    expect(cellsOf("```js\nx\n```\n```python\nprint(1)").map((c) => [c.kind, c.source])).toEqual([
      ["markdown", "```js\nx\n```"],
      ["code", "print(1)"],
    ]);
  });

  it("matches outputs by index and code, falls back to the same code in another version", () => {
    const [, a, , b] = cellsOf(NB);
    const out = (index: number, hash: string, text: string): CellOutput => ({ index, hash, ranAt: "t", result: { text } });
    expect(hashCode("x = 1  \n")).toBe(hashCode("x = 1"));
    expect(outputFor(a!, [out(0, a!.hash, "mine")], [])).toEqual({ output: out(0, a!.hash, "mine"), fromOther: false });
    // the cell moved: still found by its code
    expect(outputFor(b!, [out(0, b!.hash, "moved")], [])?.output.result?.text).toBe("moved");
    expect(outputFor(b!, [], [[out(1, b!.hash, "older")]])).toMatchObject({ fromOther: true, output: { result: { text: "older" } } });
    expect(outputFor(b!, [out(1, "other", "x")], [])).toBeNull();
  });
});

describe("notebook extension (server)", () => {
  function setup() {
    const store = new Store(join(mkdtempSync(join(tmpdir(), "myllama-nb-")), "t.db"));
    const documents = new Documents(store.db);
    const ctx = { id: "notebook", db: store.db, documents } as unknown as ExtensionContext;
    notebook.init!(ctx);
    const app = new Hono();
    notebook.routes!(app, ctx);
    return { store, documents, app, ctx };
  }

  it("keeps each version's outputs, and only for notebooks", async () => {
    const t = setup();
    const doc = t.documents.create({ title: "Sales", type: "notebook", content: NB, author: "model" });
    const v1 = doc.version.id;
    const v2 = t.documents.addVersion(doc.document.id, { content: `${NB}\n`, author: "model", parentVersionId: v1 }).id;
    const put = (v: string, cells: unknown) =>
      t.app.request(`/outputs/${doc.document.id}/${v}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ cells }) });
    const cells: CellOutput[] = [{ index: 0, hash: "abc", ranAt: "2026-11-29T00:00:00Z", ms: 12, stdout: "hi\n", images: ["iVBOR"] }];
    expect((await put(v1, cells)).status).toBe(200);
    expect((await put(v2, [{ ...cells[0], stdout: "v2" }])).status).toBe(200);
    expect(await (await t.app.request(`/outputs/${doc.document.id}`)).json()).toEqual({ [v1]: cells, [v2]: [{ ...cells[0], stdout: "v2" }] });
    // a second run replaces the version's outputs
    await put(v1, []);
    expect(((await (await t.app.request(`/outputs/${doc.document.id}`)).json()) as Record<string, CellOutput[]>)[v1]).toEqual([]);
    // wrong version, wrong type, bad body
    const other = t.documents.create({ title: "Notes", type: "markdown", content: "x", author: "user" });
    expect((await put(other.version.id, cells)).status).toBe(404);
    expect((await t.app.request(`/outputs/${other.document.id}`)).status).toBe(404);
    expect((await put(v1, [{ index: 0, hash: "x", ranAt: "t", script: "<b>" }])).status).toBe(400);
  });

  it("describes the notebook type for the canvas instructions, joined with other features' types", () => {
    const bus = new HookBus();
    const hooks = notebook.hooks!({} as ExtensionContext);
    bus.on("context", hooks.context as never, { feature: "notebook" });
    bus.on("context", () => ({ canvasTypes: 'type="other" …' }), { feature: "other" });
    const c = bus.collect("context", { projectId: null, conversationId: null });
    expect(c.canvasTypes).toBe(`${NOTEBOOK_INSTRUCTIONS}\n\ntype="other" …`);
    expect(NOTEBOOK_INSTRUCTIONS).toContain("/data/<file name>");
  });
});

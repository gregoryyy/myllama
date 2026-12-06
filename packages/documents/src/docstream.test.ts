import { describe, expect, it } from "vitest";
import { applyEdits } from "./documents.ts";
import { DocStreamParser, type DocStreamEvent } from "./docstream.ts";

/** Feed `text` in chunks of `n` characters and collect merged events. */
function run(text: string, n: number): DocStreamEvent[] {
  const p = new DocStreamParser();
  const out: DocStreamEvent[] = [];
  for (let i = 0; i < text.length; i += n) out.push(...p.feed(text.slice(i, i + n)));
  out.push(...p.end());
  // merge across feeds for comparison
  const merged: DocStreamEvent[] = [];
  for (const e of out) {
    const last = merged.at(-1);
    if (last && last.type === e.type && (e.type === "text" || e.type === "doc_delta")) (last as { text: string }).text += (e as { text: string }).text;
    else merged.push({ ...e });
  }
  return merged;
}

const answer = 'Here is the report.\n\n<document title="Q3 report" type="markdown">\n# Q3\n\nSales rose.\n</document>\n\nLet me know.';

describe("DocStreamParser", () => {
  for (const n of [1, 3, 7, 1000]) {
    it(`splits text and a document (chunks of ${n})`, () => {
      expect(run(answer, n)).toEqual([
        { type: "text", text: "Here is the report.\n\n" },
        { type: "doc_open", attrs: { title: "Q3 report", type: "markdown" } },
        { type: "doc_delta", text: "# Q3\n\nSales rose." },
        { type: "doc_close" },
        { type: "text", text: "\nLet me know." },
      ]);
    });
  }

  it("parses edits once complete", () => {
    const t =
      'Done.\n<edit document="d1" base="2">\n<find>Sales rose.</find>\n<replace>Sales rose 4%.</replace>\n<find>a</find><replace>b</replace>\n</edit>\nOk';
    for (const n of [1, 5, 1000]) {
      expect(run(t, n)).toEqual([
        { type: "text", text: "Done.\n" },
        {
          type: "edit",
          attrs: { document: "d1", base: "2" },
          edits: [
            { find: "Sales rose.", replace: "Sales rose 4%." },
            { find: "a", replace: "b" },
          ],
        },
        { type: "text", text: "Ok" },
      ]);
    }
  });

  it("leaves look-alikes and unclosed edits as text; keeps an unfinished document", () => {
    expect(run("Use <documents> and <editor> tags.", 2)).toEqual([{ type: "text", text: "Use <documents> and <editor> tags." }]);
    expect(run('x <edit document="d"><find>a</find>', 3)).toEqual([{ type: "text", text: 'x <edit document="d"><find>a</find>' }]);
    expect(run('<document title="T">\npartial', 4)).toEqual([
      { type: "doc_open", attrs: { title: "T" } },
      { type: "doc_delta", text: "partial" },
      { type: "doc_close" },
    ]);
  });
});

describe("applyEdits", () => {
  it("applies unique matches and reports the rest", () => {
    const r = applyEdits("alpha beta gamma beta", [
      { find: "alpha", replace: "ALPHA" },
      { find: "beta", replace: "B" },
      { find: "delta", replace: "D" },
      { find: "  gamma ", replace: "G" },
    ]);
    expect(r.text).toBe("ALPHA beta G beta");
    expect(r.applied).toBe(2);
    expect(r.failed.map((f) => f.reason)).toEqual(["matches more than once", "not found"]);
  });
});

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CanvasWriter } from "./canvasWriter.ts";
import { Store } from "@myllama/store/db";
import { Documents } from "./documents.ts";

describe("CanvasWriter", () => {
  const setup = () => {
    const store = new Store(join(mkdtempSync(join(tmpdir(), "myllama-cw-")), "t.db"));
    const conv = store.createConversation("c");
    const documents = new Documents(store.db);
    const sent: string[] = [];
    const writer = (nodeId: string) =>
      new CanvasWriter({
        documents,
        conversationId: conv.id,
        nodeId,
        modelRef: "m:x",
        pathIds: new Set([nodeId, "n1", "n2"]),
        send: async (e) => void sent.push(e.type),
      });
    return { documents, writer, sent, conv };
  };

  it("creates a document from a streamed answer and keeps the chat text clean", async () => {
    const { documents, writer, sent } = setup();
    const w = writer("n1");
    for (const ch of answer.match(/.{1,5}/gs)!) await w.feed(ch);
    await w.finish();
    expect(w.text()).toBe("Here is the report.\n\nLet me know.");
    const ref = w.parts.find((p) => p.type === "document")!;
    expect(ref.type === "document" && ref.ref).toMatchObject({ action: "created", version: 1, title: "Q3 report" });
    const id = ref.type === "document" ? ref.ref.documentId : "";
    expect(documents.resolve(id)!.content).toBe("# Q3\n\nSales rose.");
    expect(sent).toContain("document_delta");
  });

  it("offers a new document in the answer instead of creating it, with canvas.auto: ask (M33)", async () => {
    const { documents, conv } = setup();
    const sent: Array<{ type: string }> = [];
    const w = new CanvasWriter({
      documents,
      conversationId: conv.id,
      nodeId: "n1",
      modelRef: "m:x",
      pathIds: new Set(["n1"]),
      send: async (e) => void sent.push(e),
      offer: true,
    });
    for (const ch of answer.match(/.{1,5}/gs)!) await w.feed(ch);
    await w.finish();
    expect(documents.list(conv.id)).toEqual([]);
    expect(w.parts.find((p) => p.type === "document_offer")).toEqual({
      type: "document_offer",
      title: "Q3 report",
      docType: "markdown",
      content: "# Q3\n\nSales rose.",
    });
    expect(w.text()).toBe("Here is the report.\n\nLet me know.");
    expect(sent.map((e) => e.type).filter((t) => t.startsWith("offer"))).toContain("offer_delta");
    expect(sent.at(-1)).toMatchObject({ type: "offer", status: "done", content: "# Q3\n\nSales rose." });
  });

  it("folds several edits of one document in one answer into one version", async () => {
    const { documents, writer, conv } = setup();
    const v = documents.create({ title: "Plan", type: "markdown", content: "a b c", conversationId: conv.id, author: "user", nodeId: "n1" });
    const id = v.document.id;
    const w = writer("n2");
    await w.feed(
      `<edit document="${id}" base="1"><find>a</find><replace>A</replace></edit>\n<edit document="${id}" base="1"><find>c</find><replace>C</replace></edit>\nDone.`,
    );
    await w.finish();
    const r = documents.resolve(id)!;
    expect(r.content).toBe("A b C");
    expect(r.versions).toHaveLength(2);
    expect(w.parts.filter((p) => p.type === "document")).toHaveLength(1);
    expect(w.text()).toBe("Done.");
  });

  it("finds a document by title when the id is mangled; reports edits it can't apply", async () => {
    const { documents, writer, conv } = setup();
    documents.create({ title: "Plan", type: "markdown", content: "x", conversationId: conv.id, author: "user" });
    const w = writer("n2");
    await w.feed('<edit document="plan-123" title="Plan"><find>nope</find><replace>y</replace></edit>');
    await w.finish();
    expect(w.text()).toContain("Couldn't apply the edit");
  });
});

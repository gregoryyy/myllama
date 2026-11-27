import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ProjectDocs } from "./projectDocs.ts";
import { Projects } from "./projects.ts";

const setup = () => {
  const dir = join(mkdtempSync(join(tmpdir(), "myllama-pdocs-")), "projects");
  const projects = new Projects(dir);
  const p = projects.create({ name: "Trip" });
  return { docs: new ProjectDocs(dir), id: p.id, dir };
};

describe("ProjectDocs", () => {
  it("adds markdown with frontmatter, pins it by default, and keeps frontmatter when the body changes", () => {
    const { docs, id, dir } = setup();
    const file = docs.addMarkdown(id, { title: "Packing list", content: "- shoes", source: "conv1", documentId: "doc1" });
    expect(file).toBe("packing-list.md");
    expect(docs.list(id)).toMatchObject([{ file, title: "Packing list", context: "pinned", source: "conv1", documentId: "doc1", kind: "markdown" }]);
    docs.writeBody(id, file, "- boots");
    const raw = readFileSync(join(dir, id, "docs", file), "utf8");
    expect(raw).toContain("document: doc1");
    expect(raw.trim().endsWith("- boots")).toBe(true);
  });

  it("sends pinned docs always, manual ones only when @-mentioned, off ones never", () => {
    const { docs, id } = setup();
    docs.addMarkdown(id, { title: "Always", content: "A" });
    const m = docs.addMarkdown(id, { title: "Budget notes", content: "B", context: "manual" });
    docs.addMarkdown(id, { title: "Hidden", content: "C", context: "off" });
    expect(docs.forContext(id, "hello").pinned.map((d) => d.title)).toEqual(["Always"]);
    expect(docs.forContext(id, "see @budget-notes please").mentioned.map((d) => d.file)).toEqual([m]);
    expect(docs.forContext(id, "see @hidden").mentioned).toEqual([]);
  });

  it("accepts text uploads only; settings of non-markdown files live in project.yaml", () => {
    const { docs, id, dir } = setup();
    const f = docs.upload(id, "fares 2026.csv", new TextEncoder().encode("a,b\n1,2\n"));
    expect(f).toBe("fares 2026.csv");
    expect(() => docs.upload(id, "scan.pdf", new Uint8Array([37, 80, 68, 70]))).toThrow(/only text files/);
    expect(() => docs.upload(id, "x.txt", new Uint8Array([0, 1, 2]))).toThrow(/binary/);
    docs.setContext(id, f, "off");
    expect(docs.list(id).find((d) => d.file === f)!.context).toBe("off");
    expect(readFileSync(join(dir, id, "project.yaml"), "utf8")).toContain("context: off");
  });
});

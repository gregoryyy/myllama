// Project documents (DESIGN.md §12.3): text files in projects/<id>/docs/. Markdown files carry their
// settings in frontmatter (title, context, source, document); other text files keep theirs in
// project.yaml under `docs:`. Context modes: pinned (every turn), manual (@-mention), indexed
// (searched with the library, M31), off.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { parseDocument, stringify } from "yaml";
import { estimateTokens, type DocContextMode, type ProjectDoc } from "@myllama/core";
import { ProjectError, slugify, splitFrontmatter, writeAtomic } from "./projects.ts";

const TEXT_EXT = new Set([
  ".md",
  ".markdown",
  ".txt",
  ".csv",
  ".tsv",
  ".json",
  ".yaml",
  ".yml",
  ".xml",
  ".html",
  ".htm",
  ".svg",
  ".py",
  ".js",
  ".ts",
  ".tsx",
  ".jsx",
  ".java",
  ".go",
  ".rs",
  ".rb",
  ".php",
  ".c",
  ".h",
  ".cpp",
  ".cs",
  ".swift",
  ".kt",
  ".sql",
  ".sh",
  ".css",
  ".tex",
  ".mmd",
]);
const FILE = /^[\w][\w .()-]{0,150}$/;
const MODES: DocContextMode[] = ["pinned", "manual", "indexed", "off"];
/** files larger than this aren't sent in full; pin a smaller excerpt instead */
export const MAX_DOC_CHARS = 400_000;

function kindOf(file: string): string {
  const e = extname(file).toLowerCase();
  if (e === ".md" || e === ".markdown") return "markdown";
  if (e === ".txt") return "text";
  return e.slice(1) || "text";
}

export function safeFileName(name: string): string {
  const ext = extname(name).toLowerCase();
  const base =
    name
      .slice(0, name.length - ext.length)
      .replace(/[^\w .()-]+/g, "-")
      .replace(/^[^\w]+/, "")
      .slice(0, 100) || "document";
  return `${base}${ext}`;
}

export interface LoadedDoc extends ProjectDoc {
  /** text without frontmatter */
  text: string;
}

export class ProjectDocs {
  constructor(private readonly projectsDir: string) {}

  private dir(projectId: string): string {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(projectId) || !existsSync(join(this.projectsDir, projectId, "project.yaml")))
      throw new ProjectError(404, "project not found");
    return join(this.projectsDir, projectId, "docs");
  }

  private yamlPath(projectId: string): string {
    return join(this.projectsDir, projectId, "project.yaml");
  }

  /** settings of non-markdown files, from project.yaml `docs:` */
  private sideSettings(projectId: string): Record<string, { context?: DocContextMode; title?: string }> {
    const doc = parseDocument(readFileSync(this.yamlPath(projectId), "utf8"));
    const docs = (doc.toJS() as { docs?: Record<string, { context?: DocContextMode; title?: string }> } | null)?.docs;
    return docs && typeof docs === "object" ? docs : {};
  }

  load(projectId: string): LoadedDoc[] {
    const dir = this.dir(projectId);
    if (!existsSync(dir)) return [];
    const side = this.sideSettings(projectId);
    const out: LoadedDoc[] = [];
    for (const file of readdirSync(dir).sort()) {
      if (!FILE.test(file) || !TEXT_EXT.has(extname(file).toLowerCase())) continue;
      const p = join(dir, file);
      const st = statSync(p);
      if (!st.isFile()) continue;
      const raw = readFileSync(p, "utf8");
      const kind = kindOf(file);
      let text = raw;
      let meta: Record<string, unknown> = side[file] ?? {};
      if (kind === "markdown") {
        const fm = splitFrontmatter(raw);
        text = fm.body;
        meta = fm.data;
      }
      const context = MODES.includes(meta.context as DocContextMode) ? (meta.context as DocContextMode) : "pinned";
      out.push({
        file,
        title: typeof meta.title === "string" && meta.title.trim() ? meta.title.trim() : file.replace(/\.[^.]+$/, ""),
        kind,
        size: st.size,
        tokens: estimateTokens(text.trim()),
        context,
        updatedAt: st.mtime.toISOString(),
        source: typeof meta.source === "string" ? meta.source : undefined,
        documentId: typeof meta.document === "string" ? meta.document : undefined,
        text: text.trim(),
      });
    }
    return out;
  }

  list(projectId: string): ProjectDoc[] {
    return this.load(projectId).map(({ text: _t, ...d }) => d);
  }

  private unique(dir: string, name: string): string {
    const ext = extname(name);
    const base = name.slice(0, name.length - ext.length);
    let file = name;
    for (let n = 2; existsSync(join(dir, file)); n++) file = `${base}-${n}${ext}`;
    return file;
  }

  /** New markdown document. Returns its file name. */
  addMarkdown(
    projectId: string,
    input: { title: string; content: string; context?: DocContextMode; source?: string; documentId?: string; file?: string },
  ): string {
    const dir = this.dir(projectId);
    mkdirSync(dir, { recursive: true });
    const file = input.file ?? this.unique(dir, `${slugify(input.title) || "document"}.md`);
    const fm: Record<string, unknown> = { title: input.title.trim() || "Untitled", context: input.context ?? "pinned" };
    if (input.source) fm.source = input.source;
    if (input.documentId) fm.document = input.documentId;
    writeAtomic(join(dir, file), `---\n${stringify(fm)}---\n\n${input.content.replace(/^\s+/, "")}${input.content.endsWith("\n") ? "" : "\n"}`);
    return file;
  }

  /** Replace the body of a markdown document, keeping its frontmatter (canvas → project file sync). */
  writeBody(projectId: string, file: string, content: string): void {
    const p = join(this.dir(projectId), file);
    if (!existsSync(p)) throw new ProjectError(404, "document not found");
    const raw = readFileSync(p, "utf8");
    const m = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(raw);
    writeAtomic(p, `${m ? `${m[0]}\n` : ""}${content.replace(/^\s+/, "")}${content.endsWith("\n") ? "" : "\n"}`);
  }

  /** An uploaded text file. Binary files (PDF, DOCX…) need the extraction pipeline (M8). */
  upload(projectId: string, name: string, data: Uint8Array): string {
    const dir = this.dir(projectId);
    const clean = safeFileName(name);
    if (!TEXT_EXT.has(extname(clean).toLowerCase()))
      throw new ProjectError(400, `${name}: only text files can be added for now (PDF and Word arrive with file extraction)`);
    if (data.includes(0)) throw new ProjectError(400, `${name} looks binary`);
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(data);
    } catch {
      throw new ProjectError(400, `${name} is not UTF-8 text`);
    }
    mkdirSync(dir, { recursive: true });
    const file = this.unique(dir, clean);
    writeFileSync(join(dir, file), text, "utf8");
    return file;
  }

  setContext(projectId: string, file: string, context: DocContextMode): void {
    if (!MODES.includes(context)) throw new ProjectError(400, "invalid context mode");
    const p = this.path(projectId, file);
    if (kindOf(file) === "markdown") {
      const raw = readFileSync(p, "utf8");
      const fm = splitFrontmatter(raw);
      const data: Record<string, unknown> = { ...fm.data, context };
      if (!data.title) data.title = file.replace(/\.[^.]+$/, "");
      writeAtomic(p, `---\n${stringify(data)}---\n\n${fm.body.replace(/^\s+/, "")}`);
    } else {
      const yp = this.yamlPath(projectId);
      const doc = parseDocument(readFileSync(yp, "utf8"));
      doc.setIn(["docs", file, "context"], context);
      writeAtomic(yp, String(doc));
    }
  }

  path(projectId: string, file: string): string {
    if (!FILE.test(file)) throw new ProjectError(400, "invalid file name");
    const p = join(this.dir(projectId), file);
    if (!existsSync(p)) throw new ProjectError(404, "document not found");
    return p;
  }

  remove(projectId: string, file: string): void {
    const p = this.path(projectId, file);
    const trash = join(this.projectsDir, projectId, ".trash");
    mkdirSync(trash, { recursive: true });
    renameSync(p, join(trash, `${Date.now()}-${file}`));
  }

  /** The documents set to "indexed": searched with the library in the project's chats (M31), never sent whole. */
  indexed(projectId: string): Array<{ path: string; rel: string }> {
    try {
      return this.list(projectId)
        .filter((d) => d.context === "indexed")
        .map((d) => ({ path: this.path(projectId, d.file), rel: d.file }));
    } catch {
      return [];
    }
  }

  /** Pinned documents, and manual ones @-mentioned in `message` (by file stem or title). */
  forContext(projectId: string, message: string | null): { pinned: LoadedDoc[]; mentioned: LoadedDoc[] } {
    let docs: LoadedDoc[];
    try {
      docs = this.load(projectId);
    } catch {
      return { pinned: [], mentioned: [] };
    }
    const mentions = new Set([...(message ?? "").matchAll(/@([\w][\w.-]*)/g)].map((m) => m[1]!.toLowerCase().replace(/[.,;:!?]+$/, "")));
    const mentioned = docs.filter((d) => {
      if (d.context !== "manual") return false; // "off" is never sent
      const stem = d.file.replace(/\.[^.]+$/, "").toLowerCase();
      return mentions.has(stem) || mentions.has(d.file.toLowerCase()) || mentions.has(slugify(d.title));
    });
    return { pinned: docs.filter((d) => d.context === "pinned"), mentioned };
  }
}

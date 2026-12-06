// Canvas documents (DESIGN.md §12.2): a document has numbered versions; each one records who made it
// (model or user) and the chat node it belongs to, so the canvas follows the conversation tree.
import type { DatabaseSync } from "node:sqlite";
import { DOC_TYPES, type CanvasDocument, type DocType, type DocumentVersionMeta, type DocumentView } from "@myllama/core";
import { newId, now } from "@myllama/store/db";

type Row = Record<string, unknown>;

/** user edits within this window (and with no other version in between) update one version */
const SQUASH_MS = 10 * 60_000;

function toDoc(r: Row): CanvasDocument {
  return {
    id: r.id as string,
    title: r.title as string,
    type: r.type as DocType,
    language: (r.language as string | null) ?? undefined,
    conversationId: (r.conversation_id as string | null) ?? null,
    projectId: (r.project_id as string | null) ?? null,
    path: (r.path as string | null) ?? null,
    currentVersionId: r.current_version_id as string,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
  };
}

function toMeta(r: Row): DocumentVersionMeta {
  return {
    id: r.id as string,
    documentId: r.document_id as string,
    parentVersionId: (r.parent_version_id as string | null) ?? null,
    number: r.number as number,
    author: r.author as "user" | "model",
    nodeId: (r.node_id as string | null) ?? null,
    modelRef: (r.model_ref as string | null) ?? null,
    note: (r.note as string | null) ?? null,
    size: r.size as number,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
  };
}

export function normalizeDocType(t: string | undefined): DocType {
  const v = (t ?? "").toLowerCase().trim();
  if ((DOC_TYPES as readonly string[]).includes(v)) return v as DocType;
  if (["md", "text", "report", "article", "letter"].includes(v)) return "markdown";
  if (v === "image/svg+xml") return "svg";
  return v ? "code" : "markdown";
}

export class DocumentConflict extends Error {
  constructor(readonly current: DocumentView) {
    super("the document changed meanwhile");
  }
}

const META_COLS = "id, document_id, parent_version_id, number, author, node_id, model_ref, note, length(content) AS size, created_at, updated_at";

export class Documents {
  constructor(private readonly db: DatabaseSync) {}

  get(id: string): CanvasDocument | undefined {
    const r = this.db.prepare("SELECT * FROM documents WHERE id = ?").get(id) as Row | undefined;
    return r ? toDoc(r) : undefined;
  }

  list(conversationId: string): CanvasDocument[] {
    return (this.db.prepare("SELECT * FROM documents WHERE conversation_id = ? ORDER BY created_at").all(conversationId) as Row[]).map(toDoc);
  }

  versions(id: string): DocumentVersionMeta[] {
    return (this.db.prepare(`SELECT ${META_COLS} FROM document_versions WHERE document_id = ? ORDER BY number`).all(id) as Row[]).map(toMeta);
  }

  versionMeta(versionId: string): DocumentVersionMeta | undefined {
    const r = this.db.prepare(`SELECT ${META_COLS} FROM document_versions WHERE id = ?`).get(versionId) as Row | undefined;
    return r ? toMeta(r) : undefined;
  }

  content(versionId: string): string {
    const r = this.db.prepare("SELECT content FROM document_versions WHERE id = ?").get(versionId) as { content: string } | undefined;
    return r?.content ?? "";
  }

  /**
   * The version to show on a branch: the newest one made on a node of `pathIds` (or not tied to a
   * node). Without a path: the newest overall.
   */
  resolve(id: string, pathIds?: Set<string> | null): DocumentView | undefined {
    const document = this.get(id);
    if (!document) return undefined;
    const versions = this.versions(id);
    if (!versions.length) return undefined;
    const newest = versions.at(-1)!;
    let version = newest;
    if (pathIds) {
      const onPath = versions.filter((v) => !v.nodeId || pathIds.has(v.nodeId));
      version = onPath.at(-1) ?? versions[0]!;
    }
    return {
      document,
      versions,
      version,
      content: this.content(version.id),
      newerElsewhere: version.number < newest.number ? newest.number : undefined,
    };
  }

  create(input: {
    title: string;
    type: DocType;
    language?: string;
    content: string;
    conversationId?: string | null;
    projectId?: string | null;
    author: "user" | "model";
    nodeId?: string | null;
    modelRef?: string | null;
  }): DocumentView {
    const id = newId();
    const t = now();
    this.db
      .prepare("INSERT INTO documents (id, title, type, language, conversation_id, project_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, input.title.trim() || "Untitled", input.type, input.language ?? null, input.conversationId ?? null, input.projectId ?? null, t, t);
    this.addVersion(id, { content: input.content, author: input.author, nodeId: input.nodeId, modelRef: input.modelRef, parentVersionId: null });
    return this.resolve(id)!;
  }

  /** Append a version and make it current. */
  addVersion(
    id: string,
    v: { content: string; author: "user" | "model"; nodeId?: string | null; modelRef?: string | null; parentVersionId: string | null; note?: string | null },
  ): DocumentVersionMeta {
    const vid = newId();
    const t = now();
    const { n } = this.db.prepare("SELECT COALESCE(MAX(number), 0) AS n FROM document_versions WHERE document_id = ?").get(id) as { n: number };
    this.db
      .prepare(
        `INSERT INTO document_versions (id, document_id, parent_version_id, number, content, author, node_id, model_ref, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(vid, id, v.parentVersionId, n + 1, v.content, v.author, v.nodeId ?? null, v.modelRef ?? null, v.note ?? null, t, t);
    this.db.prepare("UPDATE documents SET current_version_id = ?, updated_at = ? WHERE id = ?").run(vid, t, id);
    return this.versionMeta(vid)!;
  }

  /** Replace a version's text (streaming model output, squashed user edits). */
  setContent(versionId: string, content: string, note?: string | null): void {
    const t = now();
    this.db.prepare("UPDATE document_versions SET content = ?, updated_at = ?, note = COALESCE(?, note) WHERE id = ?").run(content, t, note ?? null, versionId);
    this.db.prepare("UPDATE documents SET updated_at = ? WHERE id = (SELECT document_id FROM document_versions WHERE id = ?)").run(t, versionId);
  }

  /**
   * A user edit on top of `baseVersionId`. Consecutive edits by the user within a few minutes update
   * the same version (one version per editing session). Throws DocumentConflict when `baseVersionId`
   * is not the newest version (someone — the model — changed it meanwhile).
   */
  userEdit(id: string, content: string, baseVersionId: string, nodeId?: string | null): DocumentVersionMeta {
    const doc = this.get(id);
    if (!doc) throw new Error("document not found");
    if (doc.currentVersionId !== baseVersionId) throw new DocumentConflict(this.resolve(id)!);
    const base = this.versionMeta(baseVersionId)!;
    if (this.content(baseVersionId) === content) return base;
    const squash = base.author === "user" && Date.now() - Date.parse(base.updatedAt) < SQUASH_MS && (base.nodeId ?? null) === (nodeId ?? null);
    if (squash) {
      this.setContent(base.id, content);
      return this.versionMeta(base.id)!;
    }
    return this.addVersion(id, { content, author: "user", nodeId, parentVersionId: baseVersionId });
  }

  update(id: string, patch: { title?: string; path?: string | null; projectId?: string | null }): CanvasDocument | undefined {
    const cur = this.get(id);
    if (!cur) return undefined;
    this.db
      .prepare("UPDATE documents SET title = ?, path = ?, project_id = ?, updated_at = ? WHERE id = ?")
      .run(
        patch.title?.trim() || cur.title,
        patch.path !== undefined ? patch.path : (cur.path ?? null),
        patch.projectId !== undefined ? patch.projectId : (cur.projectId ?? null),
        now(),
        id,
      );
    return this.get(id);
  }

  modelSeen(id: string): string | null {
    const r = this.db.prepare("SELECT model_seen_version_id AS v FROM documents WHERE id = ?").get(id) as { v: string | null } | undefined;
    return r?.v ?? null;
  }

  setModelSeen(id: string, versionId: string): void {
    this.db.prepare("UPDATE documents SET model_seen_version_id = ? WHERE id = ?").run(versionId, id);
  }

  delete(id: string): boolean {
    this.db.prepare("DELETE FROM document_versions WHERE document_id = ?").run(id);
    return this.db.prepare("DELETE FROM documents WHERE id = ?").run(id).changes > 0;
  }
}

// ---------- model edits ----------

export interface FindReplace {
  find: string;
  replace: string;
}

/** Apply find/replace edits in order. A find must occur exactly once (else it's reported as failed). */
export function applyEdits(text: string, edits: FindReplace[]): { text: string; applied: number; failed: Array<{ find: string; reason: string }> } {
  let out = text;
  let applied = 0;
  const failed: Array<{ find: string; reason: string }> = [];
  for (const e of edits) {
    if (!e.find) {
      failed.push({ find: e.find, reason: "empty find" });
      continue;
    }
    let at = out.indexOf(e.find);
    let find = e.find;
    if (at < 0) {
      // models often trim or re-indent: retry with trimmed text
      const t = e.find.trim();
      at = t ? out.indexOf(t) : -1;
      find = t;
    }
    if (at < 0) {
      failed.push({ find: e.find, reason: "not found" });
      continue;
    }
    if (out.indexOf(find, at + 1) >= 0) {
      failed.push({ find: e.find, reason: "matches more than once" });
      continue;
    }
    out = out.slice(0, at) + (find === e.find ? e.replace : e.replace.trim()) + out.slice(at + find.length);
    applied++;
  }
  return { text: out, applied, failed };
}

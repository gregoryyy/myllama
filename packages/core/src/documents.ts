// Canvas documents (DESIGN.md §12.2).

// ---------- canvas documents (DESIGN.md §12.2) ----------

/**
 * notebook: Markdown with ```python cells that run in the canvas (the notebook extension, M19).
 * graph: a JSON snapshot of part of the knowledge graph, shown as an interactive graph (M15).
 */
export type DocType = "markdown" | "code" | "html" | "csv" | "svg" | "mermaid" | "notebook" | "graph";
export const DOC_TYPES: readonly DocType[] = ["markdown", "code", "html", "csv", "svg", "mermaid", "notebook", "graph"];

export interface CanvasDocument {
  id: string;
  title: string;
  type: DocType;
  /** for code: the language (python, ts…) */
  language?: string;
  conversationId?: string | null;
  projectId?: string | null;
  /** project file once saved to a project, relative to the myllama home */
  path?: string | null;
  /** newest version overall */
  currentVersionId: string;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentVersionMeta {
  id: string;
  documentId: string;
  parentVersionId?: string | null;
  number: number;
  author: "user" | "model";
  /** chat message that produced it (model) or the leaf it was edited on (user) */
  nodeId?: string | null;
  modelRef?: string | null;
  note?: string | null;
  size: number;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentView {
  document: CanvasDocument;
  versions: DocumentVersionMeta[];
  /** the version for the requested branch (or the newest) */
  version: DocumentVersionMeta;
  content: string;
  /** a newer version exists on another branch */
  newerElsewhere?: number;
}

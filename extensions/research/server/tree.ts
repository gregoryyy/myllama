// The research workspace's question tree (ROAD.md M17): per project, questions with notes, a model
// and limits, nested and ordered. A question's run is a research chat in the project; the tree keeps
// which one, and reads its state from the chat.
import type { DatabaseSync } from "node:sqlite";
import type { ResearchLimits } from "@myllama/core";
import { migrate } from "@myllama/extension-api/migrate";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS research_questions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  parent_id TEXT,
  position REAL NOT NULL,
  question TEXT NOT NULL,
  notes TEXT,
  model_ref TEXT,
  budget TEXT,
  suggested INTEGER NOT NULL DEFAULT 0,
  conversation_id TEXT,
  node_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS research_questions_project ON research_questions (project_id, parent_id, position);
CREATE TABLE IF NOT EXISTS research_reports (
  project_id TEXT PRIMARY KEY,
  document_id TEXT,
  status TEXT NOT NULL,
  error TEXT,
  model_ref TEXT,
  updated_at TEXT NOT NULL
);
`;

export interface Question {
  id: string;
  projectId: string;
  parentId: string | null;
  position: number;
  question: string;
  notes: string | null;
  modelRef: string | null;
  budget: ResearchLimits | null;
  /** proposed by the model, not yet accepted */
  suggested: boolean;
  conversationId: string | null;
  nodeId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TreeReport {
  projectId: string;
  documentId: string | null;
  status: "writing" | "done" | "error";
  error: string | null;
  modelRef: string | null;
  updatedAt: string;
}

type Row = Record<string, unknown>;
const toQuestion = (r: Row): Question => ({
  id: r.id as string,
  projectId: r.project_id as string,
  parentId: (r.parent_id as string | null) ?? null,
  position: r.position as number,
  question: r.question as string,
  notes: (r.notes as string | null) ?? null,
  modelRef: (r.model_ref as string | null) ?? null,
  budget: r.budget ? (JSON.parse(r.budget as string) as ResearchLimits) : null,
  suggested: !!r.suggested,
  conversationId: (r.conversation_id as string | null) ?? null,
  nodeId: (r.node_id as string | null) ?? null,
  createdAt: r.created_at as string,
  updatedAt: r.updated_at as string,
});

const newId = () => `q_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
const now = () => new Date().toISOString();

export class QuestionTree {
  constructor(private readonly db: DatabaseSync) {
    migrate(db, "research.tree", [SCHEMA]);
  }

  /** A project's questions, parents before children, siblings in order. */
  list(projectId: string): Question[] {
    const all = (this.db.prepare("SELECT * FROM research_questions WHERE project_id = ? ORDER BY position, created_at").all(projectId) as Row[]).map(
      toQuestion,
    );
    const kids = new Map<string | null, Question[]>();
    for (const q of all) kids.set(q.parentId, [...(kids.get(q.parentId) ?? []), q]);
    const out: Question[] = [];
    const walk = (parent: string | null, depth: number) => {
      if (depth > 20) return;
      for (const q of kids.get(parent) ?? []) {
        out.push(q);
        walk(q.id, depth + 1);
      }
    };
    walk(null, 0);
    // a question whose parent is gone shows at the top
    for (const q of all) if (!out.includes(q)) out.push(q);
    return out;
  }

  get(id: string): Question | null {
    const r = this.db.prepare("SELECT * FROM research_questions WHERE id = ?").get(id) as Row | undefined;
    return r ? toQuestion(r) : null;
  }

  /** The questions above one, the top first. */
  path(id: string): Question[] {
    const out: Question[] = [];
    for (let q = this.get(id); q?.parentId && out.length < 20; ) {
      q = this.get(q.parentId);
      if (q) out.unshift(q);
    }
    return out;
  }

  children(projectId: string, parentId: string | null): Question[] {
    return (
      this.db
        .prepare(`SELECT * FROM research_questions WHERE project_id = ? AND parent_id ${parentId ? "= ?" : "IS NULL"} ORDER BY position, created_at`)
        .all(...(parentId ? [projectId, parentId] : [projectId])) as Row[]
    ).map(toQuestion);
  }

  add(projectId: string, o: { question: string; parentId?: string | null; notes?: string | null; suggested?: boolean }): Question {
    const parentId = o.parentId ?? null;
    if (parentId && this.get(parentId)?.projectId !== projectId) throw new Error("no such parent question in this project");
    const last = this.children(projectId, parentId).at(-1);
    const id = newId();
    const t = now();
    this.db
      .prepare(
        "INSERT INTO research_questions (id, project_id, parent_id, position, question, notes, suggested, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(id, projectId, parentId, (last?.position ?? 0) + 1, o.question.trim(), o.notes?.trim() || null, o.suggested ? 1 : 0, t, t);
    return this.get(id)!;
  }

  update(
    id: string,
    patch: { question?: string; notes?: string | null; modelRef?: string | null; budget?: ResearchLimits | null; suggested?: boolean },
  ): Question | null {
    const q = this.get(id);
    if (!q) return null;
    const next = { ...q, ...patch };
    this.db
      .prepare("UPDATE research_questions SET question = ?, notes = ?, model_ref = ?, budget = ?, suggested = ?, updated_at = ? WHERE id = ?")
      .run(
        next.question.trim() || q.question,
        next.notes?.trim() || null,
        next.modelRef || null,
        next.budget && Object.keys(next.budget).length ? JSON.stringify(next.budget) : null,
        next.suggested ? 1 : 0,
        now(),
        id,
      );
    return this.get(id);
  }

  /**
   * Move a question: up or down among its siblings, in (under the sibling before it) or out (after
   * its parent, among the parent's siblings).
   */
  move(id: string, dir: "up" | "down" | "in" | "out"): Question | null {
    const q = this.get(id);
    if (!q) return null;
    const sibs = this.children(q.projectId, q.parentId);
    const i = sibs.findIndex((s) => s.id === id);
    const set = (parentId: string | null, position: number) =>
      this.db.prepare("UPDATE research_questions SET parent_id = ?, position = ?, updated_at = ? WHERE id = ?").run(parentId, position, now(), id);
    if (dir === "up" && i > 0) {
      const before = sibs[i - 1]!;
      set(q.parentId, sibs[i - 2] ? (sibs[i - 2]!.position + before.position) / 2 : before.position - 1);
    } else if (dir === "down" && i < sibs.length - 1) {
      const after = sibs[i + 1]!;
      set(q.parentId, sibs[i + 2] ? (after.position + sibs[i + 2]!.position) / 2 : after.position + 1);
    } else if (dir === "in" && i > 0) {
      const parent = sibs[i - 1]!;
      set(parent.id, (this.children(q.projectId, parent.id).at(-1)?.position ?? 0) + 1);
    } else if (dir === "out" && q.parentId) {
      const parent = this.get(q.parentId)!;
      const up = this.children(q.projectId, parent.parentId);
      const j = up.findIndex((s) => s.id === parent.id);
      set(parent.parentId, up[j + 1] ? (parent.position + up[j + 1]!.position) / 2 : parent.position + 1);
    }
    return this.get(id);
  }

  /** Delete a question and everything under it. */
  remove(id: string): number {
    const ids = [id];
    for (let k = 0; k < ids.length; k++)
      for (const r of this.db.prepare("SELECT id FROM research_questions WHERE parent_id = ?").all(ids[k]!) as Array<{ id: string }>) ids.push(r.id);
    for (const x of ids) this.db.prepare("DELETE FROM research_questions WHERE id = ?").run(x);
    return ids.length;
  }

  /** The research chat that answers a question (its latest run). */
  setRun(id: string, conversationId: string, nodeId: string): Question | null {
    this.db
      .prepare("UPDATE research_questions SET conversation_id = ?, node_id = ?, suggested = 0, updated_at = ? WHERE id = ?")
      .run(conversationId, nodeId, now(), id);
    return this.get(id);
  }

  report(projectId: string): TreeReport | null {
    const r = this.db.prepare("SELECT * FROM research_reports WHERE project_id = ?").get(projectId) as Row | undefined;
    return r
      ? {
          projectId,
          documentId: (r.document_id as string | null) ?? null,
          status: r.status as TreeReport["status"],
          error: (r.error as string | null) ?? null,
          modelRef: (r.model_ref as string | null) ?? null,
          updatedAt: r.updated_at as string,
        }
      : null;
  }

  setReport(projectId: string, patch: Partial<Omit<TreeReport, "projectId" | "updatedAt">>): TreeReport {
    const prev = this.report(projectId);
    const next = { documentId: null, status: "writing" as const, error: null, modelRef: null, ...prev, ...patch };
    this.db
      .prepare("INSERT OR REPLACE INTO research_reports (project_id, document_id, status, error, model_ref, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(projectId, next.documentId, next.status, next.error, next.modelRef, now());
    return this.report(projectId)!;
  }
}

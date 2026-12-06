// What a project made from a template keeps (ROAD.md M27): its setup, the steps' progress, the
// documents' types, and the checklist's answers with every attempt.
import type { DatabaseSync } from "node:sqlite";
import type { Attempt, Confidence, Status } from "./checklist.ts";
import type { Level } from "./template.ts";
import { migrate } from "@myllama/extension-api/migrate";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tmpl_projects (
  project_id TEXT PRIMARY KEY,
  template_id TEXT NOT NULL,
  target TEXT NOT NULL,
  folder TEXT NOT NULL,
  model_ref TEXT NOT NULL,
  steps TEXT NOT NULL,
  report_doc TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tmpl_documents (
  project_id TEXT NOT NULL,
  file_id INTEGER NOT NULL,
  rel TEXT NOT NULL,
  type TEXT NOT NULL,
  summary TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, file_id)
);
CREATE TABLE IF NOT EXISTS tmpl_checklist (
  project_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  status TEXT,
  finding TEXT,
  confidence TEXT,
  level TEXT,
  good INTEGER NOT NULL DEFAULT 0,
  attempts TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, item_id)
);
`;

export const STEPS = ["index", "classify", "graph", "checklist", "questions", "report"] as const;
export type StepId = (typeof STEPS)[number];

export interface StepState {
  status: "pending" | "running" | "done" | "error" | "skipped" | "stopped";
  note: string | null;
  done: number;
  total: number;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface Setup {
  projectId: string;
  templateId: string;
  /** the company the due diligence is about */
  target: string;
  /** the deal-room folder, a library root */
  folder: string;
  modelRef: string;
  steps: Record<StepId, StepState>;
  reportDoc: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentRow {
  fileId: number;
  rel: string;
  type: string;
  summary: string | null;
}

export interface ChecklistRow {
  itemId: string;
  status: Status | null;
  finding: string | null;
  confidence: Confidence | null;
  level: Level | null;
  good: boolean;
  attempts: Attempt[];
  updatedAt: string;
}

const now = () => new Date().toISOString();
const freshSteps = (): Record<StepId, StepState> =>
  Object.fromEntries(STEPS.map((s) => [s, { status: "pending", note: null, done: 0, total: 0, startedAt: null, finishedAt: null }])) as Record<
    StepId,
    StepState
  >;

type Row = Record<string, unknown>;

export class TemplateStore {
  constructor(private readonly db: DatabaseSync) {
    migrate(db, "templates.store", [SCHEMA]);
  }

  setup(projectId: string): Setup | null {
    const r = this.db.prepare("SELECT * FROM tmpl_projects WHERE project_id = ?").get(projectId) as Row | undefined;
    return r
      ? {
          projectId,
          templateId: r.template_id as string,
          target: r.target as string,
          folder: r.folder as string,
          modelRef: r.model_ref as string,
          steps: { ...freshSteps(), ...(JSON.parse(r.steps as string) as Record<StepId, StepState>) },
          reportDoc: (r.report_doc as string | null) ?? null,
          createdAt: r.created_at as string,
          updatedAt: r.updated_at as string,
        }
      : null;
  }

  create(o: { projectId: string; templateId: string; target: string; folder: string; modelRef: string }): Setup {
    const t = now();
    this.db
      .prepare(
        "INSERT OR REPLACE INTO tmpl_projects (project_id, template_id, target, folder, model_ref, steps, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(o.projectId, o.templateId, o.target, o.folder, o.modelRef, JSON.stringify(freshSteps()), t, t);
    return this.setup(o.projectId)!;
  }

  update(projectId: string, patch: Partial<Pick<Setup, "target" | "modelRef" | "reportDoc">>): Setup | null {
    const s = this.setup(projectId);
    if (!s) return null;
    const n = { ...s, ...patch };
    this.db
      .prepare("UPDATE tmpl_projects SET target = ?, model_ref = ?, report_doc = ?, updated_at = ? WHERE project_id = ?")
      .run(n.target, n.modelRef, n.reportDoc, now(), projectId);
    return this.setup(projectId);
  }

  step(projectId: string, id: StepId, patch: Partial<StepState>): void {
    const s = this.setup(projectId);
    if (!s) return;
    const steps = { ...s.steps, [id]: { ...s.steps[id], ...patch } };
    this.db.prepare("UPDATE tmpl_projects SET steps = ?, updated_at = ? WHERE project_id = ?").run(JSON.stringify(steps), now(), projectId);
  }

  documents(projectId: string): DocumentRow[] {
    return (this.db.prepare("SELECT file_id, rel, type, summary FROM tmpl_documents WHERE project_id = ? ORDER BY type, rel").all(projectId) as Row[]).map(
      (r) => ({
        fileId: r.file_id as number,
        rel: r.rel as string,
        type: r.type as string,
        summary: (r.summary as string | null) ?? null,
      }),
    );
  }

  setDocument(projectId: string, d: DocumentRow): void {
    this.db
      .prepare("INSERT OR REPLACE INTO tmpl_documents (project_id, file_id, rel, type, summary, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(projectId, d.fileId, d.rel, d.type, d.summary, now());
  }

  checklist(projectId: string): ChecklistRow[] {
    return (this.db.prepare("SELECT * FROM tmpl_checklist WHERE project_id = ?").all(projectId) as Row[]).map((r) => ({
      itemId: r.item_id as string,
      status: (r.status as Status | null) ?? null,
      finding: (r.finding as string | null) ?? null,
      confidence: (r.confidence as Confidence | null) ?? null,
      level: (r.level as Level | null) ?? null,
      good: !!r.good,
      attempts: JSON.parse(r.attempts as string) as Attempt[],
      updatedAt: r.updated_at as string,
    }));
  }

  setItem(projectId: string, itemId: string, attempts: Attempt[], kept: Attempt | null): void {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO tmpl_checklist (project_id, item_id, status, finding, confidence, level, good, attempts, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        projectId,
        itemId,
        kept?.verdict?.status ?? null,
        kept?.verdict?.finding ?? null,
        kept?.verdict?.confidence ?? null,
        kept?.level ?? null,
        kept?.good ? 1 : 0,
        JSON.stringify(attempts),
        now(),
      );
  }

  clearItem(projectId: string, itemId: string): void {
    this.db.prepare("DELETE FROM tmpl_checklist WHERE project_id = ? AND item_id = ?").run(projectId, itemId);
  }
}

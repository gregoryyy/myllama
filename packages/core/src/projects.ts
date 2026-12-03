// Projects and their documents (DESIGN.md §3.3, §12.3).
import type { Effort, RetrievalMode } from "./chat.ts";

// ---------- projects (DESIGN.md §3.3) ----------

export interface ProjectSummary {
  /** folder name under ~/.myllama/projects */
  id: string;
  name: string;
  description?: string;
  /** "assistant": a personal assistant (M45), listed in the sidebar's Assistants section */
  kind?: "assistant";
}

export interface PromptModuleInfo {
  /** file name in prompts/ */
  file: string;
  title: string;
  enabled: boolean;
  /** only for these model refs (globs allowed: "ollama:*") */
  when?: string[];
  /** estimated tokens of the rendered body */
  tokens: number;
  /** frontmatter problem, if any */
  error?: string;
}

export interface ProjectDetail extends ProjectSummary {
  /** path relative to the myllama home, e.g. "projects/thesis" */
  path: string;
  defaults: { model?: string; effort?: Effort };
  /** estimated tokens of the project's AGENTS.md */
  agentsTokens: number;
  modules: PromptModuleInfo[];
  /** new chats in this project pseudonymize names for non-local models */
  pseudonymize?: boolean;
  /** new chats in this project mask identifiers for non-local models */
  mask?: boolean;
  /** new chats in this project search the library */
  library?: boolean;
  /** skills turned off or on in this project, over the global switches (M32) */
  skills?: { off: string[]; on: string[] };
  /** …only in these library folders (absolute paths, M31) */
  libraryFolders?: string[];
  /** what summaries of this project's chats must keep, how long they may be, which model writes them */
  summary?: SummaryPrefs;
  /** how this project's chats get their documents, and how many tokens a turn may pull */
  retrieval?: { mode: RetrievalMode; budget: number };
  /** other projects whose memory and knowledge graph this project's chats also see, read-only (M45) */
  reads?: string[];
  /** the personal assistant (M45): strict answers from the project's facts, local models unless online is allowed (then masked) */
  assistant?: AssistantSettings;
  /** project.yaml problem; the last readable values are shown */
  error?: string;
}

/** A project in assistant mode (M45). */
export interface AssistantSettings {
  on: boolean;
  /** online models may answer (always masked); off: local models only */
  online: boolean;
}

export interface ProjectPatch {
  name?: string;
  description?: string;
  defaults?: { model?: string | null; effort?: Effort | null };
  /** new module order and enable flags (all modules) */
  modules?: Array<{ file: string; enabled: boolean }>;
  pseudonymize?: boolean | null;
  mask?: boolean | null;
  library?: boolean | null;
  skills?: { off: string[]; on: string[] } | null;
  libraryFolders?: string[] | null;
  summary?: { keep?: string | null; maxWords?: number | null; model?: string | null } | null;
  retrieval?: { mode?: RetrievalMode; budget?: number } | null;
  reads?: string[] | null;
  assistant?: AssistantSettings | null;
}

/** Summary preferences (project.yaml `summary:`). */
export interface SummaryPrefs {
  /** what a summary must keep, in words ("decisions, amounts, deadlines, open questions") */
  keep?: string;
  /** at most this many words */
  maxWords?: number;
  /** the model that writes it (provider:model) */
  model?: string;
}

// ---------- project documents (DESIGN.md §12.3) ----------

/** pinned: in every turn; manual: only when @-mentioned; indexed: searched with the library (M31); off: never sent. */
export type DocContextMode = "pinned" | "manual" | "indexed" | "off";

export interface ProjectDoc {
  /** file name in the project's docs/ folder */
  file: string;
  title: string;
  /** markdown, text, csv, json, code… */
  kind: string;
  size: number;
  tokens: number;
  context: DocContextMode;
  updatedAt: string;
  /** conversation it was saved from */
  source?: string;
  /** canvas document it came from */
  documentId?: string;
}

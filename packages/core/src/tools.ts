// Tools (DESIGN.md §10).

// ---------- tools (DESIGN.md §10) ----------

export type ToolPolicy = "auto" | "ask" | "deny";

export interface ToolInfo {
  name: string;
  title: string;
  description: string;
  policy: ToolPolicy;
  /** why it can't be used right now (e.g. no search provider) */
  unavailable?: string;
}

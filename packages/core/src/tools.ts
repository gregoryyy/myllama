// Tools (DESIGN.md §8).

// ---------- tools (DESIGN.md §8) ----------

export type ToolPolicy = "auto" | "ask" | "deny";

export interface ToolInfo {
  name: string;
  title: string;
  description: string;
  policy: ToolPolicy;
  /** why it can't be used right now (e.g. no search provider) */
  unavailable?: string;
}

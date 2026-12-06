// The records agent memory keeps (store.ts) and what a memory backend works with (backend.ts):
// in a file of their own, so the store and the backend interface don't import each other.

export type Scope = "user" | "project" | "chat";
export type ItemKind = "fact" | "preference" | "profile" | "episode" | "lesson" | "procedure" | "decision";
export type Source = "user_said" | "model_inferred" | "reflection" | "imported";
export type AttrType = "text" | "number" | "date" | "money";
export const ITEM_KINDS: ItemKind[] = ["fact", "preference", "profile", "episode", "lesson", "procedure", "decision"];
export const SEED_RELATIONS = ["is_a", "part_of", "works_on", "owns", "prefers", "decided", "because", "about", "depends_on", "contradicts", "same_as"];

/** Which chat a call comes from: decides what it can see and where a write lands. */
export interface Where {
  projectId: string | null;
  conversationId: string | null;
  /** projects its project reads (M45): their records are seen, never changed */
  reads?: string[];
}

export interface Entity {
  id: string;
  scope: Scope;
  type: string;
  name: string;
  summary: string | null;
  aliases: string[];
}
export interface Item {
  id: string;
  scope: Scope;
  kind: ItemKind;
  text: string;
  status: "probation" | "active" | "superseded" | "archived";
  importance: number;
  confidence: number;
  source: Source;
  createdAt: string;
  validFrom: string | null;
  validTo: string | null;
  supersededBy: string | null;
}
export interface Edge {
  id: string;
  src: string;
  rel: string;
  dst: string;
  srcName: string;
  dstName: string;
  validFrom: string;
  validTo: string | null;
}
export interface Attr {
  entityId: string;
  entity: string;
  key: string;
  value: string;
  type: AttrType;
  validFrom: string;
  validTo: string | null;
}

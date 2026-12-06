// The seam between agent memory's tools, card and routes and whatever keeps the memory. The SQLite
// store (store.ts) is the built-in backend; a library (Mem0, Graphiti/Zep, Oracle Agent Memory, a
// FalkorDB graph…) can be another one: implement this, return it from `createBackend`, and the tools,
// the per-turn card and the page work unchanged. Optional parts (`query`, `relate`, `setAttr`) are
// for backends with a graph; without them those tools aren't offered.
import type { Attr, Edge, Entity, Item, ItemKind, Source, Where } from "./types.ts";

export type { Attr, Edge, Entity, Item, ItemKind, Source, Where };

export interface CardOut {
  text: string;
  items: Array<{ label: string; tokens: number }>;
}

export interface MemoryBackend {
  /** a name for Settings and the log ("sqlite", "mem0"…) */
  readonly name: string;
  /** write: an item (fact, preference, decision…), linked to the entities it is about */
  memorize(
    a: {
      text: string;
      kind?: unknown;
      about?: string[];
      scope?: unknown;
      importance?: unknown;
      source?: Source;
      validFrom?: unknown;
      replaces?: string | null;
      quote?: string | null;
      nodeId?: string | null;
    },
    w: Where,
  ): { item: Item; added: boolean; about: Entity[] };
  /** read: text search over what a chat can see */
  recall(
    query: string,
    w: Where,
    opts?: { kind?: unknown; limit?: number; asOf?: string | null },
  ): { items: Array<Item & { score: number }>; entities: Entity[] };
  /** read: what goes into a turn's context, within a token budget (null: nothing fits or matches) */
  card(query: string | null | undefined, w: Where, budget?: number, opts?: { preview?: boolean }): CardOut | null;
  /** manage: archive a record; returns its name, or null when there was nothing to forget */
  forget(id: string, w: Where, why?: string, cascade?: boolean): string | null;

  /** graph (optional): connect two things, one value at a time when `single` */
  relate?(
    a: {
      src: string;
      rel: string;
      dst: string;
      single?: boolean;
      validFrom?: unknown;
      scope?: unknown;
      srcType?: string;
      dstType?: string;
      source?: Source;
      quote?: string | null;
    },
    w: Where,
  ): { edge: Edge; added: boolean; closed: number };
  /** graph (optional): a typed attribute on an entity, versioned */
  setAttr?(
    a: {
      entity: string;
      key: string;
      value: string;
      type?: Attr["type"];
      entityType?: string;
      validFrom?: unknown;
      scope?: unknown;
      source?: Source;
      quote?: string | null;
    },
    w: Where,
  ): { attr: Attr; previous: string | null };
  /** graph (optional): a structured question — by entity, type, relation or attribute, as of a time */
  query?(
    a: { entity?: string; type?: string; rel?: string; target?: string; attr?: string; op?: string; value?: string; asOf?: unknown; limit?: number },
    w: Where,
  ): { kind: string; rows: unknown[]; text: string };

  /** read (optional): these items were given to the model, so they count as used (they fade slower, M41) */
  used?(ids: string[]): void;

  /** for the page (optional) */
  overview?(w: Where | null, limit?: number): unknown;
  evidenceOf?(recordId: string): unknown[];
}

// Forgetting and export (ROAD.md M41).
// - Decay: an item counts for its importance, halved every half-life since it was last used; each use
//   (on the card, or found by query_memory) doubles the half-life. A daily sweep archives items that
//   have faded below a floor; profile facts and preferences never fade. Archived items can be restored.
// - Deleting a chat removes for good what only it supported: its evidence goes, then every record left
//   without evidence (items, relations, attributes, entities nothing else touches), what rests on those
//   (a lesson `because` of episodes that are all gone), its suggestions and its log lines. Messages a
//   branch still shows stay evidence, moved to that branch. An item a removed one had superseded is
//   current again.
// - Export: everything as JSON, and what is current as JSON-LD (schema.org and PROV terms).
import type { DatabaseSync } from "node:sqlite";
import { halfLife, type AgentMemory, type ItemKind, type Where } from "./store.ts";

/** below this an unused item is archived by the sweep */
export const FLOOR = 0.1;
/** kinds that never fade: who the user is and what they like */
export const LASTING: ItemKind[] = ["profile", "preference"];
const DAY = 86_400_000;

type Row = Record<string, unknown>;

/**
 * How much an item still counts (0–1): a base from its importance (0.2 at 0, 1 at 10), halved every
 * half-life since its last use. With importance 5 and no use it falls below the floor after ~78 days.
 */
export function strength(i: { importance: number; uses: number; lastUse: string }, nowMs: number): number {
  const days = Math.max(0, (nowMs - Date.parse(i.lastUse)) / DAY);
  return (0.2 + (0.8 * Math.min(10, Math.max(0, i.importance))) / 10) * 2 ** (-days / halfLife(i.uses));
}

export interface Removed {
  items: number;
  entities: number;
  relations: number;
  attributes: number;
  suggestions: number;
  restored: number;
}

export class Forgetting {
  constructor(
    private readonly db: DatabaseSync,
    private readonly mem: AgentMemory,
    private readonly onChange?: () => void,
  ) {}

  // ---------- decay

  /** Archive what has faded. Returns the ids archived. */
  decay(nowMs = Date.now()): string[] {
    const rows = this.db
      .prepare(
        `SELECT id, importance, uses, last_access, created_at FROM amem_item WHERE status IN ('active', 'probation') AND kind NOT IN (${LASTING.map(() => "?").join(", ")})`,
      )
      .all(...LASTING) as Row[];
    const faded = rows.filter(
      (r) =>
        strength({ importance: r.importance as number, uses: r.uses as number, lastUse: (r.last_access as string | null) ?? (r.created_at as string) }, nowMs) <
        FLOOR,
    );
    const w: Where = { projectId: null, conversationId: null };
    return faded.map((r) => r.id as string).filter((id) => this.mem.forget(id, w, "faded", false));
  }

  /** Archived items, newest first (for the page, where they can be restored). */
  archived(limit = 200): Array<{ id: string; kind: string; text: string; archivedAt: string | null; why: string | null }> {
    const rows = this.db.prepare("SELECT id, kind, text, valid_to FROM amem_item WHERE status = 'archived' ORDER BY valid_to DESC LIMIT ?").all(limit) as Row[];
    const why = this.db.prepare("SELECT detail FROM amem_log WHERE op = 'forget' AND record_id = ? ORDER BY at DESC LIMIT 1");
    return rows.map((r) => {
      const d = why.get(r.id as string) as Row | undefined;
      const reason = d?.detail ? ((JSON.parse(d.detail as string) as { why?: string }).why ?? null) : null;
      return { id: r.id as string, kind: r.kind as string, text: r.text as string, archivedAt: (r.valid_to as string | null) ?? null, why: reason };
    });
  }

  // ---------- deleting a chat

  /**
   * Remove what only a deleted chat supported. `kept`: its messages a living branch still shows
   * (node id → that branch), whose evidence moves to the branch instead of going.
   */
  forgetChat(conversationId: string, kept: Map<string, string> = new Map()): Removed {
    const out: Removed = { items: 0, entities: 0, relations: 0, attributes: 0, suggestions: 0, restored: 0 };
    this.db.exec("BEGIN");
    try {
      const touched = this.dropEvidence(conversationId, kept);
      const gone = this.unsupported(conversationId, touched);
      out.restored = this.reinstate(gone);
      Object.assign(out, this.purge(gone));
      if (this.table("amem_proposal")) out.suggestions = this.dropSuggestions(conversationId, gone);
      if (this.table("amem_episode")) this.db.prepare("DELETE FROM amem_episode WHERE conversation_id = ?").run(conversationId);
      this.db.prepare("DELETE FROM amem_log WHERE conversation_id = ?").run(conversationId);
      this.db
        .prepare("INSERT INTO amem_log (at, op, record_id, conversation_id, detail) VALUES (?, 'forget_chat', NULL, NULL, ?)")
        .run(new Date().toISOString(), JSON.stringify(out));
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    this.onChange?.();
    return out;
  }

  /** Chats memory still points to that are gone (deleted while this extension was off, or before M41). */
  orphans(exists: (conversationId: string) => boolean): string[] {
    const from = ["amem_evidence", "amem_item", "amem_proposal", "amem_episode"].filter((t) => this.table(t));
    const ids = this.db.prepare(from.map((t) => `SELECT conversation_id AS c FROM ${t} WHERE conversation_id IS NOT NULL`).join(" UNION ")).all() as Array<{
      c: string;
    }>;
    return ids.map((r) => r.c).filter((c) => !exists(c));
  }

  private table(name: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  }

  /** The chat's evidence goes (or moves to a branch that still shows the message); returns the records it touched. */
  private dropEvidence(cid: string, kept: Map<string, string>): Set<string> {
    const rows = this.db.prepare("SELECT rowid AS r, record_id, node_id FROM amem_evidence WHERE conversation_id = ?").all(cid) as Row[];
    const move = this.db.prepare("UPDATE amem_evidence SET conversation_id = ? WHERE rowid = ?");
    for (const r of rows) {
      const to = r.node_id ? kept.get(r.node_id as string) : undefined;
      if (to) move.run(to, r.r as number);
    }
    this.db.prepare("DELETE FROM amem_evidence WHERE conversation_id = ?").run(cid);
    return new Set(rows.map((r) => r.record_id as string));
  }

  /** The records that lose all support: the chat's own, those left without evidence, and what rests only on them. */
  private unsupported(cid: string, touched: Set<string>): Set<string> {
    const has = this.db.prepare("SELECT 1 FROM amem_evidence WHERE record_id = ? LIMIT 1");
    const leans = this.db.prepare("SELECT dst FROM amem_edge WHERE rel = 'because' AND src = ?");
    const link = this.db.prepare("SELECT 1 FROM amem_edge WHERE id = ? AND rel IN ('about', 'because')");
    const gone = new Set<string>(
      (this.db.prepare("SELECT id FROM amem_item WHERE scope = 'chat' AND conversation_id = ?").all(cid) as Row[]).map((r) => r.id as string),
    );
    for (const id of touched) {
      if (has.get(id)) continue;
      // an item drawn from episodes is supported by them, not by the chat it was suggested in
      if (id.startsWith("i_") && (leans.all(id) as Row[]).length) continue;
      // a link between two records (about, because) goes with its ends, not with a chat
      if (id.startsWith("r_") && link.get(id)) continue;
      if (id.startsWith("i_") || id.startsWith("r_")) gone.add(id);
    }
    // lessons and decisions whose episodes are all gone; relations with a removed end; attributes and entities left bare
    for (let grew = true; grew; ) {
      grew = false;
      const leaning = this.db.prepare("SELECT DISTINCT src FROM amem_edge WHERE rel = 'because'").all() as Row[];
      for (const { src } of leaning as Array<{ src: string }>) {
        if (gone.has(src)) continue;
        const on = (leans.all(src) as Row[]).map((r) => r.dst as string);
        if (on.every((d) => gone.has(d) || !this.exists(d))) {
          gone.add(src);
          grew = true;
        }
      }
    }
    for (const r of this.db.prepare("SELECT id, src, dst FROM amem_edge").all() as Row[])
      if (gone.has(r.src as string) || gone.has(r.dst as string)) gone.add(r.id as string);
    for (const id of touched) {
      if (has.get(id)) continue;
      if (id.includes("#")) gone.add(id);
      else if (id.startsWith("e_") && this.bare(id, gone)) gone.add(id);
    }
    return gone;
  }

  private exists(id: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM amem_item WHERE id = ?").get(id);
  }

  /** An entity nothing that stays refers to: no relation to a record that stays, no attribute with evidence. */
  private bare(id: string, gone: Set<string>): boolean {
    const edges = this.db.prepare("SELECT id FROM amem_edge WHERE src = ? OR dst = ?").all(id, id) as Row[];
    if (edges.some((e) => !gone.has(e.id as string))) return false;
    const keys = this.db.prepare("SELECT DISTINCT key FROM amem_attr WHERE entity_id = ?").all(id) as Row[];
    return keys.every(
      (k) => gone.has(`${id}#${k.key as string}`) || !this.db.prepare("SELECT 1 FROM amem_evidence WHERE record_id = ?").get(`${id}#${k.key as string}`),
    );
  }

  /** Items a removed one had superseded are current again. */
  private reinstate(gone: Set<string>): number {
    let n = 0;
    const w: Where = { projectId: null, conversationId: null };
    for (const r of this.db.prepare("SELECT id, superseded_by FROM amem_item WHERE status = 'superseded'").all() as Row[]) {
      if (gone.has(r.superseded_by as string) && !gone.has(r.id as string) && this.mem.restore(r.id as string, w)) n++;
    }
    return n;
  }

  /** Delete the records for good, with their search entries, aliases, links and log lines. */
  private purge(gone: Set<string>): Omit<Removed, "suggestions" | "restored"> {
    const out = { items: 0, entities: 0, relations: 0, attributes: 0 };
    const del = (sql: string, ...args: string[]) => Number(this.db.prepare(sql).run(...args).changes);
    for (const id of gone) {
      if (id.includes("#")) {
        const [e, key] = id.split("#") as [string, string];
        out.attributes += del("DELETE FROM amem_attr WHERE entity_id = ? AND key = ?", e, key);
      } else if (id.startsWith("i_")) out.items += del("DELETE FROM amem_item WHERE id = ?", id);
      else if (id.startsWith("r_")) out.relations += del("DELETE FROM amem_edge WHERE id = ?", id);
      else if (id.startsWith("e_")) {
        out.entities += del("DELETE FROM amem_entity WHERE id = ?", id);
        del("DELETE FROM amem_alias WHERE entity_id = ?", id);
        out.attributes += del("DELETE FROM amem_attr WHERE entity_id = ?", id);
        del("DELETE FROM amem_evidence WHERE record_id LIKE ?", `${id}#%`);
      }
      del("DELETE FROM amem_fts WHERE rid = ?", id);
      del("DELETE FROM amem_evidence WHERE record_id = ?", id);
      del("DELETE FROM amem_log WHERE record_id = ?", id);
    }
    return out;
  }

  /** The chat's suggestions go (a reflection's stays while an episode it cites does), and those set against a removed record. */
  private dropSuggestions(cid: string, gone: Set<string>): number {
    let n = 0;
    const del = this.db.prepare("DELETE FROM amem_proposal WHERE id = ?");
    for (const p of this.db
      .prepare("SELECT id, source, data, against, conversation_id FROM amem_proposal WHERE conversation_id = ? OR against IS NOT NULL")
      .all(cid) as Row[]) {
      const mine = p.conversation_id === cid;
      const because = ((JSON.parse(p.data as string) as { because?: string[] }).because ?? []).filter((b) => !gone.has(b) && this.exists(b));
      const drop = (mine && (p.source !== "reflection" || !because.length)) || (p.against != null && gone.has(p.against as string));
      if (drop) n += Number(del.run(p.id as string).changes);
    }
    return n;
  }

  // ---------- export

  /** Everything the store holds, archived and superseded included, with evidence: for a backup or another tool. */
  toJson(): Record<string, unknown> {
    const all = (sql: string) => (this.db.prepare(sql).all() as Row[]).map(camel);
    const aliases = new Map<string, string[]>();
    for (const a of this.db.prepare("SELECT entity_id, alias FROM amem_alias").all() as Row[])
      aliases.set(a.entity_id as string, [...(aliases.get(a.entity_id as string) ?? []), a.alias as string]);
    return {
      format: "myllama-agent-memory",
      version: 1,
      exportedAt: new Date().toISOString(),
      entities: all("SELECT * FROM amem_entity ORDER BY created_at").map((e) => ({ ...e, aliases: aliases.get(e.id as string) ?? [] })),
      items: all("SELECT * FROM amem_item ORDER BY created_at"),
      relations: all("SELECT * FROM amem_edge ORDER BY created_at"),
      attributes: all("SELECT * FROM amem_attr ORDER BY created_at"),
      evidence: all("SELECT * FROM amem_evidence ORDER BY at"),
    };
  }

  /**
   * What is current, as JSON-LD: entities (schema:name, alternateName, description) with their relations
   * and attributes as `m:` properties; items (schema:text, about, dates) derived from their chats (prov).
   */
  toJsonLd(): Record<string, unknown> {
    const nodes = new Map<string, Record<string, unknown>>();
    const add = (n: Record<string, unknown>, key: string, v: unknown) => {
      const had = n[key];
      n[key] = had === undefined ? v : Array.isArray(had) ? [...had, v] : [had, v];
    };
    for (const e of this.db.prepare("SELECT * FROM amem_entity WHERE status = 'active'").all() as Row[]) {
      const n: Record<string, unknown> = { "@id": `mem:${e.id as string}`, "@type": `m:${typeName(e.type as string)}`, name: e.name, "m:scope": e.scope };
      if (e.summary) n.description = e.summary;
      const al = (this.db.prepare("SELECT alias FROM amem_alias WHERE entity_id = ?").all(e.id as string) as Row[])
        .map((a) => a.alias as string)
        .filter((a) => a !== String(e.name).toLowerCase());
      if (al.length) n.alternateName = al;
      if (e.project_id) n["m:project"] = e.project_id;
      nodes.set(e.id as string, n);
    }
    for (const i of this.db.prepare("SELECT * FROM amem_item WHERE status IN ('active', 'probation')").all() as Row[]) {
      const n: Record<string, unknown> = {
        "@id": `mem:${i.id as string}`,
        "@type": `m:${typeName(i.kind as string)}`,
        text: i.text,
        "m:scope": i.scope,
        "m:importance": i.importance,
        "m:source": i.source,
        dateCreated: i.created_at,
      };
      if (i.valid_from) n.validFrom = i.valid_from;
      if (i.project_id) n["m:project"] = i.project_id;
      const chats = [
        ...new Set(
          (this.db.prepare("SELECT conversation_id FROM amem_evidence WHERE record_id = ? AND conversation_id IS NOT NULL").all(i.id as string) as Row[]).map(
            (r) => `chat:${r.conversation_id as string}`,
          ),
        ),
      ];
      if (chats.length) n.wasDerivedFrom = chats;
      nodes.set(i.id as string, n);
    }
    for (const r of this.db.prepare("SELECT src, rel, dst FROM amem_edge WHERE valid_to IS NULL ORDER BY created_at").all() as Row[]) {
      const src = nodes.get(r.src as string);
      if (!src || !nodes.has(r.dst as string)) continue;
      add(src, r.rel === "about" ? "about" : `m:${r.rel as string}`, { "@id": `mem:${r.dst as string}` });
    }
    for (const a of this.db.prepare("SELECT entity_id, key, value, type, num FROM amem_attr WHERE valid_to IS NULL").all() as Row[]) {
      const n = nodes.get(a.entity_id as string);
      if (!n) continue;
      const v = a.type === "number" && a.num != null ? a.num : a.type === "date" ? { "@value": a.value, "@type": "xsd:date" } : a.value;
      add(n, `m:${a.key as string}`, v);
    }
    return {
      "@context": {
        schema: "https://schema.org/",
        prov: "http://www.w3.org/ns/prov#",
        xsd: "http://www.w3.org/2001/XMLSchema#",
        m: "urn:myllama:memory:vocab#",
        mem: "urn:myllama:memory:",
        chat: "urn:myllama:chat:",
        name: "schema:name",
        alternateName: "schema:alternateName",
        description: "schema:description",
        text: "schema:text",
        about: { "@id": "schema:about", "@type": "@id" },
        dateCreated: { "@id": "schema:dateCreated", "@type": "xsd:dateTime" },
        validFrom: { "@id": "schema:validFrom", "@type": "xsd:dateTime" },
        wasDerivedFrom: { "@id": "prov:wasDerivedFrom", "@type": "@id" },
      },
      "@graph": [...nodes.values()],
    };
  }
}

const camel = (r: Row): Row => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()), v]));
/** "work_project" → "WorkProject": a class name in the vocabulary */
const typeName = (t: string) => t.replace(/(^|_)([a-z0-9])/g, (_, __, c: string) => c.toUpperCase()) || "Thing";

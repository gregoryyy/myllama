// Obsidian vaults and the knowledge graph (ROAD.md M16). A library folder with an `.obsidian` folder
// in it is a vault. Its notes become entities and its [[links]], tags, aliases and typed properties
// relations, read without a model. Back the other way, the graph can propose notes for entities into a
// folder of the vault: each is shown as a diff and written only when approved, and only notes myllama
// wrote itself (front matter `myllama: knowledge-graph`) are ever changed.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { LibraryFileInfo } from "@myllama/core";
import type { ExtensionContext } from "@myllama/extension-api/server";
import { places } from "./outputs.ts";
import type { Entity, GraphStore } from "./store.ts";

/** The mark in a note's front matter that says myllama wrote it (and may update it). */
export const MANAGED = "myllama: knowledge-graph";

export interface Vault {
  root: string;
  name: string;
  notes: number;
}

/** The library's folders that are Obsidian vaults, with how many of their notes are indexed. */
export function vaults(library: ExtensionContext["library"]): Vault[] {
  const by = new Map<string, number>();
  for (const f of library.files({ status: "indexed", limit: 20000 })) if (f.rel.toLowerCase().endsWith(".md")) by.set(f.root, (by.get(f.root) ?? 0) + 1);
  return [...by]
    .filter(([root]) => existsSync(join(root, ".obsidian")))
    .map(([root, notes]) => ({ root, name: basename(root), notes }));
}

/** A note's front matter: `key: value`, `key: [a, b]` and `key:` followed by `- item` lines. */
export function frontMatter(text: string): { data: Record<string, string[]>; end: number } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\s*(\r?\n|$)/.exec(text);
  if (!m) return { data: {}, end: 0 };
  const data: Record<string, string[]> = {};
  let key: string | null = null;
  const clean = (v: string) => v.trim().replace(/^["']|["']$/g, "");
  for (const line of m[1]!.split(/\r?\n/)) {
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item && key) {
      data[key]!.push(clean(item[1]!));
      continue;
    }
    const kv = /^([\w-]+):\s*(.*)$/.exec(line);
    if (!kv) continue;
    key = kv[1]!.toLowerCase();
    const v = kv[2]!.trim();
    data[key] = !v
      ? []
      : v.startsWith("[") && v.endsWith("]") && !v.startsWith("[[")
        ? v
            .slice(1, -1)
            .split(",")
            .map(clean)
            .filter(Boolean)
        : [clean(v)];
  }
  return { data, end: m[0].length };
}

const LINK = /\[\[([^\]|#^\n]+)(?:[#^][^\]|\n]*)?(?:\|([^\]\n]+))?\]\]/g;
const TAG = /(^|[\s(])#([\p{L}\p{N}_][\p{L}\p{N}_/-]*)/gu;
const FIELD = /^([\w][\w -]{0,40})::\s*(.+)$/gm;

/** The front-matter property a position is under (its nearest `key:` line above). */
function fmKey(text: string, at: number): string {
  const lines = text.slice(0, at).split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^([\w-]+):/.exec(lines[i]!);
    if (m) return m[1]!.toLowerCase();
  }
  return "links_to";
}

/** "notes/Hybrid search.md" → "Hybrid search" */
const noteName = (rel: string) => basename(rel).replace(/\.md$/i, "");

const quoteAround = (text: string, start: number, end: number) => {
  const s = Math.max(0, start - 80);
  const e = Math.min(text.length, end + 80);
  return `${s > 0 ? "…" : ""}${text.slice(s, e).replace(/\s+/g, " ").trim()}${e < text.length ? "…" : ""}`;
};

/** The hash a vault note's file state carries, so updates read it again without a model. */
export const vaultSha = (text: string) => `vault:${createHash("sha256").update(text).digest("hex")}`;

/**
 * Read notes into a graph without a model: each note an entity (type from `type:` in its front
 * matter, else "note"; `aliases` and `description` from it too), its [[links]] `links_to` relations,
 * its tags `tagged` relations to tag entities, and `key:: [[X]]` fields and front-matter properties
 * that hold links relations named after the key. What the graph had from a note before is replaced.
 */
export function readNotes(store: GraphStore, files: LibraryFileInfo[], text: (id: number) => string | null): { notes: number; links: number } {
  let notes = 0;
  let links = 0;
  store.tx(() => {
    for (const f of files) {
      const t = text(f.id);
      if (t === null) continue;
      store.forgetFile(f.id);
      store.beginFile(f.id, vaultSha(t), 1);
      const { data: fm, end: fmEnd } = frontMatter(t);
      const name = noteName(f.rel);
      const note = store.resolve(name, {
        type: fm.type?.[0] ?? fm.category?.[0] ?? "note",
        description: fm.description?.[0] ?? fm.summary?.[0] ?? null,
        aliases: [...(fm.aliases ?? []), ...(fm.alias ?? [])],
      });
      const title = t.indexOf(name, fmEnd);
      const at = title >= 0 ? { start: title, end: title + name.length } : { start: 0, end: 0 };
      store.mention({ kind: "entity", targetId: note.id, fileId: f.id, ...at, page: null, quote: quoteAround(t, at.start, at.end) || name });
      notes++;
      const relate = (predicate: string, target: string, type: string, start: number, end: number) => {
        const other = store.resolve(target.trim(), { type });
        if (other.id === note.id) return;
        store.mention({ kind: "entity", targetId: other.id, fileId: f.id, start, end, page: null, quote: quoteAround(t, start, end) });
        const r = store.relate(note.id, predicate, other.id, 1);
        if (r) {
          store.mention({ kind: "relation", targetId: r.id, fileId: f.id, start, end, page: null, quote: quoteAround(t, start, end) });
          links++;
        }
      };
      // typed links first: `key:: [[X]]` lines and front-matter properties whose value is a link
      const typed = new Set<number>();
      for (const m of t.matchAll(FIELD)) {
        for (const l of m[2]!.matchAll(LINK)) {
          const start = m.index + m[0].indexOf(l[0]);
          typed.add(start);
          relate(m[1]!.trim(), l[1]!, "note", start, start + l[0].length);
        }
      }
      for (const l of t.matchAll(LINK)) {
        if (typed.has(l.index)) continue;
        if (l.index < fmEnd) {
          // a link in the front matter: named after the property it's under
          const key = fmKey(t, l.index);
          if (["aliases", "alias", "tags", "tag"].includes(key)) continue;
          relate(key, l[1]!, "note", l.index, l.index + l[0].length);
        } else relate("links_to", l[1]!, "note", l.index, l.index + l[0].length);
      }
      const tags = new Set([...(fm.tags ?? []), ...(fm.tag ?? [])].map((x) => x.replace(/^#/, "")));
      for (const m of t.slice(fmEnd).matchAll(TAG)) tags.add(m[2]!);
      for (const tag of tags) {
        const pos = t.indexOf(`#${tag}`) >= 0 ? t.indexOf(`#${tag}`) : t.indexOf(tag);
        relate("tagged", `#${tag}`, "tag", Math.max(0, pos), Math.max(0, pos) + tag.length + 1);
      }
      store.pieceDone(f.id, 1);
    }
  });
  return { notes, links };
}

// ---------- writing notes back

export interface NoteProposal {
  /** path relative to the vault */
  path: string;
  entityId: string;
  label: string;
  /** the note as it is now (null: new) */
  before: string | null;
  after: string;
  /** why it can't be written (another note, not myllama's) */
  blocked?: string;
}

/** A file name for an entity's note: no path separators or characters Obsidian can't link. */
export function noteFile(label: string): string {
  return `${label.replace(/[\\/:*?"<>|#^[\]]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120) || "untitled"}.md`;
}

/** The folder inside a vault, refusing anything that leaves it. */
export function vaultFolder(root: string, folder: string): string {
  const abs = resolve(root, folder.replace(/^[/\\]+/, ""));
  if (abs !== root && !abs.startsWith(root + sep)) throw new Error("the folder must be inside the vault");
  if (relative(root, abs).split(sep).some((p) => p.startsWith("."))) throw new Error("the folder can't be a hidden one (like .obsidian)");
  return abs;
}

/** An entity's note: front matter with its aliases and type, its description, relations as [[links]] and where it was found. */
export function noteFor(store: GraphStore, e: Entity, fileName: (id: number) => string, inVault: (fileId: number) => string | null): string {
  const also = e.aliases.filter((a) => a.toLowerCase() !== e.label.toLowerCase());
  const yaml = [
    "---",
    MANAGED,
    `type: ${e.type}`,
    ...(also.length ? ["aliases:", ...also.map((a) => `  - "${a.replace(/"/g, "'")}"`)] : []),
    "---",
  ];
  const rels = store.neighbors(e.id, 40).map((r) => {
    const p = r.predicate.replace(/_/g, " ");
    return r.direction === "out" ? `- ${p} [[${r.other.label}]]` : `- [[${r.other.label}]] ${p} ${e.label}`;
  });
  const src = places(store, e.id, 5).map((m) => {
    const note = inVault(m.fileId);
    return note ? `- [[${note}]]` : `- ${fileName(m.fileId)}${m.page ? `, p. ${m.page}` : ""}`;
  });
  return [
    ...yaml,
    "",
    `# ${e.label}`,
    ...(e.description ? ["", e.description] : []),
    ...(rels.length ? ["", "## Relations", "", ...rels] : []),
    ...(src.length ? ["", "## Found in", "", ...src] : []),
    "",
    "*Written by myllama from its knowledge graph. Edit freely; remove the `myllama:` line to keep myllama from updating it.*",
    "",
  ].join("\n");
}

/**
 * Proposed notes for entities in a folder of a vault. A note that exists there and wasn't written by
 * myllama is never touched; neither is an entity that already has a note elsewhere in the vault.
 */
export function proposeNotes(
  store: GraphStore,
  root: string,
  folder: string,
  entities: Entity[],
  fileName: (id: number) => string,
  vaultNotes: Map<number, string>,
): NoteProposal[] {
  const dir = vaultFolder(root, folder);
  const named = new Set([...vaultNotes.values()].map((n) => n.toLowerCase()));
  const out: NoteProposal[] = [];
  for (const e of entities) {
    const file = noteFile(e.label);
    const abs = join(dir, file);
    const path = relative(root, abs);
    const before = existsSync(abs) ? readFileSync(abs, "utf8") : null;
    const after = noteFor(store, e, fileName, (id) => vaultNotes.get(id) ?? null);
    if (before !== null && !before.includes(MANAGED)) out.push({ path, entityId: e.id, label: e.label, before, after, blocked: "a note myllama didn't write is there" });
    else if (before === null && named.has(file.replace(/\.md$/, "").toLowerCase())) out.push({ path, entityId: e.id, label: e.label, before, after, blocked: "it already has a note in the vault" });
    else if (before !== after) out.push({ path, entityId: e.id, label: e.label, before, after });
  }
  return out;
}

/**
 * Write approved notes. Each must still be inside the folder, and a note that exists must be one
 * myllama wrote and unchanged since it was proposed (`before`).
 */
export function writeNotes(root: string, folder: string, notes: Array<{ path: string; before: string | null; after: string }>): { written: string[]; skipped: Array<{ path: string; why: string }> } {
  const dir = vaultFolder(root, folder);
  const written: string[] = [];
  const skipped: Array<{ path: string; why: string }> = [];
  for (const n of notes) {
    const abs = resolve(root, n.path);
    if (dirname(abs) !== dir || !abs.endsWith(".md")) {
      skipped.push({ path: n.path, why: "not in the chosen folder" });
      continue;
    }
    const now = existsSync(abs) ? readFileSync(abs, "utf8") : null;
    if (now !== null && !now.includes(MANAGED)) {
      skipped.push({ path: n.path, why: "a note myllama didn't write is there" });
      continue;
    }
    if (now !== n.before) {
      skipped.push({ path: n.path, why: "it changed since it was proposed" });
      continue;
    }
    mkdirSync(dir, { recursive: true });
    writeFileSync(abs, n.after, "utf8");
    written.push(n.path);
  }
  return { written, skipped };
}

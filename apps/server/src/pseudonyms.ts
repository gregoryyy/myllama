// Pseudonymization (privacy): names from ~/.myllama/pseudonyms.yaml are replaced by placeholders such
// as [PERSON_1] before text goes to a non-local model, in chats where it is turned on, and placeholders
// in the model's answers are translated back so you read the real names. Local models see real text.
import type { FSWatcher } from "node:fs";
import { join } from "node:path";
import type { ChatEvent, ChatMessage, ChatRequest, MaskPatterns, PseudonymEntry, PseudonymKind } from "@myllama/core";
import { HOME } from "./config.ts";
import { compileRules, customPrefix, DEFAULT_PATTERNS, maskPatterns, MemoryRegistry, type Rule, type ValueRegistry } from "./masking.ts";
import { editYaml, readYaml, watchFile } from "./yamlFile.ts";

export const PSEUDONYMS_FILE = join(HOME, "pseudonyms.yaml");

const KINDS: PseudonymKind[] = ["person", "org", "place", "other"];
const PREFIX: Record<PseudonymKind, string> = { person: "PERSON", org: "ORG", place: "PLACE", other: "NAME" };
const HEADER =
  "# Names replaced by placeholders before text goes to a non-local model, in chats where\n" +
  "# pseudonymization is on (myllama Settings → Privacy). Answers are translated back.\n" +
  "#   - name: Anna Schmidt\n#     aliases: [Anna, Frau Schmidt]\n#     kind: person            # person | org | place | other\n" +
  "#     placeholder: PERSON_1   # assigned by myllama and kept\n";

const LETTER = "\\p{L}\\p{N}_";
const PLACEHOLDER = /\[[A-Z][A-Z_]*_\d+\]/;
export const PLACEHOLDER_NOTE =
  "Some names and identifiers in this conversation are replaced by placeholders such as [PERSON_1] or [EMAIL_1] for privacy. " +
  "Use the placeholders exactly as written wherever you would use the real value; the user sees the real values. Don't ask for them.";
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The name table compiled for replacing (real → placeholder) and restoring (placeholder → real). */
/** Which kinds of value a chat hides from online models. */
export interface PrivacyParts {
  /** names from the list */
  names: boolean;
  /** identifiers found by pattern */
  mask: boolean;
}

/** A chat's privacy switches (null: its project's) and project. */
export interface PrivacyConv {
  pseudonymize?: boolean | null;
  mask?: boolean | null;
  projectId?: string | null;
}

/** The parts a chat turns on: its own switches, else its project's. */
export function privacyParts(
  conv: { pseudonymize?: boolean | null; mask?: boolean | null },
  project: { pseudonymize?: boolean; mask?: boolean } | null,
): PrivacyParts {
  return { names: conv.pseudonymize ?? project?.pseudonymize === true, mask: conv.mask ?? project?.mask === true };
}

export class NameMap {
  private readonly find: RegExp | null;
  private readonly byTerm = new Map<string, PseudonymEntry>();
  private readonly byPlaceholder = new Map<string, PseudonymEntry>();
  private readonly restoreRe: RegExp | null;
  private readonly rules: Rule[];
  private readonly registry: ValueRegistry;

  /** `masking`: identifiers found by pattern (emails, phone numbers…), with the registry of their placeholders */
  constructor(
    readonly entries: PseudonymEntry[],
    masking?: { rules: Rule[]; registry: ValueRegistry },
    /** what this map covers (names, identifiers by pattern), so jobs that run later can build it again */
    readonly parts: PrivacyParts = { names: true, mask: true },
  ) {
    this.rules = masking?.rules ?? [];
    this.registry = masking?.registry ?? new MemoryRegistry();
    const terms: string[] = [];
    for (const e of entries) {
      if (!e.placeholder) continue;
      this.byPlaceholder.set(e.placeholder, e);
      for (const t of [e.name, ...(e.aliases ?? [])]) {
        const term = t.trim();
        if (term.length < 2) continue;
        this.byTerm.set(term.toLowerCase(), e);
        terms.push(term);
      }
    }
    // longest first, so "Anna Schmidt" wins over "Anna"
    terms.sort((a, b) => b.length - a.length);
    this.find = terms.length ? new RegExp(`(?<![${LETTER}])(?:${terms.map((t) => escape(t).replace(/\s+/g, "\\s+")).join("|")})(?![${LETTER}])`, "giu") : null;
    const ph = [...this.byPlaceholder.keys()];
    this.restoreRe = ph.length ? new RegExp(`\\[?(?<![${LETTER}])(${ph.map(escape).join("|")})(?![${LETTER}])\\]?`, "gu") : null;
  }

  /** names listed plus patterns on: nothing to do when 0 */
  get size(): number {
    return this.byPlaceholder.size + this.rules.length;
  }

  /** Identifiers by pattern first (so an email isn't split up by a name in it), then names → [PLACEHOLDER]. */
  pseudonymize(text: string): string {
    if (!text) return text;
    const masked = this.rules.length ? maskPatterns(text, this.rules, this.registry) : text;
    if (!this.find) return masked;
    return masked.replace(this.find, (m) => {
      const e = this.byTerm.get(m.replace(/\s+/g, " ").toLowerCase());
      return e ? `[${e.placeholder}]` : m;
    });
  }

  /** [PLACEHOLDER] (with or without brackets) → the real name. */
  restore(text: string): string {
    if (!text) return text;
    const named = this.restoreRe ? text.replace(this.restoreRe, (m, ph: string) => this.byPlaceholder.get(ph)?.name ?? m) : text;
    if (!this.rules.length) return named;
    return named.replace(/\[?(?<![\p{L}\p{N}_])([A-Z][A-Z_]*_\d+)(?![\p{L}\p{N}_])\]?/gu, (m, ph: string) => this.registry.valueOf(ph) ?? m);
  }

  /** Every string in a JSON value (tool arguments, results). */
  mapStrings<T>(value: T, fn: (s: string) => string): T {
    if (typeof value === "string") return fn(value) as T;
    if (Array.isArray(value)) return value.map((v) => this.mapStrings(v, fn)) as T;
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.mapStrings(v, fn)])) as T;
    return value;
  }

  /** A request's messages as the non-local model gets them. */
  messages(list: ChatMessage[]): ChatMessage[] {
    const out = list.map((m) => ({
      ...m,
      content: this.pseudonymize(m.content),
      ...(m.toolCalls ? { toolCalls: m.toolCalls.map((c) => ({ ...c, arguments: this.mapStrings(c.arguments, (s) => this.pseudonymize(s)) })) } : {}),
    }));
    // tell the model the placeholders are deliberate, so it uses them instead of asking for the real values
    if (!out.some((m) => PLACEHOLDER.test(m.content))) return out;
    const i = out.findIndex((m) => m.role === "system");
    if (i >= 0) out[i] = { ...out[i]!, content: `${out[i]!.content}\n\n${PLACEHOLDER_NOTE}` };
    else out.unshift({ role: "system", content: PLACEHOLDER_NOTE });
    return out;
  }

  /** Restores placeholders in streamed text; holds back a tail that may be the start of one. */
  restorer(): { feed: (t: string) => string; end: () => string } {
    let buf = "";
    const prefixes = [...this.byPlaceholder.keys()].flatMap((p) => [p, `[${p}`, `[${p}]`]);
    const stems = this.rules.flatMap((r) => [`${r.prefix}_`, `[${r.prefix}_`]);
    return {
      feed: (t: string) => {
        buf += t;
        const tail = /[[A-Z0-9_]{1,32}$/.exec(buf)?.[0] ?? "";
        // could the tail still grow into a placeholder (PERS… or PERSON_1 → PERSON_12, EMA… → EMAIL_3)?
        const hold =
          tail &&
          (prefixes.some((p) => p.startsWith(tail) || tail.startsWith(p.replace(/\]$/, ""))) ||
            stems.some((s) => s.startsWith(tail) || (tail.startsWith(s) && /^\d*$/.test(tail.slice(s.length)))))
            ? tail.length
            : 0;
        const out = this.restore(buf.slice(0, buf.length - hold));
        buf = buf.slice(buf.length - hold);
        return out;
      },
      end: () => {
        const out = this.restore(buf);
        buf = "";
        return out;
      },
    };
  }
}

/** The names file: read, watched, and edited (comments kept). */
export class Pseudonyms {
  private cache: PseudonymEntry[] | null = null;
  private maps = new Map<string, NameMap>();
  private watcher: FSWatcher | null = null;
  error: string | null = null;

  constructor(
    readonly file = PSEUDONYMS_FILE,
    private readonly onChange?: () => void,
    /** where values masked by pattern keep their placeholders (the database) */
    private readonly registry: ValueRegistry = new MemoryRegistry(),
  ) {}

  /** Which identifiers are masked by pattern (pseudonyms.yaml `patterns:`; defaults when absent). */
  patterns(): MaskPatterns {
    try {
      const raw = (readYaml(this.file) as { patterns?: Record<string, unknown> } | null)?.patterns ?? {};
      const flag = (k: keyof Omit<MaskPatterns, "custom">) => (typeof raw[k] === "boolean" ? (raw[k] as boolean) : DEFAULT_PATTERNS[k]);
      const custom = Array.isArray(raw.custom)
        ? raw.custom.flatMap((c) => {
            const o = c as { label?: unknown; regex?: unknown };
            return typeof o?.label === "string" && typeof o.regex === "string" ? [{ label: o.label, regex: o.regex }] : [];
          })
        : [];
      return { email: flag("email"), phone: flag("phone"), iban: flag("iban"), card: flag("card"), ip: flag("ip"), custom };
    } catch {
      return { ...DEFAULT_PATTERNS };
    }
  }

  /** Problems with your own patterns (a regex that doesn't compile, a label without letters). */
  patternErrors(): string[] {
    return this.patterns().custom.flatMap((c) => {
      if (!customPrefix(c.label)) return [`"${c.label}": the label needs letters (it names the placeholder)`];
      try {
        new RegExp(c.regex, "u");
        return [];
      } catch (err) {
        return [`"${c.label}": ${(err as Error).message}`];
      }
    });
  }

  setPatterns(p: MaskPatterns): void {
    editYaml(this.file, `${HEADER}names: []\n`, (doc) =>
      doc.set(
        "patterns",
        doc.createNode({ email: p.email, phone: p.phone, iban: p.iban, card: p.card, ip: p.ip, custom: p.custom.map((c) => ({ label: c.label.trim(), regex: c.regex })) }),
      ),
    );
    this.invalidate();
  }

  /** A preview: what the text would look like sent (placeholders aren't stored). */
  preview(text: string): string {
    return new NameMap(this.list(), { rules: compileRules(this.patterns()), registry: new MemoryRegistry() }).pseudonymize(text);
  }

  list(): PseudonymEntry[] {
    if (this.cache) return this.cache;
    this.error = null;
    let out: PseudonymEntry[] = [];
    {
      try {
        const raw = (readYaml(this.file) as { names?: unknown } | null)?.names;
        out = (Array.isArray(raw) ? raw : []).flatMap((r): PseudonymEntry[] => {
          const e = r as Record<string, unknown>;
          if (typeof e?.name !== "string" || !e.name.trim()) return [];
          const kind = KINDS.includes(e.kind as PseudonymKind) ? (e.kind as PseudonymKind) : "person";
          return [
            {
              name: e.name.trim(),
              aliases: Array.isArray(e.aliases) ? e.aliases.filter((a): a is string => typeof a === "string" && !!a.trim()).map((a) => a.trim()) : [],
              kind,
              placeholder: typeof e.placeholder === "string" && /^[A-Z]+_\d+$/.test(e.placeholder) ? e.placeholder : undefined,
            },
          ];
        });
      } catch (err) {
        this.error = `pseudonyms.yaml: ${(err as Error).message}`;
      }
    }
    // entries without a placeholder get the next free one (saved on the next edit)
    const used = new Set(out.flatMap((e) => (e.placeholder ? [e.placeholder] : [])));
    for (const e of out) if (!e.placeholder) e.placeholder = nextPlaceholder(e.kind, used);
    this.cache = out;
    return out;
  }

  /** The map for names, identifiers by pattern, or both. */
  nameMap(parts: PrivacyParts = { names: true, mask: true }): NameMap {
    const key = `${parts.names}/${parts.mask}`;
    let map = this.maps.get(key);
    if (!map) {
      map = new NameMap(parts.names ? this.list() : [], { rules: parts.mask ? compileRules(this.patterns()) : [], registry: this.registry }, parts);
      this.maps.set(key, map);
    }
    return map;
  }

  /** Add names (merged by name, case-insensitive; new aliases are added to an existing entry). */
  add(entries: Array<{ name: string; aliases?: string[]; kind?: PseudonymKind }>): PseudonymEntry[] {
    const list = this.list().map((e) => ({ ...e, aliases: [...(e.aliases ?? [])] }));
    const used = new Set(list.map((e) => e.placeholder!));
    for (const n of entries) {
      const name = n.name.replace(/\s+/g, " ").trim();
      if (name.length < 2) continue;
      const aliases = (n.aliases ?? []).map((a) => a.replace(/\s+/g, " ").trim()).filter((a) => a.length >= 2 && a.toLowerCase() !== name.toLowerCase());
      const cur = list.find((e) => e.name.toLowerCase() === name.toLowerCase());
      if (cur) {
        for (const a of aliases) if (!cur.aliases!.some((x) => x.toLowerCase() === a.toLowerCase())) cur.aliases!.push(a);
        continue;
      }
      const kind = n.kind && KINDS.includes(n.kind) ? n.kind : "person";
      list.push({ name, aliases, kind, placeholder: nextPlaceholder(kind, used) });
    }
    this.write(list);
    return this.list();
  }

  update(name: string, patch: { name?: string; aliases?: string[]; kind?: PseudonymKind }): PseudonymEntry[] {
    const list = this.list().map((e) => ({ ...e }));
    const e = list.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!e) throw new Error(`no entry for ${name}`);
    if (patch.name?.trim()) e.name = patch.name.trim();
    if (patch.aliases) e.aliases = patch.aliases.map((a) => a.trim()).filter((a) => a.length >= 2);
    if (patch.kind && KINDS.includes(patch.kind) && patch.kind !== e.kind) {
      // a placeholder that names the right kind ([ORG_1], not [PERSON_2]) reads correctly for the model
      e.kind = patch.kind;
      e.placeholder = nextPlaceholder(patch.kind, new Set(list.map((x) => x.placeholder!)));
    }
    this.write(list);
    return this.list();
  }

  remove(name: string): PseudonymEntry[] {
    this.write(this.list().filter((e) => e.name.toLowerCase() !== name.toLowerCase()));
    return this.list();
  }

  private write(list: PseudonymEntry[]): void {
    editYaml(this.file, `${HEADER}names: []\n`, (doc) =>
      doc.set("names", doc.createNode(list.map((e) => ({ name: e.name, ...(e.aliases?.length ? { aliases: e.aliases } : {}), kind: e.kind, placeholder: e.placeholder })))),
    );
    this.invalidate();
  }

  invalidate(): void {
    this.cache = null;
    this.maps.clear();
    this.onChange?.();
  }

  watch(): void {
    this.watcher?.close();
    this.watcher = watchFile(this.file, () => this.invalidate(), 200);
  }
}

function nextPlaceholder(kind: PseudonymKind, used: Set<string>): string {
  let n = 1;
  while (used.has(`${PREFIX[kind]}_${n}`)) n++;
  const p = `${PREFIX[kind]}_${n}`;
  used.add(p);
  return p;
}

/** A names list typed or pasted: one per line, "Name; alias, alias" (CSV-ish lines work too). */
export function parseNameList(text: string): Array<{ name: string; aliases: string[] }> {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => {
      const [name, rest] = l.split(/\s*[;\t|]\s*/, 2);
      return { name: (name ?? "").replace(/^"|"$/g, "").trim(), aliases: (rest ?? "").split(/\s*,\s*/).map((a) => a.replace(/^"|"$/g, "").trim()).filter(Boolean) };
    })
    .filter((x) => x.name.length >= 2);
}

/**
 * A provider's chat with the request pseudonymized and the streamed answer (text, thinking, search
 * queries) translated back. Tool calls pass through as the model wrote them (with placeholders).
 */
export function pseudonymizedChat(
  chat: (req: ChatRequest, signal: AbortSignal) => AsyncIterable<ChatEvent>,
  map: NameMap,
): (req: ChatRequest, signal: AbortSignal) => AsyncGenerator<ChatEvent> {
  return async function* (req, signal) {
    const text = map.restorer();
    const thinking = map.restorer();
    const flush = function* (): Generator<ChatEvent> {
      const t = thinking.end();
      if (t) yield { type: "thinking_delta", text: t };
      const x = text.end();
      if (x) yield { type: "text_delta", text: x };
    };
    for await (const ev of chat({ ...req, messages: map.messages(req.messages) }, signal)) {
      if (ev.type === "text_delta") {
        const t = text.feed(ev.text);
        if (t) yield { type: "text_delta", text: t };
      } else if (ev.type === "thinking_delta") {
        const t = thinking.feed(ev.text);
        if (t) yield { type: "thinking_delta", text: t };
      } else if (ev.type === "done") {
        yield* flush();
        yield ev;
      } else if (ev.type === "search") {
        yield { ...ev, ...(ev.query ? { query: map.restore(ev.query) } : {}) };
      } else yield ev;
    }
    yield* flush();
  };
}

/** A web search query without its placeholders (names don't go to the search provider). */
export function stripPlaceholders(query: string): string {
  return query.replace(/\[[A-Z][A-Z_]*_\d+\]/g, " ").replace(/\s+/g, " ").trim();
}

/** `pseudonymizedChat` when a name map applies, else the chat as it is. */
export function privacyChat(
  map: NameMap | null,
  chat: (req: ChatRequest, signal: AbortSignal) => AsyncIterable<ChatEvent>,
): (req: ChatRequest, signal: AbortSignal) => AsyncIterable<ChatEvent> {
  return map ? pseudonymizedChat(chat, map) : chat;
}

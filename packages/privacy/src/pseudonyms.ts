// Pseudonymization (privacy): names from ~/.myllama/pseudonyms.yaml are replaced by placeholders such
// as [PERSON_1] before text goes to a non-local model, in chats where it is turned on, and placeholders
// in the model's answers are translated back so you read the real names. Local models see real text.
import type { FSWatcher } from "node:fs";
import { join } from "node:path";
import type { ChatEvent, ChatMessage, ChatRequest, FoundName, MaskPatterns, PseudonymEntry, PseudonymKind } from "@myllama/core";
import { HOME } from "@myllama/common/paths";
import type { ImagePart, ImageRedactor } from "./images.ts";
import { compileRules, customPrefix, DEFAULT_PATTERNS, maskPatterns, MemoryRegistry, patternSpans, type Rule, type ValueRegistry } from "./masking.ts";
import { MemoryFoundStore, type Detected, type FoundStore, type NameFinder } from "./nameFinder.ts";
import { editYaml, readYaml, watchFile } from "@myllama/common/yamlFile";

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
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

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
  id?: string;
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
  private readonly lookup?: (placeholder: string) => string | undefined;
  private readonly detect?: (texts: string[], conversationId: string | null) => Promise<NameMap | null>;
  private readonly redactor?: () => ImageRedactor | null;
  /** the chat this map is used for (names found are recorded against it) */
  conversationId: string | null = null;

  /** `masking`: identifiers found by pattern (emails, phone numbers…), with the registry of their placeholders */
  constructor(
    readonly entries: PseudonymEntry[],
    masking?: { rules: Rule[]; registry: ValueRegistry },
    /** what this map covers (names, identifiers by pattern), so jobs that run later can build it again */
    readonly parts: PrivacyParts = { names: true, mask: true },
    opts: {
      /** a placeholder this map doesn't hold (a name found after it was made) → the real name */
      lookup?: (placeholder: string) => string | undefined;
      /** look for names not on the list; a new map when some were found */
      detect?: (texts: string[], conversationId: string | null) => Promise<NameMap | null>;
      /** blacks out in images what this map masks in text (M30); without one, images are held back */
      images?: () => ImageRedactor | null;
    } = {},
  ) {
    this.rules = masking?.rules ?? [];
    this.registry = masking?.registry ?? new MemoryRegistry();
    this.lookup = opts.lookup;
    this.detect = opts.detect;
    this.redactor = opts.images;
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
    // a name may carry a genitive s ("Annas Bericht"); it's kept after the placeholder
    this.find = terms.length
      ? new RegExp(`(?<![${LETTER}])(${terms.map((t) => escapeRe(t).replace(/\s+/g, "\\s+")).join("|")})(s?)(?![${LETTER}])`, "giu")
      : null;
    const ph = [...this.byPlaceholder.keys()];
    this.restoreRe = ph.length ? new RegExp(`\\[?(?<![${LETTER}])(${ph.map(escape).join("|")})(?![${LETTER}])\\]?`, "gu") : null;
  }

  /** names listed plus patterns on: nothing to do when 0 */
  get size(): number {
    return this.byPlaceholder.size + this.rules.length;
  }

  /** names not on the list are looked for (detection is on) */
  get detects(): boolean {
    return !!this.detect;
  }

  /** This map for one chat (what's found is recorded against it). */
  scoped(conversationId: string | null): NameMap {
    const m = Object.create(this) as NameMap;
    m.conversationId = conversationId;
    return m;
  }

  /** Before a request: look for new names in its messages; the map to use (this one, or a newer one with them). */
  async prepare(messages: ChatMessage[]): Promise<NameMap> {
    if (!this.detect) return this;
    const next = await this.detect(
      messages.map((m) => m.content),
      this.conversationId,
    );
    return next ? next.scoped(this.conversationId) : this;
  }

  /** The ranges of a text that pseudonymize would replace: identifiers by pattern and names. */
  spans(text: string): Array<[number, number]> {
    const out = this.rules.length ? patternSpans(text, this.rules) : [];
    if (this.find)
      for (const x of text.matchAll(this.find)) {
        const term = x[1]!;
        if (this.byTerm.has(term.replace(/\s+/g, " ").toLowerCase())) out.push([x.index ?? 0, (x.index ?? 0) + term.length]);
      }
    return out;
  }

  /** This map after looking for new names in one text (an image's). */
  async prepareText(text: string): Promise<NameMap> {
    return this.prepare([{ role: "user", content: text }]);
  }

  /**
   * Messages whose images are safe to send: names and identifiers blacked out (M30). An image that
   * can't be read is left out, with a note in its message saying so.
   */
  async withImages(list: ChatMessage[]): Promise<ChatMessage[]> {
    if (!list.some((m) => m.images?.length)) return list;
    const redactor = this.redactor?.() ?? null;
    return Promise.all(
      list.map(async (m) => {
        if (!m.images?.length) return m;
        const kept: ImagePart[] = [];
        const notes: string[] = [];
        for (const img of m.images) {
          const r = redactor ? await redactor.redact(img, this) : { image: null, reason: "there is nothing to read images with" };
          if (r.image) kept.push(r.image);
          else notes.push(`[Image${img.name ? ` “${img.name}”` : ""} held back for privacy: ${r.reason}.]`);
        }
        return { ...m, images: kept, content: notes.length ? `${m.content}\n\n${notes.join("\n")}` : m.content };
      }),
    );
  }

  /** Identifiers by pattern first (so an email isn't split up by a name in it), then names → [PLACEHOLDER]. */
  pseudonymize(text: string): string {
    if (!text) return text;
    const masked = this.rules.length ? maskPatterns(text, this.rules, this.registry) : text;
    if (!this.find) return masked;
    return masked.replace(this.find, (m, term: string, s: string) => {
      const e = this.byTerm.get(term.replace(/\s+/g, " ").toLowerCase());
      if (!e) return m;
      // the s-form only for capitalized names of three letters or more ("Annas", not "als" for "Al")
      if (s && (term.length < 3 || !/^\p{Lu}/u.test(term))) return m;
      return `[${e.placeholder}]${s}`;
    });
  }

  /** [PLACEHOLDER] (with or without brackets) → the real name. */
  restore(text: string): string {
    if (!text) return text;
    const named = this.restoreRe ? text.replace(this.restoreRe, (m, ph: string) => this.byPlaceholder.get(ph)?.name ?? m) : text;
    if (!this.rules.length && !this.lookup) return named;
    return named.replace(
      /\[?(?<![\p{L}\p{N}_])([A-Z][A-Z_]*_\d+)(?![\p{L}\p{N}_])\]?/gu,
      (m, ph: string) => this.registry.valueOf(ph) ?? this.lookup?.(ph) ?? m,
    );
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
    const stems = [...this.rules.map((r) => r.prefix), ...(this.lookup ? ["PERSON", "ORG", "PLACE", "NAME"] : [])].flatMap((p) => [`${p}_`, `[${p}_`]);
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
    /** names found by detection (the database) */
    private readonly found: FoundStore = new MemoryFoundStore(),
    /** names were found in a chat */
    private readonly onFound?: (conversationId: string | null) => void,
  ) {}

  /** looks for names not on the list (null: detection off) */
  finder: NameFinder | null = null;
  /** blacks out names in images (the Python worker, M30); null: images are held back */
  redactor: ImageRedactor | null = null;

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
      return {
        email: flag("email"),
        phone: flag("phone"),
        iban: flag("iban"),
        card: flag("card"),
        ip: flag("ip"),
        address: flag("address"),
        birthdate: flag("birthdate"),
        custom,
      };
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
        doc.createNode({
          email: p.email,
          phone: p.phone,
          iban: p.iban,
          card: p.card,
          ip: p.ip,
          address: p.address,
          birthdate: p.birthdate,
          custom: p.custom.map((c) => ({ label: c.label.trim(), regex: c.regex })),
        }),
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
    // entries without a placeholder get the next free one (saved on the next edit); found names keep theirs
    const used = new Set([...out.flatMap((e) => (e.placeholder ? [e.placeholder] : [])), ...this.found.list().map((f) => f.placeholder)]);
    for (const e of out) if (!e.placeholder) e.placeholder = nextPlaceholder(e.kind, used);
    this.cache = out;
    return out;
  }

  /** The map for names, identifiers by pattern, or both. With names, it includes names found by detection, and looks for more when a finder is set. */
  nameMap(parts: PrivacyParts = { names: true, mask: true }): NameMap {
    const key = `${parts.names}/${parts.mask}/${!!this.finder}`;
    let map = this.maps.get(key);
    if (!map) {
      const finder = parts.names ? this.finder : null;
      map = new NameMap(parts.names ? this.entries() : [], { rules: parts.mask ? compileRules(this.patterns()) : [], registry: this.registry }, parts, {
        lookup: parts.names ? (ph) => this.realName(ph) : undefined,
        detect: finder ? async (texts, conversationId) => ((await finder.scan(texts, conversationId)).length ? this.nameMap(parts) : null) : undefined,
        images: () => this.redactor,
      });
      this.maps.set(key, map);
    }
    return map;
  }

  /** The listed names and the names found (those not turned off). */
  entries(): PseudonymEntry[] {
    const list = this.list();
    const listed = new Set(list.flatMap((e) => [e.name, ...(e.aliases ?? [])].map((x) => x.toLowerCase())));
    const found = this.found
      .list()
      .filter((f) => f.status === "auto" && !listed.has(f.name.toLowerCase()))
      .map((f): PseudonymEntry => ({ name: f.name, aliases: [], kind: f.kind, placeholder: f.placeholder }));
    return [...list, ...found];
  }

  /** The real name behind a placeholder, listed or found (also names turned off since, so old answers still read). */
  private realName(placeholder: string): string | undefined {
    return this.list().find((e) => e.placeholder === placeholder)?.name ?? this.found.list().find((f) => f.placeholder === placeholder)?.name;
  }

  /** Every name listed (with aliases) or found (also those turned off), lower-case. */
  knownNames(): Set<string> {
    return new Set([...this.list().flatMap((e) => [e.name, ...(e.aliases ?? [])]), ...this.found.list().map((f) => f.name)].map((x) => x.toLowerCase()));
  }

  // ----- names found by detection

  foundNames(): FoundName[] {
    return this.found.list();
  }

  /** Record names found in a chat; each gets the next free placeholder. Returns the ones added. */
  addFound(names: Detected[], conversationId: string | null, engine: string): FoundName[] {
    const known = this.knownNames();
    const used = new Set([...this.list().map((e) => e.placeholder!), ...this.found.list().map((f) => f.placeholder)]);
    const added: FoundName[] = [];
    for (const n of names) {
      const name = n.name.replace(/\s+/g, " ").trim();
      if (name.length < 2 || known.has(name.toLowerCase())) continue;
      const row: FoundName = {
        name,
        kind: n.kind,
        placeholder: nextPlaceholder(n.kind, used),
        status: "auto",
        conversationId,
        foundAt: new Date().toISOString(),
        reviewed: false,
        engine,
      };
      if (this.found.add(row)) {
        added.push(row);
        known.add(name.toLowerCase());
      }
    }
    if (added.length) {
      this.invalidate();
      this.onFound?.(conversationId);
    }
    return added;
  }

  /** Masked automatically (auto) or never (ignored). */
  setFoundStatus(name: string, status: FoundName["status"]): void {
    this.found.update(name, { status, reviewed: true });
    this.invalidate();
  }

  reviewFound(conversationId: string): void {
    this.found.review(conversationId);
    this.onChange?.();
  }

  /** Forget a found name (it may be found again). */
  removeFound(name: string): void {
    this.found.remove(name);
    this.invalidate();
  }

  /** Move a found name to the list, keeping its placeholder (so chats that used it still read right). */
  promoteFound(name: string, aliases: string[] = []): PseudonymEntry[] {
    const f = this.found.list().find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!f) throw new Error(`no found name ${name}`);
    this.found.remove(name);
    return this.add([{ name: f.name, kind: f.kind, aliases, placeholder: f.placeholder }]);
  }

  /** Add names (merged by name, case-insensitive; new aliases are added to an existing entry). */
  add(entries: Array<{ name: string; aliases?: string[]; kind?: PseudonymKind; placeholder?: string }>): PseudonymEntry[] {
    const list = this.list().map((e) => ({ ...e, aliases: [...(e.aliases ?? [])] }));
    const used = new Set([...list.map((e) => e.placeholder!), ...this.found.list().map((f) => f.placeholder)]);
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
      const keep = n.placeholder && /^[A-Z]+_\d+$/.test(n.placeholder) && !list.some((e) => e.placeholder === n.placeholder) ? n.placeholder : null;
      list.push({ name, aliases, kind, placeholder: keep ?? nextPlaceholder(kind, used) });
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
      e.placeholder = nextPlaceholder(patch.kind, new Set([...list.map((x) => x.placeholder!), ...this.found.list().map((f) => f.placeholder)]));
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
      doc.set(
        "names",
        doc.createNode(list.map((e) => ({ name: e.name, ...(e.aliases?.length ? { aliases: e.aliases } : {}), kind: e.kind, placeholder: e.placeholder }))),
      ),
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
      return {
        name: (name ?? "").replace(/^"|"$/g, "").trim(),
        aliases: (rest ?? "")
          .split(/\s*,\s*/)
          .map((a) => a.replace(/^"|"$/g, "").trim())
          .filter(Boolean),
      };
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
    // names not on the list are looked for first (when detection is on), so they're masked too
    const m = await map.prepare(req.messages);
    // images: what is masked in text is blacked out, or the image stays here (M30)
    const messages = await m.withImages(req.messages);
    const text = m.restorer();
    const thinking = m.restorer();
    const flush = function* (): Generator<ChatEvent> {
      const t = thinking.end();
      if (t) yield { type: "thinking_delta", text: t };
      const x = text.end();
      if (x) yield { type: "text_delta", text: x };
    };
    for await (const ev of chat({ ...req, messages: m.messages(messages) }, signal)) {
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
        yield { ...ev, ...(ev.query ? { query: m.restore(ev.query) } : {}) };
      } else yield ev;
    }
    yield* flush();
  };
}

/** A web search query without its placeholders (names don't go to the search provider). */
export function stripPlaceholders(query: string): string {
  return query
    .replace(/\[[A-Z][A-Z_]*_\d+\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** `pseudonymizedChat` when a name map applies, else the chat as it is. */
export function privacyChat(
  map: NameMap | null,
  chat: (req: ChatRequest, signal: AbortSignal) => AsyncIterable<ChatEvent>,
): (req: ChatRequest, signal: AbortSignal) => AsyncIterable<ChatEvent> {
  return map ? pseudonymizedChat(chat, map) : chat;
}

// Pattern masking (privacy): identifiers found by pattern rather than by a list — email addresses,
// phone numbers, IBANs, card numbers, IP addresses, street addresses, birth dates (M30) and your own
// patterns — get placeholders such as
// [EMAIL_1] before text goes to an online model. Each value keeps its placeholder (stored locally), so
// a chat stays consistent and answers can be translated back.
import type { DatabaseSync } from "node:sqlite";
import type { MaskPatterns } from "@myllama/core";

export const DEFAULT_PATTERNS: MaskPatterns = { email: true, phone: true, iban: true, card: true, ip: false, address: true, birthdate: true, custom: [] };

export interface Rule {
  /** placeholder prefix, e.g. EMAIL */
  prefix: string;
  re: RegExp;
  /** the key a value is known by (so "+49 761 123" and "+49761123" are the same) */
  key: (m: string) => string;
  /** `before`: up to 40 characters in front of the match; `after`: up to 25 behind it */
  valid?: (m: string, before: string, after: string) => boolean;
}

/** Values ↔ placeholders, kept so the same value always gets the same placeholder. */
export interface ValueRegistry {
  placeholderFor(prefix: string, key: string, value: string): string;
  valueOf(placeholder: string): string | undefined;
}

export class MemoryRegistry implements ValueRegistry {
  private byKey = new Map<string, string>();
  private byPh = new Map<string, string>();
  private counts = new Map<string, number>();
  placeholderFor(prefix: string, key: string, value: string): string {
    const k = `${prefix}:${key}`;
    let ph = this.byKey.get(k);
    if (!ph) {
      const n = (this.counts.get(prefix) ?? 0) + 1;
      this.counts.set(prefix, n);
      ph = `${prefix}_${n}`;
      this.byKey.set(k, ph);
      this.byPh.set(ph, value);
    }
    return ph;
  }
  valueOf(placeholder: string): string | undefined {
    return this.byPh.get(placeholder);
  }
}

/** The registry in myllama's database (masked_values), cached in memory. */
export class DbRegistry implements ValueRegistry {
  private byKey = new Map<string, string>();
  private byPh = new Map<string, string>();
  constructor(private readonly db: DatabaseSync) {
    for (const r of db.prepare("SELECT placeholder, key, value FROM masked_values").all() as Array<{ placeholder: string; key: string; value: string }>) {
      this.byKey.set(r.key, r.placeholder);
      this.byPh.set(r.placeholder, r.value);
    }
  }
  placeholderFor(prefix: string, key: string, value: string): string {
    const k = `${prefix}:${key}`;
    const known = this.byKey.get(k);
    if (known) return known;
    let n = 1;
    while (this.byPh.has(`${prefix}_${n}`)) n++;
    const ph = `${prefix}_${n}`;
    this.db.prepare("INSERT OR IGNORE INTO masked_values (placeholder, key, value) VALUES (?, ?, ?)").run(ph, k, value);
    this.byKey.set(k, ph);
    this.byPh.set(ph, value);
    return ph;
  }
  valueOf(placeholder: string): string | undefined {
    return this.byPh.get(placeholder);
  }
}

const digits = (s: string) => s.replace(/\D/g, "");

export function luhn(num: string): boolean {
  const d = digits(num);
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let x = Number(d[d.length - 1 - i]);
    if (i % 2 === 1) {
      x *= 2;
      if (x > 9) x -= 9;
    }
    sum += x;
  }
  return d.length >= 13 && d.length <= 19 && sum % 10 === 0;
}

export function validIban(raw: string): boolean {
  const s = raw.replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  const moved = s.slice(4) + s.slice(0, 4);
  let rem = 0;
  for (const ch of moved) {
    const v = /[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch;
    for (const c of v) rem = (rem * 10 + Number(c)) % 97;
  }
  return rem === 1;
}

const DATE = /^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$/;

// ---------- street addresses and birth dates (M30)

const POSTCODE_DE = String.raw`\d{5} \p{Lu}[\p{L}-]+(?: (?:im|am|an der|in der|ob der|bei) \p{Lu}[\p{L}-]+)?`;
const HOUSE = String.raw`\d{1,3}(?: ?[a-zA-Z](?![\p{L}]))?(?: ?[-/] ?\d{1,3}[a-zA-Z]?)?`;
const DE_SUFFIX = "[Ss]tra(?:ß|ss)e|[Ss]tr\\.|[Ww]eg|[Gg]asse|[Pp]latz|[Aa]llee|[Rr]ing|[Dd]amm|[Uu]fer|[Ss]teig|[Pp]fad|[Cc]haussee";
const EN_SUFFIX =
  "Street|St|Avenue|Ave|Road|Rd|Lane|Ln|Drive|Dr|Boulevard|Blvd|Court|Ct|Way|Place|Pl|Terrace|Close|Crescent|Square|Sq|Parkway|Pkwy|Highway|Hwy";
const FR_TYPE = "rue|avenue|av\\.|boulevard|bd|place|chemin|allée|impasse|quai|route|cours|square";
/** "Karl-Marx-Allee", "Alte Landstraße", "Musterstr." (a name and a street word) */
const DE_STREET = String.raw`(?:\p{Lu}\p{L}+ )?\p{Lu}[\p{L}-]{2,}(?:${DE_SUFFIX})`;
const ADDRESS = new RegExp(
  [
    // Musterstraße 12a, 79098 Freiburg
    String.raw`${DE_STREET} ${HOUSE}(?:,?[ \n]${POSTCODE_DE})?`,
    // Am Lindenhof 3, 79098 Freiburg (any street name, when a postcode follows)
    String.raw`\p{Lu}[\p{L}.-]*(?: (?:\p{Lu}[\p{L}.-]*|an|am|im|in|der|die|den|dem|des|zum|zur|unter|auf|von|vor|bei)){0,3} ${HOUSE}, ${POSTCODE_DE}`,
    // 221B Baker Street, London NW1 6XE · 1600 Pennsylvania Avenue NW, Washington, DC 20500
    String.raw`\d{1,5}[A-Za-z]? (?:\p{Lu}[\p{L}'.-]* ){1,4}(?:${EN_SUFFIX})\.?(?: (?:N|S|E|W|NE|NW|SE|SW)(?![\p{L}]))?(?:,? (?:Apt|Suite|Unit|Flat|#) ?[\w-]+)?(?:, \p{Lu}[\p{L}.-]*(?: \p{Lu}[\p{L}.-]*){0,2}(?:, [A-Z]{2})? \d{5}(?:-\d{4})?|(?:, \p{Lu}[\p{L}-]+)?,? [A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2})?`,
    // 12 rue de la Paix, 75002 Paris · 3 bis, avenue Foch
    String.raw`\d{1,4}(?: ?(?:bis|ter))?,? (?:${FR_TYPE}) (?:(?:de la|de l'|du|des|de|d'|la|le|les) ?)?\p{Lu}[\p{L}'-]*(?: (?:(?:de la|de l'|du|des|de|d'|la|le|les) ?)?\p{Lu}[\p{L}'-]*){0,3}(?:,?[ \n]\d{5} \p{Lu}[\p{L}-]+)?`,
  ].join("|"),
  "gu",
);

const MONTHS = [
  ["jan", "januar", "january", "janvier"],
  ["feb", "februar", "february", "février", "fevrier"],
  ["mar", "märz", "maerz", "march", "mars"],
  ["apr", "april", "avril"],
  ["mai", "may"],
  ["jun", "juni", "june", "juin"],
  ["jul", "juli", "july", "juillet"],
  ["aug", "august", "août", "aout"],
  ["sep", "sept", "september", "septembre"],
  ["okt", "oct", "oktober", "october", "octobre"],
  ["nov", "november", "novembre"],
  ["dez", "dec", "dezember", "december", "décembre", "decembre"],
];
const MONTH = MONTHS.flat()
  .sort((a, b) => b.length - a.length)
  .join("|");
const DATE_ANY = new RegExp(
  String.raw`(?<![\d.])(?:\d{1,2}[./-]\d{1,2}[./-](?:\d{4}|\d{2})|\d{4}-\d{2}-\d{2}|\d{1,2}\.? (?:${MONTH})\.? \d{4}|(?:${MONTH})\.? \d{1,2},? \d{4})(?![\d.]\d)`,
  "giu",
);
/** "born on", "geb.", "Geburtsdatum:", "né le", "DOB" before, or a genealogical "*" after a name (not a list bullet); "geboren" right after */
const BORN_BEFORE =
  /(?:(?<!\p{L})(?:born|birth(?:day|date)?|date of birth|dob|d\.o\.b\.?|geboren|geb\.|geburtsdatum|geburtstag|née?|naissance)(?!\p{L})[^\n.;!?]{0,18}|(?<=[\p{L},(] ?)\* ?)$/iu;
const BORN_AFTER = /^\s*(?:geboren|born)(?!\p{L})/iu;

/** A date as yyyy-mm-dd when it can be read, so "3 May 1985" and "03.05.1985" are one value. */
export function dateKey(m: string): string {
  const s = m.toLowerCase().replace(/,/g, " ").replace(/\s+/g, " ").trim();
  const year = (y: string) => (y.length === 2 ? (Number(y) > 30 ? `19${y}` : `20${y}`) : y);
  const pad = (n: string | number) => String(n).padStart(2, "0");
  let x = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (x) return `${x[1]}-${x[2]}-${x[3]}`;
  x = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/.exec(s);
  if (x) return `${year(x[3]!)}-${pad(x[2]!)}-${pad(x[1]!)}`;
  const month = (w: string) => MONTHS.findIndex((names) => names.includes(w.replace(/\.$/, ""))) + 1;
  x = /^(\d{1,2})\.? (\S+) (\d{4})$/.exec(s);
  if (x && month(x[2]!)) return `${x[3]}-${pad(month(x[2]!))}-${pad(x[1]!)}`;
  x = /^(\S+) (\d{1,2}) (\d{4})$/.exec(s);
  if (x && month(x[1]!)) return `${x[3]}-${pad(month(x[1]!))}-${pad(x[2]!)}`;
  return s;
}

/** The rules for the patterns that are on. Custom patterns that don't compile are skipped. */
export function compileRules(p: MaskPatterns): Rule[] {
  const out: Rule[] = [];
  // first, so a birth date isn't read as a phone number and a house number stays with its street
  if (p.birthdate)
    out.push({ prefix: "BIRTHDATE", re: DATE_ANY, key: dateKey, valid: (_m, before, after) => BORN_BEFORE.test(before) || BORN_AFTER.test(after) });
  if (p.address) out.push({ prefix: "ADDRESS", re: ADDRESS, key: (m) => m.replace(/\s+/g, " ").replace(/,/g, "").trim().toLowerCase() });
  if (p.email)
    out.push({ prefix: "EMAIL", re: /(?<![\w.%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![\w-])/g, key: (m) => m.toLowerCase() });
  if (p.iban)
    out.push({
      prefix: "IBAN",
      re: /(?<![A-Za-z0-9])[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?(?![A-Za-z0-9])/g,
      key: (m) => m.replace(/\s+/g, ""),
      valid: validIban,
    });
  if (p.card) out.push({ prefix: "CARD", re: /(?<![\d-])\d(?:[ -]?\d){12,18}(?![\d-])/g, key: digits, valid: luhn });
  if (p.phone)
    out.push({
      prefix: "PHONE",
      // international (+49…, 0049…) or national (0761…), with spaces, dots, slashes, dashes or (0)
      re: /(?<![\w+@./])(?:(?:\+|00)[1-9]\d{0,2}[ ./-]?(?:\(0\)[ ./-]?)?\d{1,5}(?:[ ./-]?\d{1,8}){1,5}|0[1-9]\d{1,5}(?:[ ./-]?\d{2,8}){1,4})(?![\w])/g,
      // +49 761 1234567, 0049 (0) 761-123 45 67 and 0761 1234567 written differently are one number each
      key: (m) => {
        const s = m.replace(/\(0\)/g, "").trim();
        return /^(\+|00)/.test(s) ? `+${digits(s).replace(/^00/, "")}` : digits(s);
      },
      valid: (m, before) => {
        const n = digits(m.replace(/\(0\)/g, "")).length;
        // not a date, and not the rest of an account number such as "DE00 3704 …"
        return n >= 7 && n <= 15 && !DATE.test(m.trim()) && !/[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4})* ?$/.test(before);
      },
    });
  if (p.ip)
    out.push({
      prefix: "IP",
      re: /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g,
      key: (m) => m,
      valid: (m) => m.split(".").every((x) => Number(x) <= 255),
    });
  for (const c of p.custom) {
    try {
      const prefix = customPrefix(c.label);
      if (!prefix || !c.regex.trim()) continue;
      out.push({ prefix, re: new RegExp(c.regex, "gu"), key: (m) => m.trim() });
    } catch {
      /* a broken pattern: shown as an error in Settings, skipped here */
    }
  }
  return out;
}

/** "Customer number" → CUSTOMER_NUMBER */
export function customPrefix(label: string): string {
  return label
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 24);
}

/** Where in a text the rules would put placeholders (for an image: which words to black out, M30). */
export function patternSpans(text: string, rules: Rule[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const r of rules) {
    for (const x of text.matchAll(r.re)) {
      const m = x[0];
      if (/^\[?[A-Z][A-Z_]*_\d+\]?$/.test(m)) continue;
      const at = x.index ?? 0;
      if (r.valid && !r.valid(m, text.slice(Math.max(0, at - 40), at), text.slice(at + m.length, at + m.length + 25))) continue;
      out.push([at, at + m.length]);
    }
  }
  return out;
}

/** Replace every match of the rules (in order) with its placeholder; placeholders already there stay. */
export function maskPatterns(text: string, rules: Rule[], registry: ValueRegistry): string {
  let out = text;
  for (const r of rules) {
    out = out.replace(r.re, (m: string, ...rest: unknown[]) => {
      if (/^\[?[A-Z][A-Z_]*_\d+\]?$/.test(m)) return m;
      // replace() passes (match, ...groups, offset, whole, namedGroups?)
      const at = rest.findIndex((x) => typeof x === "number");
      const offset = at >= 0 ? (rest[at] as number) : 0;
      const whole = at >= 0 && typeof rest[at + 1] === "string" ? (rest[at + 1] as string) : "";
      if (r.valid && !r.valid(m, whole.slice(Math.max(0, offset - 40), offset), whole.slice(offset + m.length, offset + m.length + 25))) return m;
      return `[${registry.placeholderFor(r.prefix, r.key(m), m.trim())}]`;
    });
  }
  return out;
}

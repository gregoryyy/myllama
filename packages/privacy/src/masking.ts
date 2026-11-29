// Pattern masking (privacy): identifiers found by pattern rather than by a list — email addresses,
// phone numbers, IBANs, card numbers, IP addresses and your own patterns — get placeholders such as
// [EMAIL_1] before text goes to an online model. Each value keeps its placeholder (stored locally), so
// a chat stays consistent and answers can be translated back.
import type { DatabaseSync } from "node:sqlite";
import type { MaskPatterns } from "@myllama/core";

export const DEFAULT_PATTERNS: MaskPatterns = { email: true, phone: true, iban: true, card: true, ip: false, custom: [] };

export interface Rule {
  /** placeholder prefix, e.g. EMAIL */
  prefix: string;
  re: RegExp;
  /** the key a value is known by (so "+49 761 123" and "+49761123" are the same) */
  key: (m: string) => string;
  /** `before`: up to 40 characters in front of the match */
  valid?: (m: string, before: string) => boolean;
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

/** The rules for the patterns that are on. Custom patterns that don't compile are skipped. */
export function compileRules(p: MaskPatterns): Rule[] {
  const out: Rule[] = [];
  if (p.email) out.push({ prefix: "EMAIL", re: /(?<![\w.%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![\w-])/g, key: (m) => m.toLowerCase() });
  if (p.iban)
    out.push({ prefix: "IBAN", re: /(?<![A-Za-z0-9])[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?(?![A-Za-z0-9])/g, key: (m) => m.replace(/\s+/g, ""), valid: validIban });
  if (p.card) out.push({ prefix: "CARD", re: /(?<![\d-])\d(?:[ -]?\d){12,18}(?![\d-])/g, key: digits, valid: luhn });
  if (p.phone)
    out.push({
      prefix: "PHONE",
      // international (+49…, 0049…) or national (0761…), with spaces, dots, slashes, dashes or (0)
      re: /(?<![\w+@.\/])(?:(?:\+|00)[1-9]\d{0,2}[ ./-]?(?:\(0\)[ ./-]?)?\d{1,5}(?:[ ./-]?\d{1,8}){1,5}|0[1-9]\d{1,5}(?:[ ./-]?\d{2,8}){1,4})(?![\w])/g,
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
      if (r.valid && !r.valid(m, whole.slice(Math.max(0, offset - 40), offset))) return m;
      return `[${registry.placeholderFor(r.prefix, r.key(m), m.trim())}]`;
    });
  }
  return out;
}

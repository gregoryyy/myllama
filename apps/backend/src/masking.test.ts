import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Store } from "@myllama/store/db";
import { compileRules, DbRegistry, DEFAULT_PATTERNS, luhn, maskPatterns, MemoryRegistry, validIban } from "@myllama/privacy/masking";
import { NameMap } from "@myllama/privacy/pseudonyms";

const mask = (text: string, p = DEFAULT_PATTERNS) => maskPatterns(text, compileRules(p), new MemoryRegistry());

describe("pattern masking", () => {
  it("masks emails, phone numbers, IBANs and card numbers, and the same value the same way", () => {
    expect(mask("Write to anna.schmidt@acme-gmbh.de or ANNA.SCHMIDT@acme-gmbh.de, cc bob@x.io.")).toBe("Write to [EMAIL_1] or [EMAIL_1], cc [EMAIL_2].");
    expect(mask("Call +49 761 1234567, 0761/1234567 or 0049 (0) 761-123 45 67.")).toBe("Call [PHONE_1], [PHONE_2] or [PHONE_1].");
    expect(mask("IBAN DE89 3704 0044 0532 0130 00, also DE89370400440532013000.")).toBe("IBAN [IBAN_1], also [IBAN_1].");
    expect(mask("Card 4111 1111 1111 1111.")).toBe("Card [CARD_1].");
  });

  it("leaves dates, years, versions, prices and numbers that fail their checksum alone", () => {
    const text = "On 01.02.2026 (version 0.40.19) we paid 1234.50 EUR; in 2026 ref 4111 1111 1111 1112 and DE00 3704 0044 0532 0130 00.";
    expect(mask(text)).toBe(text);
    expect(validIban("DE89 3704 0044 0532 0130 00")).toBe(true);
    expect(luhn("4111111111111112")).toBe(false);
  });

  it("masks IP addresses only when turned on, and your own patterns", () => {
    expect(mask("Server 192.168.1.20")).toBe("Server 192.168.1.20");
    const p = { ...DEFAULT_PATTERNS, ip: true, custom: [{ label: "Customer number", regex: "KD-\\d{6}" }, { label: "broken", regex: "(" }] };
    expect(mask("Server 192.168.1.20 for KD-123456, not 999.1.1.1", p)).toBe("Server [IP_1] for [CUSTOMER_NUMBER_1], not 999.1.1.1");
  });

  it("runs before names, restores everything, also while streaming", () => {
    const m = new NameMap([{ name: "Anna Schmidt", aliases: ["Anna"], kind: "person", placeholder: "PERSON_1" }], {
      rules: compileRules(DEFAULT_PATTERNS),
      registry: new MemoryRegistry(),
    });
    const sent = m.pseudonymize("Anna (anna@acme.de, +49 761 1234567) wrote.");
    expect(sent).toBe("[PERSON_1] ([EMAIL_1], [PHONE_1]) wrote.");
    expect(m.restore("Reply to [EMAIL_1] or PHONE_1, says [PERSON_1]; EMAIL_9 is unknown.")).toBe("Reply to anna@acme.de or +49 761 1234567, says Anna Schmidt; EMAIL_9 is unknown.");
    const r = m.restorer();
    expect(["Mail [EMA", "IL_", "1] now"].map((c) => r.feed(c)).join("") + r.end()).toBe("Mail anna@acme.de now");
    // masking with only patterns on still counts
    expect(new NameMap([], { rules: compileRules(DEFAULT_PATTERNS), registry: new MemoryRegistry() }).size).toBe(4);
  });

  it("keeps a value's placeholder in the database across restarts", () => {
    const store = new Store(join(mkdtempSync(join(tmpdir(), "myllama-mask-")), "t.db"));
    const a = new DbRegistry(store.db);
    expect(a.placeholderFor("EMAIL", "a@x.de", "a@x.de")).toBe("EMAIL_1");
    expect(a.placeholderFor("EMAIL", "b@x.de", "b@x.de")).toBe("EMAIL_2");
    const b = new DbRegistry(store.db);
    expect(b.placeholderFor("EMAIL", "b@x.de", "B@x.de")).toBe("EMAIL_2");
    expect(b.valueOf("EMAIL_1")).toBe("a@x.de");
    expect(b.placeholderFor("PHONE", "+497611234567", "+49 761 1234567")).toBe("PHONE_1");
  });
});

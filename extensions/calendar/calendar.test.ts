import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Calendars } from "./server/calendars.ts";
import { rangeFor } from "./server/dates.ts";
import { occurrences, parseDate, parseIcs } from "./server/ics.ts";

const ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "BEGIN:VEVENT",
  "UID:dentist-1",
  "SUMMARY:Dentist",
  "DTSTART:20261204T100000",
  "DTEND:20261204T110000",
  "LOCATION:Rue de la Paix 4\\, Lyon",
  "ATTENDEE;CN=Dr. Anna Muller:mailto:anna@example.test",
  "DESCRIPTION:Bring the X-ray\\nand the insurance card",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:standup",
  "SUMMARY:Team stand-up",
  "DTSTART;TZID=Europe/Berlin:20261130T091500",
  "DURATION:PT15M",
  "RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;UNTIL=20261231T235959Z",
  "EXDATE;TZID=Europe/Berlin:20261202T091500",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:standup",
  "RECURRENCE-ID;TZID=Europe/Berlin:20261204T091500",
  "SUMMARY:Team stand-up (moved)",
  "DTSTART;TZID=Europe/Berlin:20261204T140000",
  "DURATION:PT15M",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:holiday",
  "SUMMARY:Holiday in Annecy",
  "DTSTART;VALUE=DATE:20261221",
  "DTEND;VALUE=DATE:20261224",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:gone",
  "SUMMARY:Cancelled thing",
  "STATUS:CANCELLED",
  "DTSTART:20261204T080000",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:rent",
  "SUMMARY:Pay the rent",
  "DTSTART;VALUE=DATE:20260131",
  "RRULE:FREQ=MONTHLY;COUNT=12",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

const d = (y: number, m: number, day: number, h = 0, mi = 0) => new Date(y, m - 1, day, h, mi);

describe("calendar files (M45)", () => {
  it("reads events: times, place, attendees' names only, notes; cancelled ones left out", () => {
    const ev = parseIcs(ICS);
    expect(ev.map((e) => e.summary)).toEqual(["Dentist", "Team stand-up", "Team stand-up (moved)", "Holiday in Annecy", "Pay the rent"]);
    const dentist = ev[0]!;
    expect(dentist).toMatchObject({
      start: d(2026, 12, 4, 10),
      end: d(2026, 12, 4, 11),
      allDay: false,
      location: "Rue de la Paix 4, Lyon",
      attendees: ["Dr. Anna Muller"],
      description: "Bring the X-ray\nand the insurance card",
    });
    expect(JSON.stringify(dentist)).not.toContain("anna@example.test");
    expect(parseDate("20261204T100000Z")!.date.toISOString()).toBe("2026-12-04T10:00:00.000Z");
  });

  it("expands recurring events, with dates taken out and moved occurrences", () => {
    const week = occurrences(parseIcs(ICS), d(2026, 11, 30), d(2026, 12, 7));
    expect(week.map((o) => `${o.start.getDate()} ${o.start.getHours()}:${String(o.start.getMinutes()).padStart(2, "0")} ${o.summary}`)).toEqual([
      "30 9:15 Team stand-up",
      // the 2nd is taken out (EXDATE); the 4th's stand-up moved to 14:00
      "4 10:00 Dentist",
      "4 14:00 Team stand-up (moved)",
    ]);
    const rent = occurrences(parseIcs(ICS), d(2026, 1, 1), d(2026, 12, 31)).filter((o) => o.summary === "Pay the rent");
    // the 31st of a month without one is skipped; COUNT counts the ones that happen
    expect(rent.map((o) => o.start.getMonth() + 1)).toEqual([1, 3, 5, 7, 8, 10, 12]);
    const holiday = occurrences(parseIcs(ICS), d(2026, 12, 22), d(2026, 12, 23))[0]!;
    expect(holiday).toMatchObject({ summary: "Holiday in Annecy", allDay: true });
  });

  it("reads the days a question names", () => {
    const now = d(2026, 12, 3, 9); // a Thursday
    const day = (q: string) => {
      const r = rangeFor(q, now);
      return r ? `${r.from.getDate()}.${r.from.getMonth() + 1}–${r.to.getDate()}.${r.to.getMonth() + 1} ${r.label}` : null;
    };
    expect(day("What's on today?")).toBe("3.12–4.12 today");
    expect(day("anything tomorrow")).toBe("4.12–5.12 tomorrow");
    expect(day("What do I have on Monday?")).toBe("7.12–8.12 monday");
    expect(day("next Thursday")).toBe("10.12–11.12 next thursday");
    expect(day("what happened last Friday")).toBe("27.11–28.11 last friday");
    expect(day("my week: next week")).toBe("7.12–14.12 next week");
    expect(day("anything on 21 December?")).toBe("21.12–22.12 Mon Dec 21 2026");
    expect(day("Plans in January")).toBe("1.1–1.2 january");
    expect(day("when is the dentist?")).toBeNull();
  });

  it("gives a project's chats the events a question is about, kept local unless allowed", async () => {
    const home = mkdtempSync(join(tmpdir(), "myllama-cal-"));
    writeFileSync(join(home, "me.ics"), ICS);
    const c = new Calendars({ home, dataDir: join(home, "data") });
    c.save("me", { source: "me.ics", projects: ["life"], online: false });
    await c.load();
    expect(c.list().calendars[0]).toMatchObject({ name: "me", status: "ready", events: 5, shown: "me.ics" });
    expect(c.factsFor("what's on tomorrow?", "work", d(2026, 12, 3))).toEqual([]);
    const [part] = c.factsFor("What's on tomorrow?", "life", d(2026, 12, 3));
    expect(part).toMatchObject({ title: "Calendar (me)", local: true });
    expect(part!.text).toContain("Events in the me calendar for tomorrow.");
    expect(part!.text).toMatch(
      /Fri, 4 Dec 2026, 10:00–11:00: Dentist \(at Rue de la Paix 4, Lyon; with Dr\. Anna Muller\)\. Notes: Bring the X-ray and the insurance card \[\[g1\]\]/,
    );
    expect(part!.sources).toHaveLength(2);
    // its words find events further away
    expect(c.factsFor("When is my holiday in Annecy?", "life", d(2026, 12, 3))[0]!.text).toContain("Holiday in Annecy");
    // a recurring event its words match comes once, at its next occurrence
    const standup = c.factsFor("Anything on Sunday, and when is the next stand-up?", "life", d(2026, 12, 3, 9))[0]!;
    expect(standup.text.match(/Team stand-up/g)).toEqual(["Team stand-up"]);
    expect(standup.text).toContain("Fri, 4 Dec 2026, 14:00–14:15: Team stand-up (moved)");
    // nothing on a day is a fact with a source
    const empty = c.factsFor("anything on Sunday?", "life", d(2026, 12, 3))[0]!;
    expect(empty.text).toBe("Events in the me calendar for sunday: none. [[g1]]");
    c.save("me", { source: "me.ics", projects: ["*"], online: true });
    await c.load();
    expect(c.factsFor("tomorrow", null, d(2026, 12, 3))[0]).toMatchObject({ local: false });
    expect(() => c.save("x", { source: "missing.ics", projects: [], online: false })).toThrow(/no file/);
  });
});

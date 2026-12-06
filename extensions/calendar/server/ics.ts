// iCalendar (RFC 5545) as far as a personal calendar needs it: events with their times, place,
// attendees' names and description; recurring events (daily, weekly with days, monthly, yearly; an
// interval, a count or an end; dates taken out) expanded within a window. Times with a time zone are
// read as wall-clock times on this Mac; UTC times are converted. Attendees' email addresses are
// dropped: only names are kept.

export interface IcsEvent {
  uid: string;
  summary: string;
  start: Date;
  end: Date;
  allDay: boolean;
  location: string | null;
  description: string | null;
  attendees: string[];
  rrule: Record<string, string> | null;
  exdates: number[];
  /** set on an override of one occurrence of a recurring event */
  recurrenceId: number | null;
}

export interface Occurrence {
  uid: string;
  summary: string;
  start: Date;
  end: Date;
  allDay: boolean;
  location: string | null;
  description: string | null;
  attendees: string[];
}

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

/** Lines folded with a leading space or tab are joined; the rest split into name, parameters and value. */
function props(text: string): Prop[] {
  const lines = text
    .replace(/\r\n/g, "\n")
    .replace(/\n[ \t]/g, "")
    .split("\n");
  const out: Prop[] = [];
  for (const line of lines) {
    const colon = line.search(/:(?=(?:[^"]*"[^"]*")*[^"]*$)/);
    if (colon < 0) continue;
    const [name, ...rest] = line.slice(0, colon).split(";");
    const params: Record<string, string> = {};
    for (const p of rest) {
      const eq = p.indexOf("=");
      if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, "");
    }
    out.push({ name: name!.toUpperCase(), params, value: line.slice(colon + 1) });
  }
  return out;
}

const unescapeIcs = (v: string) =>
  v
    .replace(/\\n/gi, "\n")
    .replace(/\\([,;\\])/g, "$1")
    .trim();

/** A DATE or DATE-TIME value: all-day dates and wall-clock times as local times, "Z" times as UTC. */
export function parseDate(value: string, params: Record<string, string> = {}): { date: Date; allDay: boolean } | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m;
  if (h === undefined || params.VALUE === "DATE") return { date: new Date(Number(y), Number(mo) - 1, Number(d)), allDay: true };
  const parts = [Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s ?? 0)] as const;
  return { date: z ? new Date(Date.UTC(...parts)) : new Date(...parts), allDay: false };
}

/** A DURATION (P1D, PT1H30M, P1W) in milliseconds. */
function duration(v: string): number {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim());
  if (!m) return 0;
  const ms = (Number(m[2] ?? 0) * 7 + Number(m[3] ?? 0)) * 86_400_000 + Number(m[4] ?? 0) * 3_600_000 + Number(m[5] ?? 0) * 60_000 + Number(m[6] ?? 0) * 1000;
  return m[1] === "-" ? -ms : ms;
}

/** The events of a calendar file (cancelled ones left out). */
export function parseIcs(text: string): IcsEvent[] {
  const out: IcsEvent[] = [];
  let cur: Prop[] | null = null;
  for (const p of props(text)) {
    if (p.name === "BEGIN" && p.value.toUpperCase() === "VEVENT") cur = [];
    else if (p.name === "END" && p.value.toUpperCase() === "VEVENT" && cur) {
      const e = toEvent(cur);
      if (e) out.push(e);
      cur = null;
    } else cur?.push(p);
  }
  return out;
}

function toEvent(ps: Prop[]): IcsEvent | null {
  const get = (n: string) => ps.find((p) => p.name === n);
  if (get("STATUS")?.value.toUpperCase() === "CANCELLED") return null;
  const ds = get("DTSTART");
  const start = ds ? parseDate(ds.value, ds.params) : null;
  if (!start) return null;
  const de = get("DTEND");
  const endP = de ? parseDate(de.value, de.params) : null;
  const dur = get("DURATION");
  const end = endP?.date ?? new Date(start.date.getTime() + (dur ? duration(dur.value) : start.allDay ? 86_400_000 : 0));
  const rr = get("RRULE");
  const rrule = rr
    ? Object.fromEntries(
        rr.value
          .split(";")
          .map((kv) => kv.split("=") as [string, string])
          .map(([k, v]) => [k.toUpperCase(), v ?? ""]),
      )
    : null;
  const exdates = ps
    .filter((p) => p.name === "EXDATE")
    .flatMap((p) => p.value.split(",").map((v) => parseDate(v, p.params)?.date.getTime() ?? NaN))
    .filter((t) => !Number.isNaN(t));
  const rid = get("RECURRENCE-ID");
  return {
    uid: get("UID")?.value ?? `${start.date.getTime()}-${get("SUMMARY")?.value ?? ""}`,
    summary: unescapeIcs(get("SUMMARY")?.value ?? "(no title)"),
    start: start.date,
    end,
    allDay: start.allDay,
    location: get("LOCATION") ? unescapeIcs(get("LOCATION")!.value) || null : null,
    description: get("DESCRIPTION") ? unescapeIcs(get("DESCRIPTION")!.value).slice(0, 500) || null : null,
    attendees: ps.filter((p) => p.name === "ATTENDEE" && p.params.CN).map((p) => unescapeIcs(p.params.CN!)),
    rrule,
    exdates,
    recurrenceId: rid ? (parseDate(rid.value, rid.params)?.date.getTime() ?? null) : null,
  };
}

const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/** The starts of a recurring event, in order, up to `to` (at most `max`). */
function starts(e: IcsEvent, to: Date, max: number): Date[] {
  if (!e.rrule) return [e.start];
  const r = e.rrule;
  const freq = (r.FREQ ?? "").toUpperCase();
  const interval = Math.max(1, Number(r.INTERVAL ?? 1) || 1);
  const count = r.COUNT ? Number(r.COUNT) : Infinity;
  const until = r.UNTIL ? (parseDate(r.UNTIL)?.date ?? null) : null;
  const last = until && until < to ? until : to;
  const byDay = (r.BYDAY ?? "")
    .split(",")
    .map((d) => DAYS.indexOf(d.replace(/^[+-]?\d+/, "").toUpperCase()))
    .filter((d) => d >= 0);
  const out: Date[] = [];
  const at = (base: Date, days: number) =>
    new Date(base.getFullYear(), base.getMonth(), base.getDate() + days, base.getHours(), base.getMinutes(), base.getSeconds());
  for (let i = 0, n = 0; out.length < max && n < count && i < 20_000; i++) {
    let batch: Date[];
    if (freq === "DAILY") batch = [at(e.start, i * interval)];
    else if (freq === "WEEKLY") {
      const week = at(e.start, i * 7 * interval - e.start.getDay());
      batch = (byDay.length ? byDay : [e.start.getDay()]).sort((a, b) => a - b).map((d) => at(week, d));
    } else if (freq === "MONTHLY")
      batch = [new Date(e.start.getFullYear(), e.start.getMonth() + i * interval, e.start.getDate(), e.start.getHours(), e.start.getMinutes())];
    else if (freq === "YEARLY")
      batch = [new Date(e.start.getFullYear() + i * interval, e.start.getMonth(), e.start.getDate(), e.start.getHours(), e.start.getMinutes())];
    else return [e.start];
    for (const d of batch) {
      if (d < e.start) continue;
      if (d > last || n >= count) return out;
      // a monthly date that doesn't exist that month (the 31st) rolls over: skip it
      if (freq === "MONTHLY" && d.getDate() !== e.start.getDate()) continue;
      n++;
      out.push(d);
    }
  }
  return out;
}

/** The occurrences that overlap [from, to], in time order (at most `max`). */
export function occurrences(events: IcsEvent[], from: Date, to: Date, max = 500): Occurrence[] {
  // one occurrence moved or changed: the override replaces it
  const overridden = new Set(events.filter((e) => e.recurrenceId !== null).map((e) => `${e.uid}@${e.recurrenceId}`));
  const out: Occurrence[] = [];
  for (const e of events) {
    const len = e.end.getTime() - e.start.getTime();
    for (const s of starts(e, to, 5000)) {
      if (e.exdates.includes(s.getTime()) || (e.recurrenceId === null && e.rrule && overridden.has(`${e.uid}@${s.getTime()}`))) continue;
      const end = new Date(s.getTime() + len);
      if (end <= from && !(len === 0 && s >= from)) continue;
      if (s > to) break;
      out.push({ uid: e.uid, summary: e.summary, start: s, end, allDay: e.allDay, location: e.location, description: e.description, attendees: e.attendees });
    }
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime()).slice(0, max);
}

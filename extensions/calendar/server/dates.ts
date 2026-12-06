// Which days a question is about (ROAD.md M45): "today", "tomorrow", "on Friday", "last Monday",
// "this week", "next week", "this month", "next month", "in December", "4 December", "Dec 4",
// "2026-12-04". English only; a question without one is about the next two weeks.

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";

export interface Range {
  from: Date;
  to: Date;
  /** what the question asked for, in words */
  label: string;
}

const day = (d: Date, add = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + add);
const monthIndex = (m: string) => MONTHS.findIndex((x) => x.startsWith(m.toLowerCase().slice(0, 3)));
/** Monday of the week a date is in. */
const monday = (d: Date) => day(d, -((d.getDay() + 6) % 7));

/** A date in a question ("4 December", "Dec 4", "2026-12-04"), this year or the next when it has passed. */
function explicitDate(q: string, now: Date): Date | null {
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(q);
  if (iso) return new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  const dm = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}\\b`, "i").exec(q) ?? null;
  const md = dm ? null : new RegExp(`\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`, "i").exec(q);
  const [d, m] = dm ? [Number(dm[1]), monthIndex(dm[2]!)] : md ? [Number(md[2]), monthIndex(md[1]!)] : [0, -1];
  if (m < 0 || d < 1 || d > 31) return null;
  const date = new Date(now.getFullYear(), m, d);
  return date < day(now, -60) ? new Date(now.getFullYear() + 1, m, d) : date;
}

/** The days a question asks about, or null when it names none. */
export function rangeFor(question: string, now: Date): Range | null {
  const q = question.toLowerCase();
  const today = day(now);
  const one = (d: Date, label: string): Range => ({ from: d, to: day(d, 1), label });
  if (/\btoday\b|\btonight\b|\bthis (?:morning|afternoon|evening)\b/.test(q)) return one(today, "today");
  if (/\btomorrow\b/.test(q)) return one(day(today, 1), "tomorrow");
  if (/\byesterday\b/.test(q)) return one(day(today, -1), "yesterday");
  const wd = new RegExp(`\\b(last|next|this|on)?\\s*(${WEEKDAYS.join("|")})\\b`).exec(q);
  if (wd) {
    const target = WEEKDAYS.indexOf(wd[2]!);
    if (wd[1] === "last") return one(day(today, -((today.getDay() - target + 7) % 7 || 7)), `last ${wd[2]}`);
    let ahead = (target - today.getDay() + 7) % 7;
    if (wd[1] === "next" && ahead === 0) ahead = 7;
    return one(day(today, ahead), wd[1] === "next" ? `next ${wd[2]}` : wd[2]!);
  }
  if (/\bthis week\b/.test(q)) return { from: monday(today), to: day(monday(today), 7), label: "this week" };
  if (/\bnext week\b/.test(q)) return { from: day(monday(today), 7), to: day(monday(today), 14), label: "next week" };
  if (/\blast week\b/.test(q)) return { from: day(monday(today), -7), to: monday(today), label: "last week" };
  if (/\bthis month\b/.test(q))
    return { from: new Date(today.getFullYear(), today.getMonth(), 1), to: new Date(today.getFullYear(), today.getMonth() + 1, 1), label: "this month" };
  if (/\bnext month\b/.test(q))
    return { from: new Date(today.getFullYear(), today.getMonth() + 1, 1), to: new Date(today.getFullYear(), today.getMonth() + 2, 1), label: "next month" };
  const date = explicitDate(question, now);
  if (date) return one(date, date.toDateString());
  const inMonth = new RegExp(`\\b(?:in|during|for)\\s+${MONTH}\\b`, "i").exec(question);
  if (inMonth) {
    const m = monthIndex(inMonth[1]!);
    const y = m < today.getMonth() ? today.getFullYear() + 1 : today.getFullYear();
    return { from: new Date(y, m, 1), to: new Date(y, m + 1, 1), label: MONTHS[m]! };
  }
  return null;
}

// The calendars (ROAD.md M45): calendar.yaml lists them, each with where it comes from (an .ics file
// or a published URL), which projects' chats may see it, and whether its events may go to an online
// model (by default they don't). URLs are fetched when myllama starts and every 30 minutes, files when
// they change. For a question, the events of the days it names (else the next two weeks) and the ones
// its words match become facts the model cites.
import { readCapped } from "@myllama/common/net";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { WebSource } from "@myllama/core";
import type { FactsPart } from "@myllama/extension-api/server";
import { parse as parseYaml, parseDocument } from "yaml";
import { z } from "zod";
import { rangeFor } from "./dates.ts";
import { occurrences, parseIcs, type IcsEvent, type Occurrence } from "./ics.ts";

const NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const HEADER =
  '# Calendars myllama reads (Settings → Calendar). projects: the projects whose chats see it ("*": every chat).\n# online: true lets its events go to online models (masked); by default they stay on this Mac.\n';

const Entry = z.object({
  source: z.string().min(1),
  projects: z.array(z.string()).default([]),
  online: z.boolean().default(false),
});
export type CalendarEntry = z.infer<typeof Entry>;

export interface CalendarInfo extends CalendarEntry {
  name: string;
  /** the source as shown: a URL without its path and query (published URLs carry a secret) */
  shown: string;
  status: "ready" | "loading" | "error";
  error: string | null;
  events: number;
  loadedAt: string | null;
}

interface Loaded {
  entry: CalendarEntry;
  events: IcsEvent[];
  status: CalendarInfo["status"];
  error: string | null;
  loadedAt: string | null;
  mtime: number;
}

const isUrl = (s: string) => /^https?:\/\//i.test(s);
const shownOf = (s: string) => (isUrl(s) ? `${new URL(s).origin}/…` : s);
const STOP = new Set(
  "what when where which have does with from about there their this that will would could should next last week today tomorrow events event calendar meeting meetings appointment appointments please tell show".split(
    " ",
  ),
);

export class Calendars {
  private cals = new Map<string, Loaded>();
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly o: { home: string; dataDir: string; fetch?: typeof fetch; onChange?: () => void }) {}

  get file(): string {
    return join(this.o.home, "calendar.yaml");
  }

  private entries(): Record<string, CalendarEntry> {
    if (!existsSync(this.file)) return {};
    const raw = (parseYaml(readFileSync(this.file, "utf8")) ?? {}) as { calendars?: Record<string, unknown> };
    const out: Record<string, CalendarEntry> = {};
    for (const [name, v] of Object.entries(raw.calendars ?? {})) {
      const r = Entry.safeParse(v ?? {});
      if (NAME.test(name) && r.success) out[name] = r.data;
    }
    return out;
  }

  /** Read calendar.yaml and load every calendar (URLs fetched again). */
  async load(): Promise<void> {
    const entries = this.entries();
    for (const name of [...this.cals.keys()]) if (!(name in entries)) this.cals.delete(name);
    await Promise.all(Object.entries(entries).map(([name, entry]) => this.loadOne(name, entry)));
    this.o.onChange?.();
  }

  /** Fetch URLs again every 30 minutes. */
  start(): void {
    this.timer = setInterval(() => void this.load().catch(() => undefined), 30 * 60_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private path(source: string): string {
    return isAbsolute(source) ? source : join(this.o.home, source);
  }

  private async loadOne(name: string, entry: CalendarEntry): Promise<void> {
    const l: Loaded = this.cals.get(name) ?? { entry, events: [], status: "loading", error: null, loadedAt: null, mtime: 0 };
    l.entry = entry;
    this.cals.set(name, l);
    try {
      let text: string;
      if (isUrl(entry.source)) {
        const cache = join(this.o.dataDir, "calendar", `${name}.ics`);
        try {
          const res = await (this.o.fetch ?? fetch)(entry.source, { signal: AbortSignal.timeout(20_000), headers: { accept: "text/calendar, */*" } });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          // a calendar is small: a body past 20 MB is not one (M28)
          const body = await readCapped(res, 20_000_000);
          if (body.cut) throw new Error("larger than 20 MB, not read");
          text = new TextDecoder().decode(body.bytes);
          mkdirSync(join(this.o.dataDir, "calendar"), { recursive: true });
          writeFileSync(cache, text);
        } catch (err) {
          // offline: the copy from last time
          if (!existsSync(cache)) throw new Error(`couldn't load it: ${(err as Error).message}`);
          text = readFileSync(cache, "utf8");
        }
      } else {
        const p = this.path(entry.source);
        l.mtime = statSync(p).mtimeMs;
        text = readFileSync(p, "utf8");
      }
      if (!/BEGIN:VCALENDAR/i.test(text)) throw new Error("not an iCalendar file");
      l.events = parseIcs(text);
      Object.assign(l, { status: "ready", error: null, loadedAt: new Date().toISOString() });
    } catch (err) {
      Object.assign(l, { status: "error", error: (err as Error).message });
    }
  }

  /** A file calendar that changed since it was read is read again (synchronously: it's local). */
  private fresh(name: string, l: Loaded): void {
    if (isUrl(l.entry.source)) return;
    try {
      const p = this.path(l.entry.source);
      const m = statSync(p).mtimeMs;
      if (m !== l.mtime) {
        l.events = parseIcs(readFileSync(p, "utf8"));
        Object.assign(l, { mtime: m, status: "ready", error: null, loadedAt: new Date().toISOString() });
      }
    } catch (err) {
      Object.assign(l, { status: "error", error: `${name}: ${(err as Error).message}` });
    }
  }

  list(): { file: string; calendars: CalendarInfo[] } {
    return {
      file: this.file,
      calendars: [...this.cals.entries()].map(([name, l]) => ({
        name,
        ...l.entry,
        shown: shownOf(l.entry.source),
        status: l.status,
        error: l.error,
        events: l.events.length,
        loadedAt: l.loadedAt,
      })),
    };
  }

  /** The calendars a project's chats may see (a chat outside projects: only the ones open to every chat). */
  visibleTo(projectId: string | null): string[] {
    return [...this.cals.entries()]
      .filter(([, l]) => l.status === "ready" && (l.entry.projects.includes("*") || (!!projectId && l.entry.projects.includes(projectId))))
      .map(([n]) => n);
  }

  /** Occurrences of a calendar in a window. */
  occurrences(name: string, from: Date, to: Date, max = 200): Occurrence[] {
    const l = this.cals.get(name);
    if (!l) return [];
    this.fresh(name, l);
    return occurrences(l.events, from, to, max);
  }

  /** The facts for a question: per calendar, the events of the days it names and the ones its words match. */
  factsFor(question: string, projectId: string | null, now = new Date()): FactsPart[] {
    const range = rangeFor(question, now);
    const from = range?.from ?? new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const to = range?.to ?? new Date(from.getFullYear(), from.getMonth(), from.getDate() + 14);
    const words = (question.match(/[\p{L}\p{N}]+/gu) ?? []).map((w) => w.toLowerCase()).filter((w) => w.length >= 4 && !STOP.has(w));
    const out: FactsPart[] = [];
    for (const name of this.visibleTo(projectId)) {
      const l = this.cals.get(name)!;
      const inRange = this.occurrences(name, from, to, 40);
      // events the question's words name, a half year back and a year ahead
      const matched = words.length
        ? this.occurrences(name, new Date(now.getTime() - 183 * 86_400_000), new Date(now.getTime() + 366 * 86_400_000), 2000).filter((e) =>
            words.some((w) => [e.summary, e.location, e.description, ...e.attendees].some((f) => f?.toLowerCase().includes(w))),
          )
        : [];
      // a recurring event once: its next occurrence (else its last one)
      const once = new Map<string, Occurrence>();
      for (const e of matched) {
        const had = once.get(e.uid);
        if (!had || (had.end < now && e.start > had.start) || (e.start >= now && e.start < had.start)) once.set(e.uid, e);
      }
      const nearest = [...once.values()].slice(0, 15);
      const all = [...inRange, ...nearest.filter((m) => !inRange.some((r) => r.uid === m.uid && r.start.getTime() === m.start.getTime()))].sort(
        (a, b) => a.start.getTime() - b.start.getTime(),
      );
      const part = factsPart(name, l.entry, all, range?.label ?? "the next two weeks", this.path(l.entry.source));
      if (part) out.push(part);
    }
    return out;
  }

  /** Add or change a calendar. */
  save(name: string, entry: CalendarEntry): void {
    if (!NAME.test(name)) throw new Error("the name may only have lower-case letters, digits, - and _ (up to 32)");
    if (!isUrl(entry.source) && !existsSync(this.path(entry.source))) throw new Error(`no file ${entry.source}`);
    this.edit((doc) =>
      doc.setIn(["calendars", name], doc.createNode({ source: entry.source, projects: entry.projects, ...(entry.online ? { online: true } : {}) })),
    );
  }

  remove(name: string): void {
    this.edit((doc) => doc.deleteIn(["calendars", name]));
  }

  private edit(change: (doc: ReturnType<typeof parseDocument>) => void): void {
    const doc = parseDocument(existsSync(this.file) ? readFileSync(this.file, "utf8") : `${HEADER}calendars: {}\n`);
    if (!doc.has("calendars") || doc.get("calendars") === null) doc.set("calendars", doc.createNode({}));
    change(doc);
    const cals = doc.get("calendars", true) as { flow?: boolean } | undefined;
    if (cals && typeof cals === "object") cals.flow = false;
    writeFileSync(this.file, String(doc));
  }
}

const fmtDay = (d: Date) => d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const fmtTime = (d: Date) => d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** One line per event, each its own source. Null when there's nothing to say (an empty range is said, so "nothing on Friday" can be answered). */
export function factsPart(name: string, entry: CalendarEntry, events: Occurrence[], label: string, path: string): FactsPart | null {
  const sources: WebSource[] = [];
  const lines = events.slice(0, 30).map((e) => {
    const when = e.allDay
      ? `${fmtDay(e.start)}${e.end.getTime() - e.start.getTime() > 86_400_000 ? ` to ${fmtDay(new Date(e.end.getTime() - 1))}` : ""}, all day`
      : `${fmtDay(e.start)}, ${fmtTime(e.start)}–${fmtTime(e.end)}`;
    const extra = [e.location ? `at ${e.location}` : null, e.attendees.length ? `with ${e.attendees.slice(0, 6).join(", ")}` : null].filter(Boolean).join("; ");
    const note = e.description ? ` Notes: ${e.description.replace(/\s+/g, " ").slice(0, 160)}` : "";
    const n = sources.push({
      title: `${name} calendar: ${e.summary}, ${fmtDay(e.start)}`,
      url: isUrl(entry.source) ? "#calendar" : `file://${path}`,
      snippet: `${when}: ${e.summary}${extra ? ` (${extra})` : ""}`,
    });
    return `- ${when}: ${e.summary}${extra ? ` (${extra})` : ""}.${note} [[g${n}]]`;
  });
  // nothing on those days is a fact too, with a source to cite
  const none = events.length
    ? ""
    : ` [[g${sources.push({ title: `${name} calendar, ${label}`, url: isUrl(entry.source) ? "#calendar" : `file://${path}`, snippet: "no events" })}]]`;
  const head = `Events in the ${name} calendar for ${label}${events.length ? "" : ": none"}.${none}`;
  const text = [head, ...lines].join("\n");
  return {
    title: `Calendar (${name})`,
    text,
    items: [{ label: `${name} calendar (${events.length} events)`, tokens: Math.ceil(text.length / 4) }],
    sources,
    entities: [],
    local: !entry.online,
  };
}

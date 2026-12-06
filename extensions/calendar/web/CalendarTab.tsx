// Settings → Calendar (ROAD.md M45): calendars from .ics files or published URLs, the projects whose
// chats see them, and whether their events may go to online models.
import type { ProjectSummary } from "@myllama/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { json, request } from "@myllama/ui/request";
import { btnPrimarySm, btnSm, input, Switch } from "@myllama/ui/ui";

interface CalendarInfo {
  name: string;
  source: string;
  shown: string;
  projects: string[];
  online: boolean;
  status: "ready" | "loading" | "error";
  error: string | null;
  events: number;
  loadedAt: string | null;
}
type View = { file: string; calendars: CalendarInfo[] };
type Upcoming = { events: Array<{ summary: string; start: string; allDay: boolean; location: string | null }> };

const base = "/api/ext/calendar";
const api = {
  list: () => request<View>(base),
  save: (b: { name: string; source: string; projects: string[]; online: boolean }) => request<View>(base, json("POST", b)),
  remove: (name: string) => request<View>(`${base}/${encodeURIComponent(name)}`, { method: "DELETE" }),
  refresh: (name: string) => request<View>(`${base}/${encodeURIComponent(name)}/refresh`, { method: "POST" }),
  upcoming: (name: string) => request<Upcoming>(`${base}/${encodeURIComponent(name)}/upcoming`),
  projects: () => request<ProjectSummary[]>("/api/projects"),
};

function Projects({ chosen, all, onChange }: { chosen: string[]; all: ProjectSummary[]; onChange: (p: string[]) => void }) {
  const toggle = (id: string, on: boolean) => onChange(on ? [...chosen.filter((x) => x !== id), id] : chosen.filter((x) => x !== id));
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
      <label className="flex items-center gap-1">
        <input type="checkbox" checked={chosen.includes("*")} onChange={(e) => toggle("*", e.target.checked)} />
        every chat
      </label>
      {all.map((p) => (
        <label key={p.id} className="flex items-center gap-1">
          <input type="checkbox" checked={chosen.includes(p.id)} disabled={chosen.includes("*")} onChange={(e) => toggle(p.id, e.target.checked)} />
          {p.name}
        </label>
      ))}
    </div>
  );
}

function Card({ c, projects, onError }: { c: CalendarInfo; projects: ProjectSummary[]; onError: (e: string | null) => void }) {
  const qc = useQueryClient();
  const next = useQuery({ queryKey: ["calendar-upcoming", c.name, c.loadedAt], queryFn: () => api.upcoming(c.name), enabled: c.status === "ready" });
  const run = (f: () => Promise<View>) => {
    onError(null);
    f()
      .then((v) => qc.setQueryData(["calendars"], v))
      .catch((e: Error) => onError(e.message));
  };
  const save = (patch: Partial<CalendarInfo>) =>
    run(() => api.save({ name: c.name, source: c.source, projects: patch.projects ?? c.projects, online: patch.online ?? c.online }));
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-neutral-200 p-3 dark:border-neutral-800">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{c.name}</span>
        <span
          className={`rounded-full px-2 py-0.5 text-xs ${c.status === "ready" ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300" : "bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300"}`}
        >
          {c.status === "ready" ? `${c.events} events` : c.status === "error" ? "Problem" : "Loading"}
        </span>
        <span className="flex-1" />
        <button type="button" className={btnSm} onClick={() => run(() => api.refresh(c.name))}>
          Read again
        </button>
        <button type="button" className="text-xs text-neutral-400 hover:text-red-600" onClick={() => run(() => api.remove(c.name))}>
          Remove
        </button>
      </div>
      <div className="text-xs text-neutral-500">{c.shown}</div>
      {c.error && <div className="text-sm text-amber-700 dark:text-amber-400">{c.error}</div>}
      <Projects chosen={c.projects} all={projects} onChange={(p) => save({ projects: p })} />
      <label className="flex items-center gap-2 text-xs text-neutral-600 dark:text-neutral-400">
        <Switch on={c.online} onChange={(v) => save({ online: v })} label={`${c.name}: online models`} />
        {c.online ? "Its events may go to online models (masked)" : "Kept on this Mac: online models don't get its events"}
      </label>
      {!!next.data?.events.length && (
        <ul className="text-xs text-neutral-600 dark:text-neutral-400">
          {next.data.events.slice(0, 5).map((e) => (
            <li key={`${e.summary}${e.start}`}>
              {new Date(e.start).toLocaleString(undefined, e.allDay ? { dateStyle: "medium" } : { dateStyle: "medium", timeStyle: "short" })} · {e.summary}
              {e.location ? ` · ${e.location}` : ""}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function CalendarTab() {
  const cals = useQuery({ queryKey: ["calendars"], queryFn: api.list });
  const projects = useQuery({ queryKey: ["projects"], queryFn: api.projects });
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", source: "" });
  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-neutral-500">
        Calendars from an .ics file or a published calendar address (Apple Calendar, Google and Outlook can publish one). In the projects you tick, the events a
        question is about (the days it names, else the next two weeks, and the ones its words match) become facts the model cites. By default they stay on this
        Mac.
      </p>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {cals.data?.calendars.map((c) => (
        <Card key={c.name} c={c} projects={projects.data ?? []} onError={setError} />
      ))}
      <form
        className="flex flex-col gap-2 rounded-xl border border-dashed border-neutral-300 p-3 dark:border-neutral-700"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          api
            .save({ name: form.name.trim(), source: form.source.trim(), projects: [], online: false })
            .then((v) => {
              qc.setQueryData(["calendars"], v);
              setForm({ name: "", source: "" });
            })
            .catch((err: Error) => setError(err.message));
        }}
      >
        <div className="font-medium">Add a calendar</div>
        <div className="flex flex-wrap gap-2">
          <input
            className={`${input} w-40`}
            placeholder="name, e.g. personal"
            aria-label="Calendar name"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
          <input
            className={`${input} min-w-0 flex-1`}
            placeholder="https://…/calendar.ics or a file"
            aria-label="Calendar file or address"
            value={form.source}
            onChange={(e) => setForm({ ...form, source: e.target.value })}
          />
          <button type="submit" className={btnPrimarySm} disabled={!form.name.trim() || !form.source.trim()}>
            Add
          </button>
        </div>
        <div className="text-xs text-neutral-500">Then tick the projects whose chats may see it. Kept in {cals.data?.file ?? "calendar.yaml"}.</div>
      </form>
    </div>
  );
}

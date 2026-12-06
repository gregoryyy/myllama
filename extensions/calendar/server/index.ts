// Calendar (ROAD.md M45): calendars from .ics files or published URLs, as an extension that uses only
// the extension API. In the projects a calendar is open to, the events a question is about become
// facts the model cites; they stay on this Mac (left out for online models) unless the calendar says
// otherwise. Routes, under /api/ext/calendar:
//   GET    /                    the calendars and how they loaded
//   POST   /                    {name, source, projects, online}  add or change one
//   DELETE /:name
//   POST   /:name/refresh       read it again
//   GET    /:name/upcoming      its next events (for Settings)
import type { Context } from "hono";
import { z } from "zod";
import { HttpError, parse, withErrors } from "@myllama/extension-api/http";
import { defineExtension } from "@myllama/extension-api/server";
import { Calendars } from "./calendars.ts";

const Save = z.object({
  name: z.string().min(1).max(32),
  source: z.string().trim().min(1).max(2000),
  projects: z.array(z.string().min(1).max(64)).max(100).default([]),
  online: z.boolean().default(false),
});

let cals: Calendars;

export default defineExtension({
  init(ctx) {
    cals = new Calendars({ home: ctx.home, dataDir: ctx.dataDir, onChange: () => ctx.broadcast({ type: "config_changed" }) });
    void cals.load().then(() => cals.start());
  },
  hooks: () => ({
    // the events a question is about, for the chats of the projects a calendar is open to
    context: (s) => {
      if (!s.query?.trim()) return null;
      const facts = cals.factsFor(s.query, s.projectId);
      return facts.length ? { facts } : null;
    },
  }),
  stop: () => cals.stop(),
  routes(app, ctx) {
    const route = (fn: (c: Context) => Promise<unknown>) => (c: Context) => withErrors<null>(async (c) => c.json(await fn(c)))(c, null);
    const fails = (fn: () => void) => {
      try {
        fn();
      } catch (err) {
        throw new HttpError(400, (err as Error).message);
      }
    };
    app.get(
      "/",
      route(async () => cals.list()),
    );
    app.post(
      "/",
      route(async (c) => {
        const b = await parse(c, Save);
        for (const p of b.projects) if (p !== "*" && !ctx.projects.exists(p)) throw new HttpError(400, `no project ${p}`);
        fails(() => cals.save(b.name, { source: b.source, projects: b.projects, online: b.online }));
        await cals.load();
        return cals.list();
      }),
    );
    app.delete(
      "/:name",
      route(async (c) => {
        cals.remove(c.req.param("name")!);
        await cals.load();
        return cals.list();
      }),
    );
    app.post(
      "/:name/refresh",
      route(async () => {
        await cals.load();
        return cals.list();
      }),
    );
    app.get(
      "/:name/upcoming",
      route(async (c) => {
        const now = new Date();
        const list = cals.occurrences(c.req.param("name")!, now, new Date(now.getTime() + 60 * 86_400_000), 10);
        return {
          events: list.map((e) => ({ summary: e.summary, start: e.start.toISOString(), end: e.end.toISOString(), allDay: e.allDay, location: e.location })),
        };
      }),
    );
  },
});

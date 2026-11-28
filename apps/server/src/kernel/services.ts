// Local services (DESIGN.md §10.2): processes myllama starts and watches (the Python worker, MCP
// servers), relies on (Ollama, the agent CLIs) or runs per use (whisper-cli). One contract, so
// Settings → Services can show them all and restart the ones myllama manages.
import type { ServiceInfo } from "@myllama/core";
import type { Hono } from "hono";

export interface Service {
  id: string;
  title: string;
  kind: ServiceInfo["kind"];
  status():
    | Promise<Omit<ServiceInfo, "id" | "title" | "kind" | "feature" | "canRestart">>
    | Omit<ServiceInfo, "id" | "title" | "kind" | "feature" | "canRestart">;
  restart?(): Promise<void> | void;
  stop?(): Promise<void> | void;
}

export class ServiceRegistry {
  private items: Array<{ service: Service; feature: string }> = [];

  add(service: Service, feature: string): void {
    if (this.items.some((x) => x.service.id === service.id)) throw new Error(`service ${service.id} is registered twice`);
    this.items.push({ service, feature });
  }

  get(id: string): Service | undefined {
    return this.items.find((x) => x.service.id === id)?.service;
  }

  ids(feature: string): string[] {
    return this.items.filter((x) => x.feature === feature).map((x) => x.service.id);
  }

  async list(): Promise<ServiceInfo[]> {
    return Promise.all(
      this.items.map(async ({ service: s, feature }) => {
        let st: Awaited<ReturnType<Service["status"]>>;
        try {
          st = await s.status();
        } catch (err) {
          st = { state: "unavailable", detail: (err as Error).message };
        }
        return { id: s.id, title: s.title, kind: s.kind, feature, canRestart: !!s.restart, ...st };
      }),
    );
  }

  /** Stop the managed ones (on exit). */
  async stopAll(): Promise<void> {
    for (const { service } of [...this.items].reverse()) {
      try {
        await service.stop?.();
      } catch {
        /* exiting anyway */
      }
    }
  }
}

export function mountServiceRoutes(app: Hono, services: ServiceRegistry): void {
  app.get("/api/services", async (c) => c.json(await services.list()));
  app.post("/api/services/:id/restart", async (c) => {
    const s = services.get(c.req.param("id"));
    if (!s) return c.json({ error: "no such service" }, 404);
    if (!s.restart) return c.json({ error: `${s.title} isn't started by myllama, so it can't be restarted here` }, 400);
    await s.restart();
    return c.json(await services.list());
  });
}

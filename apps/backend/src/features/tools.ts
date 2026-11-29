// Skills (DESIGN.md §6.4) and MCP servers (§5.5): what models can load or call besides the built-in tools.
import { join } from "node:path";
import { broadcast } from "@myllama/kernel/events";
import type { Feature } from "../kernel/feature.ts";
import { Mcp } from "../mcp.ts";
import { mountMcpRoutes } from "../routes/mcpRoutes.ts";
import { PROJECTS_DIR } from "../projects.ts";
import { mountSkillRoutes } from "../routes/skillRoutes.ts";
import { Skills } from "../skills.ts";

export const skillsFeature: Feature = {
  id: "skills",
  title: "Skills",
  init(k) {
    const skills = new Skills(
      () => Skills.defaultSources({ claude: k.settings.config.skills.claude }),
      () => k.settings.config.skills.disabled,
      (id) => join(PROJECTS_DIR, id, "skills"),
      () => broadcast({ type: "skills_changed" }),
    );
    k.skills = skills;
    skills.watch();
    let key = JSON.stringify(k.settings.config.skills);
    k.settings.on("change", () => {
      const next = JSON.stringify(k.settings.config.skills);
      if (next !== key) {
        key = next;
        skills.invalidate();
        skills.watch();
      }
    });
  },
  routes: (app, k) => mountSkillRoutes(app, { skills: k.skills, store: k.store, settings: k.settings, projectExists: (id) => k.projects.exists(id) }),
};

export const mcpFeature: Feature = {
  id: "mcp",
  title: "MCP servers",
  init(k) {
    k.mcp = new Mcp({ resolve: (ref) => k.secrets.resolve(ref).value, onChange: () => broadcast({ type: "mcp_changed" }) });
    void k.mcp.load().then(() => k.mcp.watch());
  },
  services: (k) => [
    {
      id: "mcp",
      title: "MCP servers",
      kind: "managed",
      status: () => {
        const list = k.mcp.list(k.settings.config.toolPolicies);
        const on = list.servers.filter((s) => s.enabled);
        if (!on.length) return { state: "off", detail: list.error ?? (list.servers.length ? "all turned off" : "none set up (Settings → MCP)") };
        const ready = on.filter((s) => s.status === "ready").length;
        const failed = on.filter((s) => s.status === "error");
        const starting = on.some((s) => s.status === "starting");
        return {
          state: failed.length === on.length ? "unavailable" : starting ? "starting" : "ready",
          detail: `${ready} of ${on.length} running${failed.length ? `; failed: ${failed.map((s) => s.name).join(", ")}` : ""}`,
          capabilities: on.filter((s) => s.status === "ready").map((s) => s.name),
        };
      },
      restart: async () => {
        for (const s of k.mcp.list(k.settings.config.toolPolicies).servers) if (s.enabled) await k.mcp.restart(s.name);
      },
      stop: () => k.mcp.close(),
    },
  ],
  routes: (app, k) => mountMcpRoutes(app, { mcp: k.mcp, policies: () => k.settings.config.toolPolicies }),
};

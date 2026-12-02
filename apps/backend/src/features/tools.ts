// Skills (DESIGN.md §3.4) and MCP servers (§10): what models can load or call besides the built-in tools.
import { join } from "node:path";
import { broadcast } from "@myllama/kernel/events";
import type { Feature } from "../kernel/feature.ts";
import { Mcp } from "../mcp.ts";
import { OAUTH_CALLBACK_PATH } from "../mcpAuth.ts";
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
      // a project's own switches (M32)
      (id) => (k.projects.exists(id) ? (k.projects.get(id).skills ?? null) : null),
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
  routes: (app, k) =>
    mountSkillRoutes(app, {
      skills: k.skills,
      store: k.store,
      settings: k.settings,
      projectExists: (id) => k.projects.exists(id),
      setProjectSkill: (id, name, on) => k.projects.update(id, { skills: projectSkillSwitch(k.projects.get(id).skills, name, on) }),
    }),
};

export const mcpFeature: Feature = {
  id: "mcp",
  title: "MCP servers",
  init(k) {
    k.mcp = new Mcp({
      resolve: (ref) => k.secrets.resolve(ref).value,
      onChange: () => broadcast({ type: "mcp_changed" }),
      // OAuth for HTTP servers (M32): tokens in the secret store, the provider sends you back to this server
      oauth: { secrets: k.secrets, callback: `http://localhost:${k.settings.config.port}${OAUTH_CALLBACK_PATH}` },
    });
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
  routes: (app, k) => mountMcpRoutes(app, { mcp: k.mcp, policies: () => k.settings.config.toolPolicies, uploads: k.uploads }),
};

/** A project's skill switches with one changed: on, off, or (null) back to the global switch. */
export function projectSkillSwitch(cur: { off: string[]; on: string[] } | undefined, name: string, on: boolean | null): { off: string[]; on: string[] } {
  const off = (cur?.off ?? []).filter((n) => n !== name);
  const yes = (cur?.on ?? []).filter((n) => n !== name);
  if (on === true) yes.push(name);
  if (on === false) off.push(name);
  return { off: off.sort(), on: yes.sort() };
}

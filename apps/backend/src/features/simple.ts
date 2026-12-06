// Features that only add endpoints (and a service or two): settings and files, projects, the canvas,
// stats, uploads, search across chats, Ollama management, agents.
import { mountAgentRoutes } from "../routes/agentRoutes.ts";
import { mountDocumentRoutes } from "../routes/documentRoutes.ts";
import { mountFileRoutes, watchHome } from "../files.ts";
import type { Feature } from "../kernel/feature.ts";
import type { Service } from "@myllama/kernel/services";
import { mountOllamaRoutes } from "../routes/ollamaRoutes.ts";
import { mountProjectRoutes } from "../routes/projectRoutes.ts";
import type { Providers } from "../providers.ts";
import { mountSettingsRoutes } from "../routes/settingsRoutes.ts";
import { mountStatsRoutes } from "../routes/statsRoutes.ts";
import { mountUploadRoutes } from "../routes/uploadRoutes.ts";
import { inside, runShell, walk, workspaceTools } from "@myllama/agents/workspace";
import { skillScriptTool } from "@myllama/agents/sandbox";
import { readFileSync, realpathSync } from "node:fs";
import { checkCall } from "@myllama/agents/guardrails";
import type { RuleFiring } from "@myllama/core";
import { z } from "zod";
import { parse } from "@myllama/extension-api/http";

export const settingsFeature: Feature = {
  id: "settings",
  title: "Settings and files",
  init: () => {
    watchHome();
  },
  routes: (app, k) => {
    mountSettingsRoutes(app, k.settings, k.secrets, k.providers);
    mountFileRoutes(app, k.store);
  },
};

export const projectsFeature: Feature = {
  id: "projects",
  title: "Projects",
  routes: (app, k) => mountProjectRoutes(app, k.projects, k.store),
};

export const canvasFeature: Feature = {
  id: "canvas",
  title: "Canvas documents",
  routes: (app, k) => mountDocumentRoutes(app, { store: k.store, documents: k.documents, projectDocs: k.projectDocs, projects: k.projects }),
};

export const statsFeature: Feature = {
  id: "stats",
  title: "Usage, cost and budgets",
  routes: (app, k) => mountStatsRoutes(app, { store: k.store, stats: k.stats, settings: k.settings }),
};

/** Attachments, and the Python worker that extracts them (and runs GLiNER when name detection asks for it). */
export const uploadsFeature: Feature = {
  id: "uploads",
  title: "Files and extraction",
  services: (k) => [
    {
      id: "python-worker",
      title: "Python worker",
      kind: "managed",
      status: () => {
        const st = k.worker.status;
        const caps = st.capabilities;
        return {
          state: st.state,
          detail:
            st.detail ??
            (st.state === "ready" ? `Extraction${caps?.ocr ? ", OCR" : ""}${caps?.ner ? `, ${caps.ner}` : ""}${caps?.tts ? `, ${caps.tts}` : ""}` : undefined),
          capabilities: caps
            ? [caps.pdf && "pdf", caps.office && "office", caps.ocr && "ocr", caps.ner && "ner", caps.tts && "tts"].filter((x): x is string => !!x)
            : undefined,
        };
      },
      restart: () => k.worker.restart(),
      stop: () => k.worker.stop(),
    },
  ],
  routes: (app, k) => mountUploadRoutes(app, k.uploads, k.worker),
};

export const chatSearchFeature: Feature = {
  id: "chat-search",
  title: "Search across chats",
  optional: true,
  routes: (app, k) => {
    app.get("/api/chats/search", (c) => c.json(k.store.searchChats(c.req.query("q") ?? "", 30, (match) => k.hooks.chatSearch(match))));
  },
};

/** A provider that runs on its own (Ollama, an agent CLI), shown as a service. */
function providerService(providers: Providers, id: string, title: string): Service {
  return {
    id,
    title,
    kind: "external",
    status: async () => {
      if (!providers.ids().includes(id)) return { state: "off", detail: "not set up" };
      const s = await providers.status(id);
      return s.available
        ? { state: "ready", detail: s.version ? `version ${s.version}` : undefined }
        : { state: s.error === "disabled" ? "off" : "unavailable", detail: s.error };
    },
  };
}

export const ollamaFeature: Feature = {
  id: "ollama",
  title: "Local models (Ollama)",
  services: (k) => [providerService(k.providers, "ollama", "Ollama")],
  routes: (app, k) => mountOllamaRoutes(app, k.providers),
};

export const agentsFeature: Feature = {
  id: "agents",
  title: "Subscriptions and agent mode",
  // agent mode for any model that calls tools: the chat's folder as a workspace (M22)
  // the workspace tools, and skill scripts in the sandbox (M32)
  tools: () => [...workspaceTools(), skillScriptTool()],
  // guardrails (M22): the folder, commands and hosts, for myllama's tools in every chat
  hooks: (k) => ({
    before_tool: ({ conversation, call }) => {
      const why = checkCall(k.settings.config.guardrails, conversation.agent?.cwd ?? null, call);
      if (!why) return;
      const firing: RuleFiring = {
        rule: "Guardrail",
        source: "config.yaml guardrails",
        event: "before_tool",
        action: "block",
        detail: `Blocked ${call.name}: ${why}`,
        tool: call.name,
        conversationId: conversation.id,
        at: new Date().toISOString(),
      };
      return { block: `${why} (a guardrail)`, firings: [firing] };
    },
  }),
  services: (k) => [
    providerService(k.providers, "claude-code", "Claude Code"),
    providerService(k.providers, "codex", "Codex CLI"),
    providerService(k.providers, "vibe", "Mistral Vibe"),
  ],
  routes: (app, k) => {
    mountAgentRoutes(app, k.store);
    // the workspace pane (M22): the chat's folder, a file in it, and your own commands there
    const folderOf = (id: string) => k.store.getConversation(id)?.agent?.cwd ?? null;
    app.get("/api/conversations/:id/workspace/files", (c) => {
      const cwd = folderOf(c.req.param("id"));
      if (!cwd) return c.json({ error: "this chat has no working folder" }, 404);
      try {
        return c.json({ cwd, files: walk(realpathSync(cwd), realpathSync(cwd), 3000) });
      } catch (err) {
        return c.json({ error: (err as Error).message }, 400);
      }
    });
    app.get("/api/conversations/:id/workspace/file", (c) => {
      const cwd = folderOf(c.req.param("id"));
      if (!cwd) return c.json({ error: "this chat has no working folder" }, 404);
      const p = inside(cwd, c.req.query("path") ?? "");
      if ("error" in p) return c.json({ error: p.error }, 400);
      try {
        const buf = readFileSync(p.abs);
        if (buf.length > 2_000_000) return c.json({ error: "the file is too big to show" }, 400);
        if (buf.subarray(0, 4096).includes(0)) return c.json({ error: "not a text file" }, 400);
        return c.json({ path: p.rel, text: buf.toString("utf8") });
      } catch (err) {
        return c.json({ error: (err as Error).message }, 404);
      }
    });
    app.post("/api/conversations/:id/workspace/run", async (c) => {
      const cwd = folderOf(c.req.param("id"));
      if (!cwd) return c.json({ error: "this chat has no working folder" }, 404);
      const body = await parse(c, z.object({ command: z.string().max(20_000) }), "no command");
      const command = body.command.trim();
      if (!command) return c.json({ error: "no command" }, 400);
      const r = await runShell(command, realpathSync(cwd), 120, c.req.raw.signal);
      return c.json({ command, output: r.out.slice(-60_000), code: r.code, timedOut: r.timedOut });
    });
  },
};

// Features that only add endpoints (and a service or two): settings and files, projects, the canvas,
// stats, uploads, stars, search across chats, voice, Ollama management, agents.
import { mountAgentRoutes } from "../agentRoutes.ts";
import { mountDocumentRoutes } from "../documentRoutes.ts";
import { mountFileRoutes, watchHome } from "../files.ts";
import type { Feature } from "../kernel/feature.ts";
import type { Service } from "../kernel/services.ts";
import { mountOllamaRoutes } from "../ollamaRoutes.ts";
import { mountProjectRoutes } from "../projectRoutes.ts";
import type { Providers } from "../providers.ts";
import { mountSettingsRoutes } from "../settingsRoutes.ts";
import { mountStarRoutes } from "../starRoutes.ts";
import { mountStatsRoutes } from "../statsRoutes.ts";
import { mountUploadRoutes } from "../uploadRoutes.ts";
import { mountVoiceRoutes, Voice } from "../voice.ts";
import { workspaceTools } from "../workspace.ts";
import { checkCall } from "../guardrails.ts";
import type { RuleFiring } from "@myllama/core";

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
          detail: st.detail ?? (st.state === "ready" ? `Extraction${caps?.ocr ? ", OCR" : ""}${caps?.ner ? `, ${caps.ner}` : ""}` : undefined),
          capabilities: caps ? [caps.pdf && "pdf", caps.office && "office", caps.ocr && "ocr", caps.ner && "ner"].filter((x): x is string => !!x) : undefined,
        };
      },
      restart: () => k.worker.restart(),
      stop: () => k.worker.stop(),
    },
  ],
  routes: (app, k) => mountUploadRoutes(app, k.uploads, k.worker),
};

export const starsFeature: Feature = {
  id: "stars",
  title: "Starred answers",
  optional: true,
  routes: (app, k) => mountStarRoutes(app, { store: k.store }),
};

export const chatSearchFeature: Feature = {
  id: "chat-search",
  title: "Search across chats",
  optional: true,
  routes: (app, k) => {
    app.get("/api/chats/search", (c) => c.json(k.store.searchChats(c.req.query("q") ?? "")));
  },
};

export function voiceFeature(): Feature {
  let voice: Voice;
  return {
    id: "voice",
    title: "Voice",
    optional: true,
    init: (k) => {
      voice = new Voice(() => k.settings.config.voice);
    },
    services: () => [
      {
        id: "whisper",
        title: "whisper.cpp (dictation)",
        kind: "command",
        status: () => {
          const d = voice.status().dictation;
          return { state: d.available ? "ready" : "unavailable", detail: d.available ? `${d.model}, language ${d.language}` : (d.problem ?? undefined) };
        },
      },
    ],
    routes: (app) => mountVoiceRoutes(app, voice),
  };
}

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
  tools: () => workspaceTools(),
  // guardrails (M22): the folder, commands and hosts, for myllama's tools in every chat
  hooks: (k) => ({
    before_tool: ({ conversation, call }) => {
      const why = checkCall(k.settings.config.guardrails, conversation.agent?.cwd ?? null, call);
      if (!why) return;
      const firing: RuleFiring = { rule: "Guardrail", source: "config.yaml guardrails", event: "before_tool", action: "block", detail: `Blocked ${call.name}: ${why}`, tool: call.name, conversationId: conversation.id, at: new Date().toISOString() };
      return { block: `${why} (a guardrail)`, firings: [firing] };
    },
  }),
  services: (k) => [
    providerService(k.providers, "claude-code", "Claude Code"),
    providerService(k.providers, "codex", "Codex CLI"),
    providerService(k.providers, "vibe", "Mistral Vibe"),
  ],
  routes: (app, k) => mountAgentRoutes(app, k.store),
};

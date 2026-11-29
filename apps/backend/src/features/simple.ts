// Features that only add endpoints (and a service or two): settings and files, projects, the canvas,
// stats, uploads, stars, search across chats, voice, Ollama management, agents.
import { mountAgentRoutes } from "../routes/agentRoutes.ts";
import { mountDocumentRoutes } from "../routes/documentRoutes.ts";
import { mountFileRoutes, watchHome } from "../files.ts";
import type { Feature } from "../kernel/feature.ts";
import type { Service } from "@myllama/kernel/services";
import { mountOllamaRoutes } from "../routes/ollamaRoutes.ts";
import { mountProjectRoutes } from "../routes/projectRoutes.ts";
import type { Providers } from "../providers.ts";
import { mountSettingsRoutes } from "../routes/settingsRoutes.ts";
import { mountStarRoutes } from "../routes/starRoutes.ts";
import { mountStatsRoutes } from "../routes/statsRoutes.ts";
import { mountUploadRoutes } from "../routes/uploadRoutes.ts";
import { KOKORO_DIR, kokoroFiles, mountVoiceRoutes, Voice, type Speaker } from "../voice.ts";
import { inside, runShell, walk, workspaceTools } from "@myllama/agents/workspace";
import { readFileSync, realpathSync } from "node:fs";
import { checkCall } from "@myllama/agents/guardrails";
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
          detail: st.detail ?? (st.state === "ready" ? `Extraction${caps?.ocr ? ", OCR" : ""}${caps?.ner ? `, ${caps.ner}` : ""}${caps?.tts ? `, ${caps.tts}` : ""}` : undefined),
          capabilities: caps ? [caps.pdf && "pdf", caps.office && "office", caps.ocr && "ocr", caps.ner && "ner", caps.tts && "tts"].filter((x): x is string => !!x) : undefined,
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
      // Kokoro runs in the Python worker once its model files are there (M24)
      k.worker.addExtras(() => (kokoroFiles() ? ["tts"] : []));
      const speaker: Speaker = {
        problem: () =>
          !kokoroFiles()
            ? `Kokoro's model files aren't in ${KOKORO_DIR} (kokoro-v1.0.onnx and voices-v1.0.bin from the kokoro-onnx releases).`
            : k.worker.status.state === "starting"
              ? "The Python worker is starting (the first start installs Kokoro)."
              : !k.worker.ready
                ? `The Python worker isn't running${k.worker.status.detail ? `: ${k.worker.status.detail}` : ""}.`
                : !k.worker.tts
                  ? "The Python worker runs without Kokoro: restart it (Settings → Services)."
                  : null,
        detail: () => k.worker.status.capabilities?.tts ?? null,
        voices: async () => (await k.worker.voices()).voices,
        speak: async (text, v, speed) => new Uint8Array(Buffer.from((await k.worker.speak(text, v, speed)).wav, "base64")),
      };
      voice = new Voice(() => k.settings.config.voice, undefined, speaker);
    },
    services: () => [
      {
        id: "whisper",
        title: "whisper.cpp (dictation)",
        kind: "command",
        status: () => {
          const d = voice.status().dictation;
          return { state: d.available ? "ready" : "unavailable", detail: d.available ? `${d.model}, language ${d.language}${d.vad ? `, ${d.vad}` : ""}` : (d.problem ?? undefined) };
        },
      },
      {
        id: "kokoro",
        title: "Kokoro (voices)",
        kind: "command",
        status: () => {
          const p = voice.speaker?.problem() ?? null;
          return { state: p ? "unavailable" : "ready", detail: p ?? voice.speaker?.detail() ?? undefined };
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
      const body = (await c.req.json().catch(() => null)) as { command?: unknown } | null;
      const command = typeof body?.command === "string" ? body.command.trim() : "";
      if (!command) return c.json({ error: "no command" }, 400);
      const r = await runShell(command, realpathSync(cwd), 120, c.req.raw.signal);
      return c.json({ command, output: r.out.slice(-60_000), code: r.code, timedOut: r.timedOut });
    });
  },
};

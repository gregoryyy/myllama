// Settings service (ARCH.md §3): ~/.myllama/{config,providers,models}.yaml.
// - One zod schema per file; objects are loose so keys from later milestones (search, library…) survive.
// - The Settings page writes through apply(): edits the YAML document in place (comments kept),
//   validates the result, then writes atomically. Invalid files never take effect: the last good
//   config stays in use and the error is reported.
// - A directory watcher reloads on external edits and emits "change".
import { yamlProblems } from "./yamlCheck.ts";
import type { Guardrails } from "@myllama/agents/guardrails";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, renameSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { parseDocument } from "yaml";
import { z } from "zod";
import { EFFORTS, type ConfigFileName, type Effort, type SettingsOp } from "@myllama/core";

import { DATA_DIR, HOME } from "@myllama/common/paths";
import type { Budget } from "@myllama/stats/stats";

/** cross-encoders the worker can rerank library hits with (M31): "off" or a Hugging Face model */
export const RERANKERS = ["off", "cross-encoder/mmarco-mMiniLMv2-L12-H384-v1", "BAAI/bge-reranker-v2-m3"] as const;

export { DATA_DIR, HOME };

// ---------- schemas ----------

export const ConfigSchema = z.looseObject({
  server: z
    .looseObject({
      port: z.number().int().min(1024).max(65535).default(7331).meta({ title: "Port", description: "Takes effect after a restart." }),
      openBrowser: z.boolean().default(true).meta({
        title: "Open the browser on start",
        description: "Open myllama in the default browser, signed in, when the server starts (not over SSH, and not when it's already open).",
      }),
    })
    .prefault({})
    .meta({ title: "Server" }),
  defaults: z
    .looseObject({
      model: z.string().optional().meta({ title: "Default model", description: "Used for new chats.", widget: "model" }),
      effort: z.enum(EFFORTS).default("medium").meta({ title: "Default effort", description: "Snapped to what each model supports." }),
      maxOutputTokens: z
        .number()
        .int()
        .min(256)
        .max(128_000)
        .default(64_000)
        .meta({ title: "Max output tokens", description: "Upper limit per answer for API models (capped at each model's own limit)." }),
      maxReplyChars: z.number().int().min(1000).max(10_000_000).default(250_000).meta({
        title: "Max reply length",
        description:
          "Characters of text and thinking one answer may stream before it is cut off (any model; a reply that only repeats itself is cut off sooner).",
      }),
    })
    .prefault({})
    .meta({ title: "Defaults" }),
  user: z
    .looseObject({
      name: z.string().optional().meta({ title: "Your name", description: "Fills {{user.name}} in prompts." }),
    })
    .prefault({})
    .meta({ title: "You" }),
  compaction: z
    .looseObject({
      auto: z.boolean().default(true).meta({ title: "Compact automatically", description: "Summarize older turns before a send that would fill the context." }),
      threshold: z
        .number()
        .min(0.3)
        .max(0.98)
        .default(0.8)
        .meta({ title: "Auto-compact at", description: "Share of the usable window (after the answer's reserve), e.g. 0.8 = 80%." }),
      keepTurns: z.number().int().min(1).max(50).default(4).meta({ title: "Turns kept verbatim", description: "The most recent turns are never summarized." }),
      model: z.string().optional().meta({ title: "Summarizer model", description: "Defaults to the chat's own model.", widget: "model" }),
    })
    .prefault({})
    .meta({ title: "Compaction" }),
  extraction: z
    .looseObject({
      worker: z.enum(["auto", "off"]).default("auto").meta({
        title: "Python extraction worker",
        description:
          "auto: start services/py-worker with uv for PDF tables, Office files and OCR. off: built-in text extraction only. Takes effect after a restart.",
      }),
      inlineShare: z.number().min(0.05).max(0.9).default(0.25).meta({
        title: "Attachment size",
        description: "Largest share of the model's window one attached document may use; longer files are cut, with a note.",
      }),
    })
    .prefault({})
    .meta({ title: "Files" }),
  library: z
    .looseObject({
      roots: z
        .array(
          z.object({ path: z.string().min(1), name: z.string().optional(), include: z.array(z.string()).optional(), exclude: z.array(z.string()).optional() }),
        )
        .default([])
        .meta({ title: "Library folders", description: "Folders whose documents are indexed for search. Edit them on the Library page." }),
      embedModel: z.string().optional().meta({
        title: "Embedding model",
        description: "An Ollama embedding model, e.g. ollama:qwen3-embedding:0.6b. Default: the first one installed. Changing it rebuilds the index.",
      }),
      topK: z.number().int().min(1).max(40).default(8).meta({ title: "Passages per search" }),
      rerank: z.enum(RERANKERS).default("cross-encoder/mmarco-mMiniLMv2-L12-H384-v1").meta({
        title: "Reranker",
        description:
          "A cross-encoder in the Python worker reads the question with each of the best 30 passages and puts the ones that answer it first: on the retrieval eval, the right passage in the top five went from 77% to 87%. mmarco-mMiniLMv2 (471 MB, ~0.7 s a search) is as good as bge-reranker-v2-m3 (2.27 GB, ~3 s). Installs PyTorch and downloads the model on first use.",
      }),
    })
    .prefault({})
    .meta({ title: "Library" }),
  skills: z
    .looseObject({
      claude: z.enum(["top", "all", "off"]).default("off").meta({
        title: "Claude Code skills",
        description:
          "off (default): myllama uses only its own skills (~/.myllama/skills, project skills); import a Claude Code skill on the Skills page to make it myllama's. top / all: also use ~/.claude/skills directly (all includes the synced copies of Anthropic's skills).",
      }),
      disabled: z.array(z.string()).default([]).meta({ title: "Turned-off skills" }),
    })
    .prefault({})
    .meta({ title: "Skills" }),
  tools: z
    .record(z.string(), z.enum(["auto", "ask", "deny"]))
    .default({})
    .meta({ title: "Tool approval", description: "Per tool: auto (run), ask (you approve each call), deny. Edit in the composer's Tools menu." }),
  budgets: z
    .array(
      z.object({
        /** total: all API spending; provider: one provider id; project: one project id */
        scope: z.enum(["total", "provider", "project"]),
        id: z.string().optional(),
        period: z.enum(["day", "month"]),
        limitUsd: z.number().positive(),
      }),
    )
    .default([])
    .meta({
      title: "Budgets",
      description: "Daily or monthly cost limits; the composer warns before a send that would go over one. Edit them on the Stats page.",
    }),
  memory: z
    .looseObject({
      enabled: z.boolean().default(true).meta({
        title: "Use memory",
        description: "Chats get what's in ~/.myllama/memory.md (and a project's memory.md), and models can add to it with the remember tool.",
      }),
      suggest: z.boolean().default(true).meta({
        title: "Suggest memories",
        description:
          "After each answer a local model picks what's worth keeping from the turn (facts, preferences, decisions, dates) for agent memory; they wait on the Memory graph page.",
      }),
      confirm: z.enum(["all", "inferred", "none"]).default("all").meta({
        title: "Confirm suggestions",
        description: "all: every suggestion waits for you; inferred: what you said yourself is kept at once; none: kept at once. Contradictions always wait.",
      }),
      suggestModel: z.string().optional().meta({
        title: "Model for suggestions",
        description: "A local model; empty: the chat's model when it's local, else a small local one.",
        widget: "model",
      }),
    })
    .prefault({})
    .meta({ title: "Memory" }),
  features: z
    .looseObject({
      disabled: z.array(z.string()).default([]).meta({
        title: "Features turned off",
        description:
          "Optional features and extensions to leave out (memory, voice, stars, notes, research, apis, privacy, chat-search). Off at once; on again after a restart.",
      }),
    })
    .prefault({})
    .meta({ title: "Features" }),
  security: z
    .looseObject({
      launchToken: z.boolean().default(true).meta({
        title: "Browser sign-in",
        description:
          "myllama's own API answers only browsers signed in to it (the server signs your default browser in when it starts, or with the Sign in button), so other programs on this computer can't use it. Turn off only if something else on this computer needs /api.",
      }),
    })
    .prefault({})
    .meta({ title: "Security" }),
  guardrails: z
    .looseObject({
      folders: z.array(z.string()).default([]).meta({ title: "Extra folders", description: "Folders agents may use besides a chat's working folder." }),
      commands: z
        .looseObject({
          deny: z
            .array(z.string())
            .default([])
            .meta({ title: "Commands never run", description: "Patterns (* matches anything), e.g. git push*. Built-in: sudo, rm -rf /, piping into sh…" }),
          allow: z
            .array(z.string())
            .default([])
            .meta({ title: "Only these commands", description: "When set, agents may run only commands matching one of these." }),
        })
        .prefault({}),
      hosts: z
        .looseObject({
          deny: z.array(z.string()).default([]).meta({ title: "Hosts never used" }),
          allow: z
            .array(z.string())
            .default([])
            .meta({ title: "Only these hosts", description: "When set, fetching and API calls may only go to these (e.g. *.example.com)." }),
        })
        .prefault({}),
      budget: z
        .looseObject({
          tokens: z.number().int().min(0).default(0).meta({ title: "Tokens per answer", description: "0: no limit" }),
          minutes: z.number().min(0).default(0).meta({ title: "Minutes per answer", description: "0: no limit" }),
          usd: z.number().min(0).default(0).meta({ title: "Dollars per answer", description: "0: no limit" }),
        })
        .prefault({}),
    })
    .prefault({})
    .meta({ title: "Guardrails", description: "Limits for agents, workflows and chats, enforced by myllama whatever the model says." }),
  privacy: z
    .looseObject({
      detectNames: z.enum(["auto", "worker", "model", "off"]).default("auto").meta({
        title: "Find names to mask",
        description:
          "In chats that mask names, look for names that aren't on the list and mask them too. auto: GLiNER if the worker has it, else a local model; worker: GLiNER in the Python worker (installs it, ~1 GB with its model); model: a local model; off: the list only.",
      }),
      detectModel: z
        .string()
        .optional()
        .meta({ title: "Model for finding names", description: "A local model (provider:model). Empty: the smallest local chat model." }),
      detectPlaces: z
        .boolean()
        .default(false)
        .meta({ title: "Mask places found", description: "Also mask places found (towns, streets). Off: only people and organizations." }),
    })
    .prefault({})
    .meta({ title: "Privacy" }),
  voice: z
    .looseObject({
      model: z.string().optional().meta({
        title: "Whisper model",
        description: "Path to a whisper.cpp model (ggml-*.bin) for dictation. Empty: the largest one found in ~/.myllama/models or ~/.cache/whisper.",
      }),
      language: z.string().default("auto").meta({ title: "Spoken language", description: "auto, or a language code such as en or de." }),
    })
    .prefault({})
    .meta({ title: "Voice" }),
  canvas: z
    .looseObject({
      auto: z.enum(["auto", "ask", "off"]).default("auto").meta({
        title: "Documents in the canvas",
        description:
          "auto: models put reports, code files and other deliverables into the canvas. ask: they offer them in the answer, with Open in canvas. off: everything stays in the chat (you can still open answers in the canvas).",
      }),
    })
    .prefault({})
    .meta({ title: "Canvas" }),
  helper: z
    .looseObject({
      model: z.string().optional().meta({
        title: "Helper model",
        description:
          "A local model for chat titles and the proposed next prompt (provider:model). Empty: the smallest local chat model of 7–15B. Never an online model.",
      }),
      titles: z
        .boolean()
        .default(true)
        .meta({ title: "Write chat titles", description: "After a chat's first answer, the helper model writes a short title (unless you renamed the chat)." }),
      nextPrompt: z.boolean().default(true).meta({
        title: "Propose the next prompt",
        description:
          "After each answer the helper model guesses your next message; it shows in gray in the empty composer: Tab fills it in, Enter sends it, typing replaces it.",
      }),
    })
    .prefault({})
    .meta({ title: "Helper model" }),
});

const BUILT_IN_IDS = new Set(["ollama", "anthropic", "openai", "mistral", "claude-code", "codex", "vibe"]);

const ProviderEntry = z.looseObject({
  /** required for added providers; built-ins (ollama, anthropic, openai, mistral…) may override just some fields */
  type: z.string().min(1).optional(),
  enabled: z.boolean().optional(),
  baseUrl: z.string().url().optional(),
  apiKey: z.string().optional(),
  api: z.enum(["responses", "chat"]).optional(),
  refusalFallbacks: z.enum(["default", "off"]).optional(),
  promptCaching: z.boolean().optional(),
});
export const ProvidersSchema = z.looseObject({
  providers: z
    .record(z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/, "provider ids are lowercase letters, digits and dashes"), ProviderEntry)
    .prefault({})
    .superRefine((providers, ctx) => {
      for (const [id, p] of Object.entries(providers)) {
        if (!BUILT_IN_IDS.has(id) && !p.type)
          ctx.addIssue({ code: "custom", path: [id, "type"], message: "type is required (ollama, anthropic, openai or mistral)" });
      }
    }),
});

export const ModelOverrideSchema = z.looseObject({
  numCtx: z.number().int().positive().optional(),
  keepAlive: z.string().optional(),
  temperature: z.number().min(0).max(2).optional(),
  contextWindow: z.number().int().positive().optional(),
  maxOutputTokens: z.number().int().positive().optional(),
  effortLevels: z.array(z.enum(EFFORTS)).optional(),
  pricing: z
    .object({
      inputPerMTok: z.number().nonnegative(),
      outputPerMTok: z.number().nonnegative(),
      cacheReadPerMTok: z.number().nonnegative().optional(),
      cacheWritePerMTok: z.number().nonnegative().optional(),
    })
    .optional(),
});
export type ModelOverride = z.infer<typeof ModelOverrideSchema>;
export const ModelsSchema = z.looseObject({
  favorites: z.array(z.string()).prefault([]),
  aliases: z.record(z.string(), z.string()).prefault({}),
  overrides: z.record(z.string(), ModelOverrideSchema).prefault({}),
});

const SCHEMAS = { config: ConfigSchema, providers: ProvidersSchema, models: ModelsSchema } as const;
export const FILE_NAMES: ConfigFileName[] = ["config", "providers", "models"];

// ---------- derived config ----------

export interface ProviderConfig {
  id: string;
  type: string;
  enabled: boolean;
  baseUrl?: string;
  apiKey?: string;
  api?: "responses" | "chat";
  refusalFallbacks?: "default" | "off";
  promptCaching?: boolean;
  builtIn: boolean;
  options: Record<string, unknown>;
}

export type { Budget };

/** Memories suggested after each answer (M39): on or off, which wait for you, and the model. */
export interface MemoryExtractConfig {
  enabled: boolean;
  confirm: "all" | "inferred" | "none";
  model: string | null;
}

export interface CompactionConfig {
  auto: boolean;
  threshold: number;
  keepTurns: number;
  model: string | null;
}

export interface AppConfig {
  host: string;
  port: number;
  defaultModel: string | null;
  defaultEffort: Effort;
  maxOutputTokens: number;
  /** characters one answer may stream before it is cut off */
  maxReplyChars: number;
  userName: string | null;
  compaction: CompactionConfig;
  /** models write deliverables as canvas documents */
  canvasAuto: boolean;
  /** canvas.auto: ask: documents are offered in the answer, not created (M33) */
  canvasAsk: boolean;
  /** the local helper model for titles and the proposed next prompt (M33) */
  helper: { model: string | null; titles: boolean; nextPrompt: boolean };
  /** memory files go into chats, and models may add to them */
  memoryEnabled: boolean;
  /** memories suggested after each answer (M39) */
  memoryExtract: MemoryExtractConfig;
  /** dictation: the whisper.cpp model (null: look for one) and the spoken language */
  voice: { model: string | null; language: string };
  /** limits for agents, workflows and chats (M22) */
  guardrails: Guardrails;
  /** optional features left out (config.yaml features.disabled) */
  disabledFeatures: string[];
  /** /api needs the launch token (M26; config.yaml security.launchToken, MYLLAMA_LAUNCH_TOKEN=off) */
  launchToken: boolean;
  /** open the browser when the server starts (config.yaml server.openBrowser, MYLLAMA_OPEN_BROWSER=off) */
  openBrowser: boolean;
  /** finding names to mask that aren't on the list */
  nameDetection: { setting: "auto" | "worker" | "model" | "off"; model: string | null; places: boolean };
  budgets: Budget[];
  workerEnabled: boolean;
  toolPolicies: Record<string, "auto" | "ask" | "deny">;
  skills: { claude: "top" | "all" | "off"; disabled: string[] };
  library: {
    roots: Array<{ path: string; name?: string; include?: string[]; exclude?: string[] }>;
    embedModel: string | null;
    topK: number;
    rerank: (typeof RERANKERS)[number];
  };
  inlineShare: number;
  providers: ProviderConfig[];
  modelOverrides: Record<string, ModelOverride>;
}

function builtInProviders(): Record<string, z.infer<typeof ProviderEntry>> {
  return {
    ollama: { type: "ollama", enabled: true, baseUrl: normalizeOllamaHost(process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434") },
    anthropic: { type: "anthropic", enabled: true, apiKey: "${keychain:anthropic}", refusalFallbacks: "default", promptCaching: true },
    openai: { type: "openai", enabled: true, apiKey: "${keychain:openai}", api: "responses" },
    mistral: { type: "mistral", enabled: true, apiKey: "${keychain:mistral}" },
    // Claude through the local Claude Code login (claude.ai subscription); chat mode only
    "claude-code": { type: "claude-code", enabled: true },
    // Codex through the local `codex` login (ChatGPT plan)
    codex: { type: "codex", enabled: true },
    // Mistral through the local `vibe` login (Le Chat Pro/Team plan)
    vibe: { type: "vibe", enabled: true, models: ["mistral-medium-3.5"] },
  };
}

function normalizeOllamaHost(raw: string): string {
  let url = raw.trim();
  if (!/^https?:\/\//.test(url)) url = `http://${url}`;
  // OLLAMA_HOST is often "0.0.0.0:11434" (a bind address); connect via loopback instead.
  return url.replace("://0.0.0.0", "://127.0.0.1");
}

function resolveEnvRefs(value: string): string {
  return value.replace(/\$\{env:([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_m, n: string, d?: string) => process.env[n] || d || "");
}

function derive(cfg: z.infer<typeof ConfigSchema>, prov: z.infer<typeof ProvidersSchema>, models: z.infer<typeof ModelsSchema>): AppConfig {
  const builtIn = builtInProviders();
  const ids = [...new Set([...Object.keys(builtIn), ...Object.keys(prov.providers)])];
  const providers = ids.map((id): ProviderConfig => {
    const merged = { ...builtIn[id], ...prov.providers[id] } as z.infer<typeof ProviderEntry>;
    const { type = "unknown", enabled, baseUrl, apiKey, api, refusalFallbacks, promptCaching, ...options } = merged;
    return {
      id,
      type,
      enabled: enabled ?? true,
      baseUrl: baseUrl ? (type === "ollama" ? normalizeOllamaHost(resolveEnvRefs(baseUrl)) : resolveEnvRefs(baseUrl)) : undefined,
      apiKey,
      api,
      refusalFallbacks,
      promptCaching,
      builtIn: id in builtIn,
      options,
    };
  });
  return {
    host: "127.0.0.1",
    port: Number(process.env.MYLLAMA_PORT) || cfg.server.port,
    defaultModel: cfg.defaults.model ?? null,
    defaultEffort: cfg.defaults.effort,
    maxOutputTokens: cfg.defaults.maxOutputTokens,
    maxReplyChars: cfg.defaults.maxReplyChars,
    userName: cfg.user.name ?? null,
    canvasAuto: cfg.canvas.auto !== "off",
    canvasAsk: cfg.canvas.auto === "ask",
    helper: { model: cfg.helper.model ?? null, titles: cfg.helper.titles, nextPrompt: cfg.helper.nextPrompt },
    memoryEnabled: cfg.memory.enabled !== false,
    memoryExtract: { enabled: cfg.memory.suggest, confirm: cfg.memory.confirm, model: cfg.memory.suggestModel?.trim() || null },
    voice: { model: cfg.voice.model?.trim() || null, language: cfg.voice.language.trim() || "auto" },
    disabledFeatures: cfg.features.disabled,
    launchToken: process.env.MYLLAMA_LAUNCH_TOKEN === "off" ? false : cfg.security.launchToken,
    openBrowser: process.env.MYLLAMA_OPEN_BROWSER === "off" ? false : cfg.server.openBrowser,
    guardrails: {
      folders: cfg.guardrails.folders,
      commands: { allow: cfg.guardrails.commands.allow, deny: cfg.guardrails.commands.deny },
      hosts: { allow: cfg.guardrails.hosts.allow, deny: cfg.guardrails.hosts.deny },
      budget: { ...cfg.guardrails.budget },
    },
    nameDetection: { setting: cfg.privacy.detectNames, model: cfg.privacy.detectModel?.trim() || null, places: cfg.privacy.detectPlaces },
    budgets: cfg.budgets,
    workerEnabled: cfg.extraction.worker === "auto",
    toolPolicies: cfg.tools,
    skills: { claude: cfg.skills.claude, disabled: cfg.skills.disabled },
    library: { roots: cfg.library.roots, embedModel: cfg.library.embedModel ?? null, topK: cfg.library.topK, rerank: cfg.library.rerank },
    inlineShare: cfg.extraction.inlineShare,
    compaction: { auto: cfg.compaction.auto, threshold: cfg.compaction.threshold, keepTurns: cfg.compaction.keepTurns, model: cfg.compaction.model ?? null },
    providers,
    modelOverrides: models.overrides,
  };
}

// ---------- settings service ----------

interface FileState {
  exists: boolean;
  text: string;
  error: string | null;
  /** last valid parsed value */
  data: unknown;
}

const HEADERS: Record<ConfigFileName, string> = {
  config: "# myllama general settings. Edited by the Settings page too; comments are kept.\n",
  providers: "# myllama providers. API keys are references like ${keychain:anthropic}, never literal keys.\n",
  models: "# myllama model overrides, favorites and aliases.\n",
};

export class Settings extends EventEmitter {
  private files: Record<ConfigFileName, FileState>;
  config: AppConfig;
  private watcher: FSWatcher | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor() {
    super();
    mkdirSync(HOME, { recursive: true });
    this.files = {
      config: { exists: false, text: "", error: null, data: ConfigSchema.parse({}) },
      providers: { exists: false, text: "", error: null, data: ProvidersSchema.parse({}) },
      models: { exists: false, text: "", error: null, data: ModelsSchema.parse({}) },
    };
    for (const n of FILE_NAMES) this.loadFile(n);
    this.config = this.derive();
  }

  path(name: ConfigFileName): string {
    return join(HOME, `${name}.yaml`);
  }

  fileState(name: ConfigFileName): Readonly<FileState> {
    return this.files[name];
  }

  data<N extends ConfigFileName>(name: N): z.infer<(typeof SCHEMAS)[N]> {
    return this.files[name].data as z.infer<(typeof SCHEMAS)[N]>;
  }

  private derive(): AppConfig {
    return derive(this.data("config"), this.data("providers"), this.data("models"));
  }

  /** Returns true when the file's text changed. */
  private loadFile(name: ConfigFileName): boolean {
    const p = this.path(name);
    const exists = existsSync(p);
    const text = exists ? readFileSync(p, "utf8") : "";
    const st = this.files[name];
    if (exists === st.exists && text === st.text) return false;
    st.exists = exists;
    st.text = text;
    const result = this.validate(name, text);
    if (result.ok) {
      st.data = result.data;
      st.error = null;
    } else st.error = result.error; // keep last good data
    return true;
  }

  private validate(name: ConfigFileName, text: string): { ok: true; data: unknown } | { ok: false; error: string } {
    // problems by line (M33), so the editor can point at them
    const problems = yamlProblems(text, SCHEMAS[name]);
    if (problems.length) return { ok: false, error: problems.join("; ") };
    return { ok: true, data: SCHEMAS[name].parse(parseDocument(text).toJS() ?? {}) };
  }

  /** Re-read all files; emit "change" if anything differs. */
  reload(): void {
    let changed = false;
    for (const n of FILE_NAMES) changed = this.loadFile(n) || changed;
    if (changed) {
      this.config = this.derive();
      this.emit("change");
    }
  }

  watch(): void {
    if (this.watcher) return;
    try {
      this.watcher = watch(HOME, { persistent: false }, (_ev, filename) => {
        if (!filename || !FILE_NAMES.some((n) => filename === `${n}.yaml`)) return;
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => this.reload(), 150);
      });
    } catch {
      /* watching is a convenience; Settings writes reload directly */
    }
  }

  close(): void {
    this.watcher?.close();
  }

  private writeAtomic(name: ConfigFileName, text: string): void {
    const p = this.path(name);
    const tmp = join(HOME, `.${name}.yaml.tmp-${process.pid}`);
    writeFileSync(tmp, text, "utf8");
    renameSync(tmp, p);
    this.reload();
  }

  /** Apply set/delete operations to a file, keeping its comments and layout. Throws on invalid results. */
  apply(name: ConfigFileName, ops: SettingsOp[]): void {
    const st = this.files[name];
    if (st.exists && st.error) throw new Error(`${name}.yaml has errors; fix them first (${st.error})`);
    const doc = parseDocument(st.exists ? st.text : HEADERS[name]);
    for (const op of ops) {
      if ("delete" in op) doc.deleteIn(op.path);
      else doc.setIn(op.path, op.value);
    }
    const text = String(doc);
    const result = this.validate(name, text);
    if (!result.ok) throw new Error(result.error);
    this.writeAtomic(name, text);
  }

  readRaw(name: ConfigFileName): string {
    return this.files[name].exists ? this.files[name].text : HEADERS[name];
  }

  /** Replace a file's text; rejected (and nothing written) when invalid. */
  writeRaw(name: ConfigFileName, text: string): void {
    const result = this.validate(name, text);
    if (!result.ok) throw new Error(result.error);
    this.writeAtomic(name, text);
  }

  configJsonSchema(): unknown {
    return z.toJSONSchema(ConfigSchema, { io: "input", unrepresentable: "any" });
  }
}

export function ensureDataDir(): void {
  mkdirSync(DATA_DIR, { recursive: true });
}

/** Global system prompt (DESIGN.md §3.1). Read on every send so external edits apply immediately. */
export function readGlobalAgentsMd(): string | null {
  const path = join(HOME, "AGENTS.md");
  if (!existsSync(path)) return null;
  const text = readFileSync(path, "utf8").trim();
  return text || null;
}

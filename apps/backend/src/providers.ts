// Provider registry. Built from settings (providers.yaml + built-ins) and rebuilt when they change.
// Model lists are cached per provider (Ollama briefly, remote APIs longer) and merged with
// models.yaml overrides (context window, effort levels).
import type { ModelInfo, Provider, ProviderStatus } from "@myllama/core";
import { join } from "node:path";
import { AnthropicProvider, MistralProvider, OllamaProvider, OpenAIProvider } from "@myllama/providers";
import type { ExtensionRisk } from "@myllama/extension-api/manifest";
import type { ProviderType } from "@myllama/extension-api/server";
import { builtInPricing, type Pricing } from "@myllama/stats/pricing";
import { HOME, type AppConfig, type ModelOverride, type ProviderConfig } from "./config.ts";
import type { Secrets } from "./secrets.ts";

const TTL_MS: Record<string, number> = { ollama: 15_000 };
const REMOTE_TTL_MS = 10 * 60_000;
const CORE_TYPES = new Set(["ollama", "anthropic", "openai", "mistral"]);
/** Providers that run on the user's own plan through a local CLI login; they come from extensions (M35). */
export const SUBSCRIPTION_TYPES = new Set(["claude-code", "codex", "vibe"]);

/** A provider type an extension registered, with what the user has to accept to use it. */
export interface RegisteredType {
  factory: ProviderType;
  extension: string;
  title: string;
  risk?: ExtensionRisk;
}

interface Entry {
  config: ProviderConfig;
  provider: Provider | null;
  /** why there is no provider instance (disabled, no key, unsupported type) */
  unavailable?: string;
  cache?: { at: number; models: ModelInfo[]; error?: string };
  status?: { at: number; value: ProviderStatus };
}

export class Providers {
  private entries = new Map<string, Entry>();
  private types = new Map<string, RegisteredType>();
  config!: AppConfig;

  constructor(
    config: AppConfig,
    private readonly secrets: Secrets,
  ) {
    this.rebuild(config);
  }

  /** A provider type from an extension (Claude Code, Codex, Vibe…); call rebuild() afterwards. */
  registerType(factory: ProviderType, from: Omit<RegisteredType, "factory">): void {
    this.types.set(factory.type, { factory, ...from });
  }

  /** The extension behind a provider type, its terms and whether this entry accepted them. */
  extensionOf(id: string): { extension: string; title: string; risk?: ExtensionRisk; accepted: string | null } | null {
    const e = this.entries.get(id);
    const t = e && this.types.get(e.config.type);
    if (!e || !t) return null;
    const accepted = typeof e.config.options.termsAccepted === "string" ? e.config.options.termsAccepted : null;
    return { extension: t.extension, title: t.title, risk: t.risk, accepted };
  }

  /** Recreate provider instances from config (keeps nothing: keys or URLs may have changed). */
  rebuild(config: AppConfig): void {
    this.config = config;
    this.entries = new Map(config.providers.map((pc) => [pc.id, this.create(pc)]));
  }

  private create(pc: ProviderConfig): Entry {
    if (!pc.enabled) return { config: pc, provider: null, unavailable: "disabled" };
    const ext = this.types.get(pc.type);
    if (ext) {
      if (ext.risk && typeof pc.options.termsAccepted !== "string")
        return { config: pc, provider: null, unavailable: `accept ${ext.risk.provider}'s terms in Settings → Providers first (at your own risk)` };
      return { config: pc, provider: ext.factory.create({ id: pc.id, options: pc.options }) };
    }
    if (SUBSCRIPTION_TYPES.has(pc.type)) return { config: pc, provider: null, unavailable: `not added: run \`just extension add ${pc.type}\` and restart (at your own risk)` };
    if (!CORE_TYPES.has(pc.type)) return { config: pc, provider: null, unavailable: `provider type "${pc.type}" is not supported` };
    if (pc.type === "ollama") return { config: pc, provider: new OllamaProvider({ baseUrl: pc.baseUrl ?? "http://127.0.0.1:11434" }) };

    const key = this.secrets.resolve(pc.apiKey);
    if (pc.type === "anthropic") {
      if (!key.value) return { config: pc, provider: null, unavailable: "no API key" };
      return {
        config: pc,
        provider: new AnthropicProvider({
          id: pc.id,
          apiKey: key.value,
          baseUrl: pc.baseUrl,
          refusalFallbacks: pc.refusalFallbacks !== "off",
          promptCaching: pc.promptCaching !== false,
        }),
      };
    }
    if (pc.type === "mistral") {
      if (!key.value) return { config: pc, provider: null, unavailable: "no API key" };
      return { config: pc, provider: new MistralProvider({ id: pc.id, apiKey: key.value, baseUrl: pc.baseUrl }) };
    }
    // openai: a key is required for api.openai.com; local compatible servers often need none
    if (!key.value && !pc.baseUrl) return { config: pc, provider: null, unavailable: "no API key" };
    return { config: pc, provider: new OpenAIProvider({ id: pc.id, apiKey: key.value ?? "", baseUrl: pc.baseUrl, api: pc.api }) };
  }

  get(id: string): Provider | undefined {
    return this.entries.get(id)?.provider ?? undefined;
  }

  typeOf(id: string): string | undefined {
    return this.entries.get(id)?.config.type;
  }

  /** "local" for Ollama and servers on this machine, "subscription" for Claude Code, Codex and Vibe, "api" for paid APIs. */
  billingOf(id: string): "local" | "api" | "subscription" {
    const c = this.entries.get(id)?.config;
    if (!c || c.type === "ollama") return "local";
    if (SUBSCRIPTION_TYPES.has(c.type)) return "subscription";
    try {
      const host = c.baseUrl ? new URL(c.baseUrl).hostname : "";
      if (["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) return "local";
    } catch {
      /* invalid URL: treat as remote */
    }
    return "api";
  }

  ids(): string[] {
    return [...this.entries.keys()];
  }

  /** Provider reachability, cached briefly (remote checks cost a network round trip). */
  async status(id: string): Promise<ProviderStatus> {
    const e = this.entries.get(id);
    if (!e) return { id, available: false, error: "unknown provider" };
    if (!e.provider) return { id, available: false, error: e.unavailable };
    if (e.status && Date.now() - e.status.at < 15_000) return e.status.value;
    const value = await e.provider.status();
    e.status = { at: Date.now(), value };
    return value;
  }

  forgetStatus(id: string): void {
    const e = this.entries.get(id);
    if (e) {
      e.status = undefined;
      e.cache = undefined;
    }
  }

  async statuses(): Promise<ProviderStatus[]> {
    return Promise.all(this.ids().map((id) => this.status(id)));
  }

  /** Price per million tokens for a model: models.yaml first, then the built-in list. */
  pricing(ref: string): Pricing | null {
    const o = this.config.modelOverrides[ref]?.pricing;
    if (o) return { ...o, source: "models.yaml" };
    const i = ref.indexOf(":");
    return builtInPricing(this.typeOf(ref.slice(0, i)), ref.slice(i + 1));
  }

  override(ref: string): ModelOverride | undefined {
    return this.config.modelOverrides[ref];
  }

  private applyOverrides(m: ModelInfo): ModelInfo {
    const o = this.config.modelOverrides[m.ref];
    if (!o) return m;
    const effortLevels = o.effortLevels ?? m.capabilities.effortLevels;
    return {
      ...m,
      contextWindow: o.numCtx ?? o.contextWindow ?? m.contextWindow,
      maxOutput: o.maxOutputTokens ?? m.maxOutput,
      capabilities: { ...m.capabilities, effortLevels, thinking: m.capabilities.thinking || effortLevels.length > 0 },
    };
  }

  private async modelsOf(e: Entry, force: boolean): Promise<ModelInfo[]> {
    if (!e.provider) return [];
    const ttl = TTL_MS[e.config.type] ?? REMOTE_TTL_MS;
    if (!force && e.cache && Date.now() - e.cache.at < (e.cache.error ? 15_000 : ttl)) return e.cache.models;
    try {
      const models = await e.provider.listModels();
      e.cache = { at: Date.now(), models };
    } catch (err) {
      e.cache = { at: Date.now(), models: e.cache?.models ?? [], error: (err as Error).message };
    }
    return e.cache.models;
  }

  /** All models from all reachable providers, with overrides applied. Provider order is kept. */
  async models(force = false): Promise<ModelInfo[]> {
    const lists = await Promise.all([...this.entries.values()].map((e) => this.modelsOf(e, force)));
    return lists.flatMap((list) => list.map((m) => this.applyOverrides(m)).sort((a, b) => a.displayName.localeCompare(b.displayName)));
  }

  async model(ref: string): Promise<ModelInfo | undefined> {
    const find = (list: ModelInfo[]) => list.find((m) => m.ref === ref);
    return find(await this.models()) ?? find(await this.models(true));
  }
}

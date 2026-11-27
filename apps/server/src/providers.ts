// Provider registry with a short-lived model list cache. M1 has only Ollama; M3 adds Anthropic/OpenAI.
import type { ModelInfo, Provider, ProviderStatus } from "@myllama/core";
import { OllamaProvider } from "@myllama/providers";
import type { AppConfig } from "./config.ts";

const MODEL_TTL_MS = 15_000;

export class Providers {
  private readonly byId = new Map<string, Provider>();
  private cache: { at: number; models: ModelInfo[]; statuses: ProviderStatus[] } | null = null;

  constructor(readonly config: AppConfig) {
    const ollama = new OllamaProvider({ baseUrl: config.ollamaBaseUrl });
    this.byId.set(ollama.id, ollama);
  }

  get(id: string): Provider | undefined {
    return this.byId.get(id);
  }

  async statuses(): Promise<ProviderStatus[]> {
    return Promise.all([...this.byId.values()].map((p) => p.status()));
  }

  /** All models from all reachable providers. Unreachable providers contribute none. */
  async models(force = false): Promise<ModelInfo[]> {
    if (!force && this.cache && Date.now() - this.cache.at < MODEL_TTL_MS) return this.cache.models;
    const results = await Promise.all(
      [...this.byId.values()].map(async (p) => {
        try {
          return await p.listModels();
        } catch {
          return [];
        }
      }),
    );
    const models = results.flat().sort((a, b) => a.ref.localeCompare(b.ref));
    this.cache = { at: Date.now(), models, statuses: [] };
    return models;
  }

  async model(ref: string): Promise<ModelInfo | undefined> {
    const find = (list: ModelInfo[]) => list.find((m) => m.ref === ref);
    return find(await this.models()) ?? find(await this.models(true));
  }
}

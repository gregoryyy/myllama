// Minimal M1 config loader. Reads ~/.myllama/{config,providers,models}.yaml if they exist; never writes them.
// The full schema and Settings UI arrive in M3 (DESIGN.md §8).
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";

export const HOME = process.env.MYLLAMA_HOME ?? join(homedir(), ".myllama");
export const DATA_DIR = join(HOME, "data");

const ConfigFile = z
  .object({
    server: z.object({ host: z.string().optional(), port: z.number().int().optional() }).partial().optional(),
    defaults: z.object({ model: z.string().optional() }).partial().optional(),
  })
  .passthrough();

const ProvidersFile = z
  .object({
    providers: z
      .record(z.string(), z.object({ type: z.string().optional(), enabled: z.boolean().optional(), baseUrl: z.string().optional() }).passthrough())
      .optional(),
  })
  .passthrough();

const ModelOverride = z
  .object({ numCtx: z.number().int().optional(), keepAlive: z.string().optional(), temperature: z.number().optional() })
  .passthrough();
const ModelsFile = z.object({ overrides: z.record(z.string(), ModelOverride).optional() }).passthrough();

export type ModelOverride = z.infer<typeof ModelOverride>;

export interface AppConfig {
  host: string;
  port: number;
  defaultModel: string | null;
  ollamaBaseUrl: string;
  modelOverrides: Record<string, ModelOverride>;
  warnings: string[];
}

/** Resolve ${env:NAME} and ${env:NAME:-default}. Keychain refs come with M3. */
export function resolveRefs(value: string): string {
  return value.replace(/\$\{env:([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_m, name: string, def?: string) => {
    const v = process.env[name];
    return v !== undefined && v !== "" ? v : (def ?? "");
  });
}

function readYaml<T>(file: string, schema: z.ZodType<T>, warnings: string[]): T | undefined {
  const path = join(HOME, file);
  if (!existsSync(path)) return undefined;
  try {
    const result = schema.safeParse(parse(readFileSync(path, "utf8")) ?? {});
    if (!result.success) {
      warnings.push(`${path}: ${result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
      return undefined;
    }
    return result.data;
  } catch (err) {
    warnings.push(`${path}: ${(err as Error).message}`);
    return undefined;
  }
}

function normalizeOllamaHost(raw: string): string {
  let url = raw.trim();
  if (!/^https?:\/\//.test(url)) url = `http://${url}`;
  // OLLAMA_HOST is often "0.0.0.0:11434" (a bind address); connect via loopback instead.
  return url.replace("://0.0.0.0", "://127.0.0.1");
}

export function loadConfig(): AppConfig {
  const warnings: string[] = [];
  const cfg = readYaml("config.yaml", ConfigFile, warnings);
  const providers = readYaml("providers.yaml", ProvidersFile, warnings);
  const models = readYaml("models.yaml", ModelsFile, warnings);

  const ollamaRaw = providers?.providers?.ollama?.baseUrl;
  const ollamaBaseUrl = normalizeOllamaHost(
    ollamaRaw ? resolveRefs(ollamaRaw) : (process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434"),
  );

  const host = cfg?.server?.host ?? "127.0.0.1";
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
    warnings.push(`server.host "${host}" ignored: myllama only listens on loopback`);
  }

  return {
    host: "127.0.0.1",
    port: Number(process.env.MYLLAMA_PORT) || cfg?.server?.port || 7331,
    defaultModel: cfg?.defaults?.model ?? null,
    ollamaBaseUrl,
    modelOverrides: models?.overrides ?? {},
    warnings,
  };
}

export function ensureDataDir(): void {
  mkdirSync(DATA_DIR, { recursive: true });
}

/** Global system prompt (DESIGN.md §6.1). Read on every send so external edits apply immediately. */
export function readGlobalAgentsMd(): string | null {
  const path = join(HOME, "AGENTS.md");
  if (!existsSync(path)) return null;
  const text = readFileSync(path, "utf8").trim();
  return text || null;
}

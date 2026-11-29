// Secret storage (DESIGN.md §8.2). API keys live in the macOS Keychain (service "myllama") and config
// files refer to them as ${keychain:<name>}. Where no keychain is available — or MYLLAMA_SECRETS=file —
// they go to ~/.myllama/secrets.env (mode 600) instead. Values never leave the server.
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SecretSource, SecretStatus } from "@myllama/core";

export const SECRET_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/** Default environment variables for the built-in providers' keys. */
const ENV_FALLBACK: Record<string, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  brave: "BRAVE_API_KEY",
  tavily: "TAVILY_API_KEY",
};

interface KeyringEntry {
  getPassword(): string | null;
  setPassword(p: string): void;
  deletePassword(): boolean;
}
type EntryCtor = new (service: string, account: string) => KeyringEntry;

async function loadKeyring(): Promise<EntryCtor | null> {
  try {
    const mod = (await import("@napi-rs/keyring")) as { Entry: EntryCtor };
    return mod.Entry;
  } catch {
    return null;
  }
}

export class Secrets {
  readonly backend: "keychain" | "file";
  private readonly service: string;
  private readonly filePath: string;
  private readonly Entry: EntryCtor | null;
  private cache = new Map<string, string | null>();

  private constructor(home: string, Entry: EntryCtor | null, forceFile: boolean) {
    this.service = process.env.MYLLAMA_KEYCHAIN_SERVICE || "myllama";
    this.filePath = join(home, "secrets.env");
    this.Entry = forceFile ? null : Entry;
    this.backend = this.Entry ? "keychain" : "file";
  }

  static async create(home: string): Promise<Secrets> {
    const forceFile = process.env.MYLLAMA_SECRETS === "file";
    let Entry = forceFile ? null : await loadKeyring();
    if (Entry) {
      try {
        new Entry(process.env.MYLLAMA_KEYCHAIN_SERVICE || "myllama", "__probe__").getPassword();
      } catch {
        Entry = null; // no usable keychain (e.g. headless Linux without a secret service)
      }
    }
    return new Secrets(home, Entry, forceFile);
  }

  // ----- file backend -----

  private readFile(): Map<string, string> {
    const out = new Map<string, string>();
    if (!existsSync(this.filePath)) return out;
    for (const line of readFileSync(this.filePath, "utf8").split("\n")) {
      const m = /^\s*([a-z0-9][a-z0-9_-]*)\s*=\s*(.*)\s*$/.exec(line);
      if (m) out.set(m[1]!, m[2]!.replace(/^"(.*)"$/, "$1"));
    }
    return out;
  }

  private writeFile(values: Map<string, string>): void {
    const text =
      "# myllama secrets — written by the app. Keep this file private (mode 600).\n" +
      [...values].map(([k, v]) => `${k}=${JSON.stringify(v)}`).join("\n") +
      "\n";
    const tmp = `${this.filePath}.tmp-${process.pid}`;
    writeFileSync(tmp, text, { mode: 0o600 });
    renameSync(tmp, this.filePath);
    chmodSync(this.filePath, 0o600);
  }

  // ----- public API -----

  get(name: string): string | null {
    if (this.cache.has(name)) return this.cache.get(name)!;
    let value: string | null;
    if (this.Entry) {
      try {
        value = new this.Entry(this.service, name).getPassword();
      } catch {
        value = null;
      }
    } else value = this.readFile().get(name) ?? null;
    this.cache.set(name, value || null);
    return value || null;
  }

  set(name: string, value: string): void {
    if (!SECRET_NAME.test(name)) throw new Error("invalid secret name");
    const v = value.trim();
    if (!v) throw new Error("empty value");
    if (this.Entry) new this.Entry(this.service, name).setPassword(v);
    else {
      const all = this.readFile();
      all.set(name, v);
      this.writeFile(all);
    }
    this.cache.set(name, v);
  }

  delete(name: string): void {
    if (this.Entry) {
      try {
        new this.Entry(this.service, name).deletePassword();
      } catch {
        /* not present */
      }
    } else {
      const all = this.readFile();
      if (all.delete(name)) this.writeFile(all);
    }
    this.cache.set(name, null);
  }

  /**
   * Resolve a config value: ${keychain:name} (secret store, then the provider's env var),
   * ${env:NAME} / ${env:NAME:-default}, or a literal.
   */
  resolve(ref: string | undefined): { value: string | null; source: SecretSource | null; secretName?: string } {
    if (!ref) return { value: null, source: null };
    const kc = /^\$\{keychain:([a-z0-9][a-z0-9_-]*)\}$/.exec(ref.trim());
    if (kc) {
      const name = kc[1]!;
      const stored = this.get(name);
      if (stored) return { value: stored, source: this.backend, secretName: name };
      const envName = ENV_FALLBACK[name];
      const env = envName ? process.env[envName] : undefined;
      return env ? { value: env, source: "env", secretName: name } : { value: null, source: null, secretName: name };
    }
    if (/\$\{env:/.test(ref)) {
      const v = ref.replace(/\$\{env:([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_m, n: string, d?: string) => process.env[n] || d || "");
      return v ? { value: v, source: "env" } : { value: null, source: null };
    }
    return { value: ref, source: "literal" };
  }

  status(name: string, ref: string | undefined): SecretStatus {
    const r = this.resolve(ref);
    return { name, set: !!r.value, source: r.source };
  }
}

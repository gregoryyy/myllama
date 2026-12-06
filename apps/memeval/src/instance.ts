// A throwaway myllama for one question: its own data folder (so memory starts empty), no sign-in,
// no browser, no Python worker, and no canvas (small models put even a one-line reply into a
// <document>, which leaves the chat answer empty). The server is the backend from this checkout.
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const BACKEND = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../backend");

export interface InstanceOptions {
  home: string;
  port: number;
  model: string;
  memory: boolean;
  /** memories suggested after each answer and kept without asking (M39) */
  suggest: boolean;
  /** Ollama's context for the model; the history plus the answer must fit */
  numCtx: number;
}

const config = (o: InstanceOptions) => `defaults:
  model: ${o.model}
  effort: off
memory:
  enabled: ${o.memory}
  suggest: ${o.suggest}
  confirm: none
extraction:
  worker: off
canvas:
  auto: off
`;

const models = (o: InstanceOptions) => `overrides:
  "${o.model}":
    numCtx: ${o.numCtx}
`;

async function waitUp(base: string, ms: number): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (
      await fetch(`${base}/api/session`).then(
        (r) => r.ok,
        () => false,
      )
    )
      return;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`myllama didn't start at ${base}`);
}

/** Run `fn` against a fresh myllama, then stop it and delete its data. */
export async function withInstance<T>(o: InstanceOptions, fn: (base: string) => Promise<T>): Promise<T> {
  rmSync(o.home, { recursive: true, force: true });
  mkdirSync(o.home, { recursive: true });
  writeFileSync(join(o.home, "config.yaml"), config(o));
  writeFileSync(join(o.home, "models.yaml"), models(o));
  const env = {
    ...process.env,
    MYLLAMA_HOME: o.home,
    MYLLAMA_PORT: String(o.port),
    MYLLAMA_SECRETS: "file",
    MYLLAMA_LAUNCH_TOKEN: "off",
    MYLLAMA_OPEN_BROWSER: "off",
  };
  const server = spawn(join(BACKEND, "node_modules/.bin/tsx"), ["src/index.ts"], { cwd: BACKEND, env, stdio: "ignore" });
  const base = `http://127.0.0.1:${o.port}`;
  try {
    await waitUp(base, 30_000);
    return await fn(base);
  } finally {
    const exited = new Promise((r) => server.once("exit", r));
    server.kill("SIGTERM");
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
    rmSync(o.home, { recursive: true, force: true });
  }
}

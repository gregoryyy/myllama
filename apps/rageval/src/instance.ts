// A throwaway myllama for the retrieval eval: its own data folder with one library root (the docs at
// a git ref), the Python worker on (for the reranker), the server from this checkout. Indexing uses
// the local Ollama embedding model.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { LibraryStatus } from "@myllama/core";

const BACKEND = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../backend");
const REPO = resolve(BACKEND, "../..");

export interface InstanceOptions {
  home: string;
  port: number;
  /** the git ref whose docs/ folder is the library (pinned, so the gold sections don't move) */
  ref: string;
  embedModel: string;
  /** a reranker, so the worker starts with PyTorch (queries choose their own) */
  rerank: string;
}

const config = (o: InstanceOptions, lib: string) => `library:
  roots:
    - path: ${JSON.stringify(lib)}
      name: docs
      include: ["**/*.md"]
  embedModel: ${o.embedModel}
  topK: 10
  rerank: ${JSON.stringify(o.rerank)}
extraction:
  worker: auto
privacy:
  detectNames: off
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

/** Wait until every file is indexed (or failed). */
export async function waitIndexed(base: string, ms = 30 * 60_000): Promise<LibraryStatus> {
  const until = Date.now() + ms;
  let last: LibraryStatus | null = null;
  while (Date.now() < until) {
    last = (await (await fetch(`${base}/api/library/status`)).json()) as LibraryStatus;
    if (last.files > 0 && last.pending === 0 && last.state === "idle") return last;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`indexing didn't finish: ${JSON.stringify(last)}`);
}

/** Run `fn` against a fresh myllama whose library is the docs at `ref`, then stop it and delete its data. */
export async function withInstance<T>(o: InstanceOptions, fn: (base: string) => Promise<T>): Promise<T> {
  rmSync(o.home, { recursive: true, force: true });
  const lib = join(o.home, "library");
  mkdirSync(lib, { recursive: true });
  const tar = execFileSync("git", ["-C", REPO, "archive", o.ref, "docs"], { maxBuffer: 256 * 1024 * 1024 });
  execFileSync("tar", ["-x", "-C", lib], { input: tar });
  writeFileSync(join(o.home, "config.yaml"), config(o, lib));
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
    await waitUp(base, 60_000);
    return await fn(base);
  } finally {
    const exited = new Promise((r) => server.once("exit", r));
    server.kill("SIGTERM");
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
    rmSync(o.home, { recursive: true, force: true });
  }
}

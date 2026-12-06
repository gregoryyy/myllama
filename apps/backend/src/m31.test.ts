import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AttachmentRef } from "@myllama/core";
import { allowed, Library } from "@myllama/retrieval/library";
import { Uploads } from "@myllama/retrieval/uploads";
import type { Worker } from "@myllama/retrieval/worker";
import { Store } from "@myllama/store/db";
import { libraryScope } from "./chat/models.ts";
import type { AppConfig } from "./config.ts";
import { ProjectDocs } from "./projectDocs.ts";
import type { Providers } from "./providers.ts";

const worker = { handles: () => false, settled: async () => undefined, status: { state: "off" } } as unknown as Worker;
const providers = { models: async () => [], config: { providers: [] } } as unknown as Providers;

/** A library of two folders (travel, work/porto), a project's document, a long attachment. */
function setup(rerank?: (q: string, texts: string[]) => Promise<number[]>) {
  const base = mkdtempSync(join(tmpdir(), "myllama-m31-"));
  const root = join(base, "lib");
  mkdirSync(join(root, "travel"), { recursive: true });
  mkdirSync(join(root, "work", "porto"), { recursive: true });
  writeFileSync(join(root, "travel", "hotels.md"), "# Hotels\n\nHotels up to 140 euros per night are fine for travel.");
  writeFileSync(join(root, "work", "porto", "office.md"), "# Porto office\n\nThe Porto office has hotel partners near the river.");
  writeFileSync(join(root, "work", "budget.md"), "# Budget\n\nThe hotel budget for the team is 2000 euros.");
  const extra = join(base, "extra");
  mkdirSync(extra);
  writeFileSync(join(extra, "plan.md"), "# Offsite plan\n\nThe offsite hotel is the Infante Sagres.");
  writeFileSync(join(extra, "contract.md"), "# Contract\n\nThe hotel contract ends in March.");
  const store = new Store(join(base, "t.db"));
  const config = { library: { roots: [{ path: root }], embedModel: null, topK: 5, rerank: rerank ? "test-reranker" : "off" } } as unknown as AppConfig;
  const lib = new Library({ store, worker, providers, config: () => config, cacheDir: base, rerank: rerank && ((q, t) => rerank(q, t)) });
  return { base, root, extra, store, lib };
}

describe("library scopes (M31)", () => {
  it("search one folder (and its subfolders), filtered before ranking", async () => {
    const { root, lib } = setup();
    lib.start();
    await lib.idle();
    const all = await lib.search("hotel");
    expect(all.map((h) => h.rel).sort()).toEqual(["travel/hotels.md", "work/budget.md", "work/porto/office.md"]);
    const work = await lib.search("hotel", { folders: [join(root, "work")] });
    expect(work.map((h) => h.rel).sort()).toEqual(["work/budget.md", "work/porto/office.md"]);
    expect((await lib.search("hotel", { folders: [join(root, "work", "porto")] })).map((h) => h.rel)).toEqual(["work/porto/office.md"]);
    // a folder whose name only starts the same isn't inside it
    expect(await lib.search("hotel", { folders: [join(root, "wor")] })).toEqual([]);
    expect(lib.folders().map((f) => f.rel)).toEqual(["", "travel", "work", "work/porto"]);
    // the reading tools list (and open) only the chat's folders too
    expect(lib.docList([join(root, "work", "porto")]).map((f) => f.rel)).toEqual(["work/porto/office.md"]);
    expect(lib.docList().map((f) => f.rel)).toHaveLength(3);
    lib.stopWatching();
  });

  it("keep a project's indexed documents and an attachment out of the library, and find them where allowed", async () => {
    const { extra, lib } = setup();
    lib.start();
    await lib.idle();
    expect(lib.syncScope("project:p1", [{ path: join(extra, "plan.md"), rel: "plan.md" }]).pending).toBe(1);
    lib.syncScope("att:abc", [{ path: join(extra, "contract.md"), rel: "contract.md" }]);
    await lib.idle();
    expect(lib.status()).toMatchObject({ files: 3, indexed: 3 });
    expect(lib.scopeStatus(["project:p1", "att:abc"])).toEqual({ indexed: 2, pending: 0 });
    expect((await lib.search("hotel")).some((h) => h.rel === "plan.md")).toBe(false);
    const inProject = await lib.search("offsite hotel", { scopes: ["project:p1"] });
    expect(inProject[0]?.rel).toBe("plan.md");
    // the Library switch off: only the chat's own scopes
    expect((await lib.search("hotel", { library: false, scopes: ["att:abc"] })).map((h) => h.rel)).toEqual(["contract.md"]);
    expect(await lib.search("hotel", { library: false })).toEqual([]);
    // a document taken out of "indexed" leaves the index
    lib.syncScope("project:p1", []);
    expect(lib.scopeStatus(["project:p1"])).toEqual({ indexed: 0, pending: 0 });
    lib.stopWatching();
  });

  it("put what the reranker scores highest first, and keep the fused order when it fails", async () => {
    let fail = false;
    const { lib } = setup(async (_q, texts) => {
      if (fail) throw new Error("worker down");
      return texts.map((t) => (t.includes("140 euros") ? 9 : t.includes("2000") ? 5 : 1));
    });
    lib.start();
    await lib.idle();
    const ranked = await lib.search("hotel budget");
    expect(ranked.map((h) => h.rel)).toEqual(["travel/hotels.md", "work/budget.md", "work/porto/office.md"]);
    expect(ranked[0]).toMatchObject({ rerank: 9, fusedRank: expect.any(Number) });
    expect((await lib.search("hotel budget", { rerank: "off" }))[0]?.rerank).toBeUndefined();
    fail = true;
    expect((await lib.search("hotel budget")).map((h) => h.rerank)).toEqual([undefined, undefined, undefined]);
    lib.stopWatching();
  });

  it("allow nothing when neither the library nor a scope is on", () => {
    expect(allowed({ library: false })).toBeNull();
    expect(allowed({})).toEqual({ sql: "(f.scope IS NULL)", args: [] });
    expect(allowed({ folders: ["/a/b/"], scopes: ["att:x"] })).toEqual({
      sql: "((f.scope IS NULL AND ((f.path = ? OR substr(f.path, 1, ?) = ?))) OR f.scope IN (?))",
      args: ["/a/b", 5, "/a/b/", "att:x"],
    });
  });
});

describe("a chat's search scope (M31)", () => {
  it("indexes the project's indexed documents and the chat's long attachments, and takes the chat's folders, else the project's", async () => {
    const { base, lib } = setup();
    const docs = new ProjectDocs(join(base, "projects"));
    mkdirSync(join(base, "projects", "p1", "docs"), { recursive: true });
    writeFileSync(join(base, "projects", "p1", "project.yaml"), "name: Offsite\n");
    docs.addMarkdown("p1", { title: "Offsite plan", content: "The offsite hotel is the Infante Sagres.", context: "indexed" });
    docs.addMarkdown("p1", { title: "Notes", content: "Pinned notes.", context: "pinned" });
    const uploads = new Uploads(new Store(join(base, "u.db")).db, base, worker);
    const long = uploads.add("contract.md", new TextEncoder().encode(`# Contract\n\n${"The hotel contract ends in March. ".repeat(400)}`));
    await uploads.ready(long.sha);
    const ref = uploads.ref(long.sha, "contract.md")!;
    const small: AttachmentRef = { ...ref, sha: "s".repeat(64), tokens: 50 };
    const projects = { exists: (id: string) => id === "p1", get: () => ({ id: "p1", libraryFolders: ["/lib/work"] }) } as never;
    const ctx = { projects, library: lib, projectDocs: docs, uploads };
    const s = libraryScope(ctx, { projectId: "p1", libraryFolders: null }, { library: true, attachments: [ref, small], inlineLimit: 1000 });
    expect(s).toEqual({ library: true, folders: ["/lib/work"], scopes: ["project:p1", `att:${long.sha}`] });
    expect(libraryScope(ctx, { projectId: "p1", libraryFolders: ["/mine"] }, { library: false, attachments: [], inlineLimit: 1000 }).folders).toEqual([
      "/mine",
    ]);
    await lib.idle();
    expect((await lib.search("offsite hotel", { library: false, scopes: s.scopes }))[0]?.rel).toMatch(/offsite-plan|plan/);
    expect(docs.forContext("p1", null).pinned.map((d) => d.title)).toEqual(["Notes"]);
  });
});

describe("sound files you attach (M31)", () => {
  it("are transcribed, and stay sound files when they can't be", async () => {
    const base = mkdtempSync(join(tmpdir(), "myllama-m31a-"));
    const up = new Uploads(new Store(join(base, "t.db")).db, base, worker);
    let problem: string | null = null;
    up.transcriber = () => ({ problem: () => problem, transcribe: async () => ({ text: " We meet on Friday at nine. ", model: "ggml-base.bin", ms: 120 }) });
    const memo = up.add("memo.m4a", new Uint8Array([1, 2, 3]), "audio/mp4", { transcribe: true });
    expect(memo.status).toBe("pending");
    expect(await up.ready(memo.sha)).toMatchObject({ status: "ready", kind: "audio", extractor: "whisper.cpp (ggml-base.bin)", error: null });
    expect(up.text(memo.sha)).toBe("We meet on Friday at nine.");
    // a file a tool made, or with nothing to transcribe it: kept as it is
    expect(up.add("speech.wav", new Uint8Array([4]), "audio/wav").status).toBe("ready");
    problem = "whisper.cpp isn't installed";
    expect(up.add("other.mp3", new Uint8Array([5]), "audio/mpeg", { transcribe: true }).status).toBe("ready");
    up.transcriber = () => ({ problem: () => null, transcribe: async () => Promise.reject(new Error("ffmpeg failed")) });
    const bad = up.add("bad.wav", new Uint8Array([6]), "audio/wav", { transcribe: true });
    expect(await up.ready(bad.sha)).toMatchObject({ status: "ready", error: "couldn't transcribe: ffmpeg failed" });
  });
});

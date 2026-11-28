import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Settings reads MYLLAMA_HOME at import time, so set it before importing.
const home = mkdtempSync(join(tmpdir(), "myllama-cfg-"));
process.env.MYLLAMA_HOME = home;
process.env.MYLLAMA_SECRETS = "file";
const { Settings } = await import("./config.ts");
const { Secrets } = await import("./secrets.ts");

afterAll(() => rmSync(home, { recursive: true, force: true }));

describe("Settings", () => {
  beforeAll(() => {
    writeFileSync(
      join(home, "config.yaml"),
      "# my notes\ndefaults:\n  model: ollama:llama3.2:3b   # fast\n  effort: low\nsearch:\n  backend: searxng   # kept even though M3 doesn't know it\n",
    );
  });

  it("loads with defaults and built-in providers", () => {
    const s = new Settings();
    expect(s.config.defaultModel).toBe("ollama:llama3.2:3b");
    expect(s.config.defaultEffort).toBe("low");
    expect(s.config.skills).toEqual({ claude: "off", disabled: [] }); // only myllama's own skills by default
    expect(s.config.maxOutputTokens).toBe(64_000);
    expect(s.config.providers.map((p) => p.id)).toEqual(["ollama", "anthropic", "openai", "mistral", "claude-code", "codex", "vibe"]);
    expect(s.config.providers.find((p) => p.id === "anthropic")).toMatchObject({ apiKey: "${keychain:anthropic}", builtIn: true });
  });

  it("writes changes in place, keeping comments and unknown sections", () => {
    const s = new Settings();
    s.apply("config", [{ path: ["defaults", "effort"], value: "high" }]);
    const text = readFileSync(join(home, "config.yaml"), "utf8");
    expect(text).toContain("# my notes");
    expect(text).toContain("# fast");
    expect(text).toContain("backend: searxng");
    expect(text).toMatch(/effort: high/);
    expect(s.config.defaultEffort).toBe("high");
  });

  it("rejects invalid values without writing", () => {
    const s = new Settings();
    const before = readFileSync(join(home, "config.yaml"), "utf8");
    expect(() => s.apply("config", [{ path: ["defaults", "effort"], value: "extreme" }])).toThrow(/defaults\.effort/);
    expect(() => s.writeRaw("config", "defaults: [oops")).toThrow();
    expect(readFileSync(join(home, "config.yaml"), "utf8")).toBe(before);
  });

  it("creates providers.yaml on first write and merges entries over built-ins", () => {
    const s = new Settings();
    s.apply("providers", [
      { path: ["providers", "lmstudio"], value: { type: "openai", baseUrl: "http://127.0.0.1:1234/v1", api: "chat" } },
      { path: ["providers", "openai", "enabled"], value: false },
    ]);
    const lm = s.config.providers.find((p) => p.id === "lmstudio")!;
    expect(lm).toMatchObject({ type: "openai", baseUrl: "http://127.0.0.1:1234/v1", api: "chat", enabled: true, builtIn: false });
    expect(s.config.providers.find((p) => p.id === "openai")).toMatchObject({ enabled: false, apiKey: "${keychain:openai}" });
    expect(readFileSync(join(home, "providers.yaml"), "utf8")).toMatch(/^# myllama providers/);
  });

  it("keeps the last good config when a file is edited into an invalid state", () => {
    const s = new Settings();
    writeFileSync(join(home, "models.yaml"), "overrides:\n  ollama:x:\n    numCtx: -5\n");
    s.reload();
    expect(s.fileState("models").error).toMatch(/numCtx/);
    expect(s.config.modelOverrides).toEqual({});
    writeFileSync(join(home, "models.yaml"), "overrides:\n  ollama:x:\n    numCtx: 8192\n");
    s.reload();
    expect(s.fileState("models").error).toBeNull();
    expect(s.config.modelOverrides["ollama:x"]).toMatchObject({ numCtx: 8192 });
  });
});

describe("Secrets (file backend)", () => {
  it("stores keys in secrets.env with mode 600 and resolves references", async () => {
    const sec = await Secrets.create(home);
    expect(sec.backend).toBe("file");
    sec.set("anthropic", "sk-test-123");
    expect(statSync(join(home, "secrets.env")).mode & 0o777).toBe(0o600);
    expect(sec.resolve("${keychain:anthropic}")).toEqual({ value: "sk-test-123", source: "file", secretName: "anthropic" });
    sec.delete("anthropic");
    expect(sec.resolve("${keychain:anthropic}").value).toBeNull();
  });

  it("falls back to the provider's env var, and resolves env refs and literals", async () => {
    const sec = await Secrets.create(home);
    process.env.OPENAI_API_KEY = "from-env";
    process.env.MY_URL = "http://x";
    try {
      expect(sec.resolve("${keychain:openai}")).toMatchObject({ value: "from-env", source: "env" });
      expect(sec.resolve("${env:MY_URL}")).toMatchObject({ value: "http://x", source: "env" });
      expect(sec.resolve("${env:NOPE:-fallback}")).toMatchObject({ value: "fallback" });
      expect(sec.resolve("plain")).toMatchObject({ value: "plain", source: "literal" });
    } finally {
      delete process.env.OPENAI_API_KEY;
      delete process.env.MY_URL;
    }
  });
});

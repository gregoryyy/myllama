// Provider extensions (M35): Claude Code, Codex and Vibe exist only when their extension is added,
// and an extension used at the user's own risk runs only after its terms are accepted.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Provider } from "@myllama/core";
import { afterAll, describe, expect, it } from "vitest";

const home = mkdtempSync(join(tmpdir(), "myllama-prov-"));
process.env.MYLLAMA_HOME = home;
process.env.MYLLAMA_SECRETS = "file";
const { Settings } = await import("./config.ts");
const { Secrets } = await import("./secrets.ts");
const { Providers } = await import("./providers.ts");

afterAll(() => rmSync(home, { recursive: true, force: true }));

const fake = (id: string): Provider => ({
  id,
  status: async () => ({ id, available: true }),
  listModels: async () => [],
  chat: async function* () {},
});
const risk = { provider: "Anthropic (Claude plans)", terms: "https://example.com/terms", needs: ["a login"], note: "at your own risk" };

describe("provider extensions", () => {
  it("lists a subscription provider as not added until its extension registers it", async () => {
    const settings = new Settings();
    const providers = new Providers(settings.config, await Secrets.create(home));
    expect((await providers.status("claude-code")).error).toMatch(/just extension add claude-code/);
    expect(providers.get("claude-code")).toBeUndefined();
  });

  it("runs an added provider only after its terms are accepted", async () => {
    const settings = new Settings();
    const providers = new Providers(settings.config, await Secrets.create(home));
    providers.registerType({ type: "claude-code", create: ({ id }) => fake(id) }, { extension: "claude-code", title: "Claude Code", risk });
    providers.rebuild(settings.config);
    expect((await providers.status("claude-code")).error).toMatch(/accept Anthropic \(Claude plans\)'s terms/);
    expect(providers.extensionOf("claude-code")).toMatchObject({ extension: "claude-code", accepted: null, risk });

    settings.apply("providers", [{ path: ["providers", "claude-code", "termsAccepted"], value: "2026-11-29" }]);
    providers.rebuild(settings.config);
    expect(providers.get("claude-code")?.id).toBe("claude-code");
    expect(providers.extensionOf("claude-code")?.accepted).toBe("2026-11-29");
    expect(providers.billingOf("claude-code")).toBe("subscription");
  });

  it("needs no acceptance for an extension without a risk note", async () => {
    const settings = new Settings();
    const providers = new Providers(settings.config, await Secrets.create(home));
    providers.registerType({ type: "vibe", create: ({ id }) => fake(id) }, { extension: "vibe", title: "Vibe" });
    providers.rebuild(settings.config);
    expect(providers.get("vibe")?.id).toBe("vibe");
  });
});

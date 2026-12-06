// OAuth sign-in for HTTP MCP servers (ROAD.md M32), on the MCP SDK's client auth: a server that
// answers 401 is discovered (its protected-resource and authorization-server metadata), myllama
// registers itself as a client when the server allows it (dynamic client registration), and the
// server shows "Sign in" in Settings → MCP. The link opens the provider's page in your browser; it
// sends you back to /api/mcp/oauth/callback, which finishes the exchange (PKCE) and starts the
// server again. The client registration and the tokens are kept in the secret store (the Keychain),
// one entry per server; refreshing tokens is the SDK's.
import { createHash, randomBytes } from "node:crypto";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";

/** Where the provider sends the browser back to (exempt from the launch token: the state is checked instead). */
export const OAUTH_CALLBACK_PATH = "/api/mcp/oauth/callback";

export interface SecretStore {
  get(name: string): string | null;
  set(name: string, value: string): void;
  delete(name: string): void;
}

/** The secret-store name of a server's OAuth state ([a-z0-9_-], at most 40 characters). */
export const secretName = (server: string) => `mcp-oauth-${createHash("sha256").update(server).digest("hex").slice(0, 16)}`;

interface Saved {
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
}

/** sign-ins waiting for their callback: state → server */
const waiting = new Map<string, { server: string; at: number }>();

/** The server a callback's state belongs to (once; stale after 15 minutes). */
export function takeState(state: string): string | null {
  const w = waiting.get(state);
  waiting.delete(state);
  return w && Date.now() - w.at < 15 * 60_000 ? w.server : null;
}

export class McpOAuth implements OAuthClientProvider {
  private verifier: string | null = null;
  /** the provider's sign-in page, once the server asked for it */
  signInUrl: string | null = null;

  constructor(
    private readonly server: string,
    private readonly store: SecretStore,
    private readonly callback: string,
  ) {}

  get redirectUrl(): string {
    return this.callback;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "myllama",
      redirect_uris: [this.callback],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }

  state(): string {
    const s = randomBytes(24).toString("base64url");
    waiting.set(s, { server: this.server, at: Date.now() });
    return s;
  }

  private read(): Saved {
    try {
      return JSON.parse(this.store.get(secretName(this.server)) ?? "{}") as Saved;
    } catch {
      return {};
    }
  }
  private write(patch: Saved): void {
    this.store.set(secretName(this.server), JSON.stringify({ ...this.read(), ...patch }));
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    return this.read().client;
  }
  saveClientInformation(client: OAuthClientInformationMixed): void {
    this.write({ client });
  }
  tokens(): OAuthTokens | undefined {
    return this.read().tokens;
  }
  saveTokens(tokens: OAuthTokens): void {
    this.write({ tokens });
    this.signInUrl = null;
  }
  redirectToAuthorization(url: URL): void {
    // not opened from here: Settings → MCP shows the link, so the browser you use signs in;
    // the server names it, so only a web address is shown (a javascript: link would run in myllama, M28)
    this.signInUrl = url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  }
  saveCodeVerifier(v: string): void {
    this.verifier = v;
  }
  codeVerifier(): string {
    if (!this.verifier) throw new Error("no sign-in is waiting for this server");
    return this.verifier;
  }
  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): void {
    if (scope === "verifier") this.verifier = null;
    else if (scope === "tokens") this.write({ tokens: undefined });
    else if (scope === "client") this.write({ client: undefined });
    else if (scope === "all") this.signOut();
  }

  /** Forget the tokens and the registration. */
  signOut(): void {
    this.store.delete(secretName(this.server));
    this.verifier = null;
    this.signInUrl = null;
  }

  get signedIn(): boolean {
    return !!this.read().tokens;
  }
}

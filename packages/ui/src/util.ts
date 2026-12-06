// localStorage holds only per-viewer conveniences; every access is guarded (private windows, blocked storage).
export const storage = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string | null): void {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch {
      /* ignore */
    }
  },
};

export function formatTokens(n: number | undefined): string {
  if (n === undefined) return "–";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1).replace(/\.0$/, "")}k`;
  return String(n);
}

/** A cost in dollars: "$0", "$0.0042", "$3.50", "$1,204". */
export function formatUsd(n: number): string {
  if (n === 0) return "$0";
  if (n < 0.01) return `$${n.toFixed(4)}`;
  if (n < 100) return `$${n.toFixed(2)}`;
  return `$${Math.round(n).toLocaleString()}`;
}

export function formatBytes(n: number | undefined): string {
  if (!n) return "";
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  return n >= 1e3 ? `${Math.round(n / 1e3)} KB` : `${Math.round(n)} B`;
}

export function formatMs(ms: number | undefined): string {
  if (ms === undefined) return "";
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

export function modelLabel(ref: string | undefined): string {
  if (!ref) return "";
  return ref.replace(/^[^:]+:/, "").replace(/:latest$/, "");
}

export type DateBucket = "Today" | "Yesterday" | "Previous 7 days" | "Previous 30 days" | "Older";

export function dateBucket(iso: string, now = new Date()): DateBucket {
  const d = new Date(iso);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = 86_400_000;
  const t = d.getTime();
  if (t >= startOfToday) return "Today";
  if (t >= startOfToday - day) return "Yesterday";
  if (t >= startOfToday - 7 * day) return "Previous 7 days";
  if (t >= startOfToday - 30 * day) return "Previous 30 days";
  return "Older";
}

const PROVIDER_LABELS: Record<string, string> = {
  ollama: "Ollama",
  anthropic: "Anthropic",
  openai: "OpenAI",
  "claude-code": "Claude (subscription)",
  codex: "Codex (subscription)",
  mistral: "Mistral",
  vibe: "Mistral Vibe (subscription)",
};

export function providerLabel(id: string): string {
  return PROVIDER_LABELS[id] ?? id;
}

/**
 * A plain sentence for an error from reaching a provider or service (`fetch failed (connect
 * ECONNREFUSED 127.0.0.1:11434)`), or null when the text isn't one this knows.
 */
export function plainConnectionError(raw: string): string | null {
  if (/ECONNREFUSED/i.test(raw)) return "Not running, or not at this address.";
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(raw)) return "The address wasn't found.";
  if (/ETIMEDOUT|timed? ?out|TimeoutError|aborted/i.test(raw)) return "It didn't answer in time.";
  if (/ECONNRESET|socket hang up|EPIPE/i.test(raw)) return "The connection was dropped.";
  if (/EHOSTUNREACH|ENETUNREACH/i.test(raw)) return "The network can't reach it.";
  if (/certificate|CERT_|SSL routines/i.test(raw)) return "Its certificate wasn't accepted.";
  if (/\b401\b|unauthori[sz]ed|invalid.{0,10}api.?key/i.test(raw)) return "The key was refused.";
  if (/\b403\b|forbidden/i.test(raw)) return "Access was refused.";
  if (/\b429\b|rate.?limit|too many requests/i.test(raw)) return "Too many requests just now; try again in a minute.";
  if (/fetch failed|network ?error|failed to fetch/i.test(raw)) return "Couldn't connect.";
  return null;
}

// The Search tab: the web search provider and its keys.
import type { SettingsView } from "@myllama/core";
import { useState } from "react";
import { api } from "../../api.ts";
import { btn, btnPrimary } from "../ui/ui.tsx";
import { CommitInput, ErrorNote, Field, Section, input, useSettingsAction } from "./settingsKit.tsx";
import { safeHref } from "@myllama/markdown";
import { ConnectionError } from "@myllama/ui/page";

function SearchKeyRow({ name, label, status }: { name: "brave" | "tavily"; label: string; status: SettingsView["search"]["keys"]["brave"] }) {
  const { run, error, busy } = useSettingsAction();
  const [key, setKey] = useState("");
  const where =
    status.source === "keychain"
      ? "Stored in the macOS Keychain"
      : status.source === "file"
        ? "Stored in secrets.env"
        : status.source === "env"
          ? "From an environment variable"
          : "No key set";
  return (
    <Field label={`${label} API key`} description={where}>
      <form
        className="flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await run(() => api.setSearchKey(name, key))) setKey("");
        }}
      >
        <input
          aria-label={`${label} API key`}
          className={input}
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={status.set ? "•••••••• (enter a new key to replace it)" : "Paste API key"}
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
        <button type="submit" className={btnPrimary} disabled={!key.trim() || busy}>
          Save
        </button>
        {(status.source === "keychain" || status.source === "file") && (
          <button
            type="button"
            className={btn}
            disabled={busy}
            onClick={() => confirm(`Remove the stored ${label} key?`) && void run(() => api.deleteSearchKey(name))}
          >
            Remove
          </button>
        )}
      </form>
      {error && (
        <div className="mt-2">
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
    </Field>
  );
}

export function SearchTab({ view }: { view: SettingsView }) {
  const { run, error } = useSettingsAction();
  const sv = view.search;
  const [query, setQuery] = useState("ollama release notes");
  const [test, setTest] = useState<{ ok: boolean; text: string; results?: Array<{ title: string; url: string }> } | null>(null);
  const [testing, setTesting] = useState(false);
  const runTest = async () => {
    setTesting(true);
    setTest(null);
    try {
      const r = await api.testSearch(query);
      setTest(r.ok ? { ok: true, text: `${r.provider}: ${r.results?.length ?? 0} results`, results: r.results } : { ok: false, text: r.error ?? "failed" });
    } catch (err) {
      setTest({ ok: false, text: (err as Error).message });
    } finally {
      setTesting(false);
    }
  };
  return (
    <div>
      <p className="mb-4 text-sm text-neutral-500">
        With <strong>Web</strong> on in the composer, myllama searches the web with your message before the model answers and gives it the results as numbered
        sources. This works with every model. Settings are saved under <code>search:</code> in config.yaml.
      </p>
      {error && (
        <div className="mb-4">
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
      <Section
        title="Provider"
        description={sv.active ? `In use now: ${sv.providers.find((p) => p.id === sv.active)?.name ?? sv.active}` : "No provider is usable yet."}
      >
        <Field label="Search with" description="Auto tries SearXNG (if set up), then Brave or Tavily (if a key is set), then DuckDuckGo, then Wikipedia.">
          <select
            aria-label="Search provider"
            className={input}
            value={sv.provider}
            onChange={(e) => void run(() => api.patchSettings("config", [{ path: ["search", "provider"], value: e.target.value }]))}
          >
            <option value="auto">Auto</option>
            {sv.providers.map((p) => (
              <option key={p.id} value={p.id} disabled={!p.available}>
                {p.name}
                {p.available ? "" : ` (${p.reason})`}
              </option>
            ))}
          </select>
        </Field>
        <Field label="SearXNG URL" description="Your own instance with JSON output enabled (see services/searxng).">
          <CommitInput
            ariaLabel="SearXNG URL"
            type="url"
            placeholder="http://127.0.0.1:8888"
            value={sv.searxngUrl ?? ""}
            onCommit={(v) =>
              void run(() =>
                api.patchSettings("config", [
                  v.trim() ? { path: ["search", "searxng", "url"], value: v.trim() } : { path: ["search", "searxng", "url"], delete: true },
                ]),
              )
            }
          />
        </Field>
        <SearchKeyRow name="brave" label="Brave Search" status={sv.keys.brave} />
        <SearchKeyRow name="tavily" label="Tavily" status={sv.keys.tavily} />
      </Section>
      <Section title="Providers">
        <ul className="space-y-2">
          {sv.providers.map((p) => (
            <li key={p.id} className="flex items-start gap-2 text-sm">
              <span
                className={`mt-1.5 inline-block h-2 w-2 shrink-0 rounded-full ${p.available ? "bg-green-500" : "bg-neutral-300 dark:bg-neutral-600"}`}
                aria-hidden
              />
              <span>
                <span className="font-medium">{p.name}</span> <span className="text-neutral-500">— {p.description}</span>
                {!p.available && <span className="text-neutral-400"> ({p.reason})</span>}
              </span>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Try it">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void runTest();
          }}
        >
          <input aria-label="Test search query" className={input} value={query} onChange={(e) => setQuery(e.target.value)} />
          <button type="submit" className={btn} disabled={testing || !query.trim()}>
            {testing ? "Searching…" : "Search"}
          </button>
        </form>
        {test && (
          <div className={`text-sm ${test.ok ? "" : "text-red-700 dark:text-red-400"}`}>
            <div className="mb-1">{test.ok ? test.text : <ConnectionError raw={test.text} />}</div>
            {test.results && (
              <ol className="list-decimal space-y-0.5 pl-5">
                {test.results.map((r) => (
                  <li key={r.url}>
                    <a href={safeHref(r.url)} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline dark:text-blue-400">
                      {r.title}
                    </a>
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}
      </Section>
    </div>
  );
}

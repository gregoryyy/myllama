// Settings page (DESIGN.md §8). Everything here writes to ~/.myllama/*.yaml (comments kept) or the
// secret store; edits made to those files by hand show up here live.
import { type ModelInfo } from "@myllama/core";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api.ts";
import { navigate } from "../../router.ts";
import { IconKey } from "../ui/icons.tsx";
import { PromptTab } from "./PromptTab.tsx";
import { MemoryTab } from "./MemoryTab.tsx";
import { VoiceTab } from "./VoiceTab.tsx";
import { ServicesTab } from "./ServicesTab.tsx";
import { RulesTab } from "./RulesTab.tsx";
import { ApisTab } from "./ApisTab.tsx";
import { OllamaTab } from "./OllamaTab.tsx";
import { McpTab } from "./McpTab.tsx";
import { PrivacyTab } from "./Privacy.tsx";
import { ErrorNote } from "./settingsKit.tsx";
import { GeneralTab } from "./GeneralTab.tsx";
import { ProvidersTab } from "./ProvidersTab.tsx";
import { ModelsTab } from "./ModelsTab.tsx";
import { SearchTab } from "./SearchTab.tsx";
import { FilesTab } from "./FilesTab.tsx";

const TABS = [
  { id: "general", label: "General" },
  { id: "prompt", label: "Prompt" },
  { id: "memory", label: "Memory" },
  { id: "voice", label: "Voice" },
  { id: "providers", label: "Providers" },
  { id: "models", label: "Models" },
  { id: "ollama", label: "Local models" },
  { id: "search", label: "Search" },
  { id: "mcp", label: "MCP" },
  { id: "apis", label: "APIs" },
  { id: "privacy", label: "Privacy" },
  { id: "rules", label: "Rules" },
  { id: "services", label: "Services" },
  { id: "files", label: "Files" },
] as const;
type TabId = (typeof TABS)[number]["id"];

export function SettingsPage({ tab, models }: { tab: string | null; models: ModelInfo[] }) {
  const active: TabId = (TABS.find((t) => t.id === tab)?.id ?? "general") as TabId;
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  const fileErrors = settings.data?.files.filter((f) => f.error) ?? [];

  return (
    <div className="h-full overflow-y-auto">
      <div className={`mx-auto px-4 pb-16 pt-2 ${active === "prompt" || active === "ollama" ? "max-w-5xl" : "max-w-3xl"}`}>
        <h1 className="mb-4 text-2xl font-semibold tracking-tight">Settings</h1>
        <nav className="mb-6 flex gap-1 overflow-x-auto border-b border-neutral-200 dark:border-neutral-800" aria-label="Settings sections">
          {TABS.map((t) => (
            <a
              key={t.id}
              href={`/settings/${t.id}`}
              onClick={(e) => {
                e.preventDefault();
                navigate(`/settings/${t.id}`, { replace: true });
              }}
              aria-current={t.id === active ? "page" : undefined}
              className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm ${
                t.id === active ? "border-neutral-900 font-medium dark:border-neutral-100" : "border-transparent text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200"
              }`}
            >
              {t.label}
            </a>
          ))}
        </nav>
        {settings.isError && <ErrorNote>Couldn't load settings: {(settings.error as Error).message}</ErrorNote>}
        {fileErrors.length > 0 && active !== "files" && (
          <div className="mb-4">
            <ErrorNote>
              {fileErrors.map((f) => `${f.name}.yaml: ${f.error}`).join(" · ")} — fix it in the Files tab; the last valid settings are in use.
            </ErrorNote>
          </div>
        )}
        {settings.data && (
          <>
            {active === "general" && <GeneralTab view={settings.data} models={models} />}
            {active === "prompt" && <PromptTab />}
            {active === "memory" && <MemoryTab />}
            {active === "voice" && <VoiceTab />}
            {active === "services" && <ServicesTab />}
            {active === "rules" && <RulesTab />}
            {active === "apis" && <ApisTab />}
            {active === "ollama" && <OllamaTab />}
            {active === "providers" && <ProvidersTab view={settings.data} />}
            {active === "models" && <ModelsTab view={settings.data} models={models} />}
            {active === "search" && <SearchTab view={settings.data} />}
            {active === "mcp" && <McpTab />}
            {active === "privacy" && <PrivacyTab />}
            {active === "files" && <FilesTab view={settings.data} />}
          </>
        )}
        <p className="mt-10 text-xs text-neutral-500">
          <IconKey size={12} className="mr-1 inline-block align-[-1px]" />
          Settings live in <code className="break-all">{settings.data?.home ?? "~/.myllama"}</code>; edits made there by hand appear here immediately.
        </p>
      </div>
    </div>
  );
}

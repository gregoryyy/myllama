// Settings page (ARCH.md §3). Everything here writes to ~/.myllama/*.yaml (comments kept) or the
// secret store; edits made to those files by hand show up here live.
import type { ModelInfo } from "@myllama/core";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api.ts";
import { navigate } from "../../router.ts";
import { IconGear, IconKey } from "../ui/icons.tsx";
import { Select } from "../ui/ui.tsx";
import { PageLayout } from "@myllama/ui/page";
import { PromptTab } from "./PromptTab.tsx";
import { ServicesTab } from "./ServicesTab.tsx";
import { RulesTab } from "./RulesTab.tsx";
import { OllamaTab } from "./OllamaTab.tsx";
import { McpTab } from "./McpTab.tsx";
import { PrivacyTab } from "./Privacy.tsx";
import { ErrorNote } from "./settingsKit.tsx";
import { GeneralTab } from "./GeneralTab.tsx";
import { ProvidersTab } from "./ProvidersTab.tsx";
import { ModelsTab } from "./ModelsTab.tsx";
import { SearchTab } from "./SearchTab.tsx";
import { FilesTab } from "./FilesTab.tsx";
import { extensions } from "../../extensions.ts";
import type { ComponentType } from "react";

/** The groups the tabs are listed under; an extension's tab joins the group of the tab it follows. */
const GROUPS: Array<{ label: string; tabs: Array<{ id: string; label: string }> }> = [
  {
    label: "Chats",
    tabs: [
      { id: "general", label: "General" },
      { id: "prompt", label: "Prompt" },
      { id: "privacy", label: "Privacy" },
    ],
  },
  {
    label: "Providers and models",
    tabs: [
      { id: "providers", label: "Providers" },
      { id: "models", label: "Models" },
      { id: "ollama", label: "Ollama" },
    ],
  },
  {
    label: "Tools",
    tabs: [
      { id: "search", label: "Search" },
      { id: "mcp", label: "MCP" },
      { id: "rules", label: "Rules" },
    ],
  },
  {
    label: "System",
    tabs: [
      { id: "services", label: "Services" },
      { id: "files", label: "Files" },
    ],
  },
];

type Tab = { id: string; label: string; group: string; wide?: boolean; Component?: ComponentType };

/** The core tabs with the extensions' tabs placed after the one each names (M34), each with its group. */
function allTabs(): Tab[] {
  const tabs: Tab[] = GROUPS.flatMap((g) => g.tabs.map((t) => ({ ...t, group: g.label })));
  for (const x of extensions())
    for (const t of x.web.settingsTabs ?? []) {
      const at = t.after ? tabs.findIndex((c) => c.id === t.after) : -1;
      if (at < 0) tabs.push({ ...t, group: "Extensions" });
      else tabs.splice(at + 1, 0, { ...t, group: tabs[at]!.group });
    }
  return tabs;
}

/** The tabs by group, in order. */
function grouped(tabs: Tab[]): Array<[string, Tab[]]> {
  const out = new Map<string, Tab[]>();
  for (const t of tabs) out.set(t.group, [...(out.get(t.group) ?? []), t]);
  return [...out];
}

const go = (id: string) => navigate(`/settings/${id}`, { replace: true });

/** The tabs: a list under group headings beside the page from md up, a select above it on a phone. */
function SettingsNav({ tabs, active }: { tabs: Tab[]; active: string }) {
  const groups = grouped(tabs);
  return (
    <>
      <Select value={active} onChange={(e) => go(e.target.value)} aria-label="Settings section" className="w-full md:hidden">
        {groups.map(([group, list]) => (
          <optgroup key={group} label={group}>
            {list.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </optgroup>
        ))}
      </Select>
      <nav aria-label="Settings sections" className="hidden md:sticky md:top-0 md:flex md:flex-col md:gap-4 md:self-start">
        {groups.map(([group, list]) => (
          <div key={group}>
            <div className="px-3 pb-1 text-xs font-medium text-neutral-500">{group}</div>
            <ul className="flex flex-col">
              {list.map((t) => (
                <li key={t.id}>
                  <a
                    href={`/settings/${t.id}`}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey) return;
                      e.preventDefault();
                      go(t.id);
                    }}
                    aria-current={t.id === active ? "page" : undefined}
                    className={`block rounded-lg px-3 py-1.5 text-sm ${
                      t.id === active
                        ? "bg-neutral-200/70 font-medium text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100"
                        : "text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800/60 dark:hover:text-neutral-100"
                    }`}
                  >
                    {t.label}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
    </>
  );
}

export function SettingsPage({ tab, models }: { tab: string | null; models: ModelInfo[] }) {
  const TABS = allTabs();
  const current = TABS.find((t) => t.id === tab) ?? TABS[0]!;
  const active = current.id;
  const Ext = current.Component;
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  const fileErrors = settings.data?.files.filter((f) => f.error) ?? [];
  const wide = active === "prompt" || active === "ollama" || current.wide;

  return (
    <PageLayout title="Settings" icon={IconGear} width="wide">
      <div className="grid gap-6 md:grid-cols-[11rem_minmax(0,1fr)] md:gap-8">
        <SettingsNav tabs={TABS} active={active} />
        <div className={`flex min-w-0 flex-col gap-4 ${wide ? "" : "max-w-3xl"}`}>
          {settings.isError && <ErrorNote>Couldn't load settings: {(settings.error as Error).message}</ErrorNote>}
          {fileErrors.length > 0 && active !== "files" && (
            <ErrorNote>
              {fileErrors.map((f) => `${f.name}.yaml: ${f.error}`).join(" · ")} — fix it in the Files tab; the last valid settings are in use.
            </ErrorNote>
          )}
          {settings.data && (
            <>
              {active === "general" && <GeneralTab view={settings.data} models={models} />}
              {active === "prompt" && <PromptTab />}
              {active === "services" && <ServicesTab />}
              {active === "rules" && <RulesTab />}
              {active === "ollama" && <OllamaTab />}
              {active === "providers" && <ProvidersTab view={settings.data} />}
              {active === "models" && <ModelsTab view={settings.data} models={models} />}
              {active === "search" && <SearchTab view={settings.data} />}
              {active === "mcp" && <McpTab />}
              {active === "privacy" && <PrivacyTab />}
              {active === "files" && <FilesTab view={settings.data} />}
              {Ext && <Ext />}
            </>
          )}
          <p className="mt-6 text-xs text-neutral-500">
            <IconKey size={12} className="mr-1 inline-block align-[-1px]" />
            Settings live in <code className="break-all">{settings.data?.home ?? "~/.myllama"}</code>; edits made there by hand appear here immediately.
          </p>
        </div>
      </div>
    </PageLayout>
  );
}

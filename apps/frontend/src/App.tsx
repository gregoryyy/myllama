import type { Conversation, OllamaPullJob } from "@myllama/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { setKokoroVoices } from "./voice/speech.ts";
import { emitServerEvent, type ServerEvent } from "./events.ts";
import { ChatView } from "./components/chat/ChatView.tsx";
import { ProjectPage } from "./components/pages/ProjectPage.tsx";
import { EditableTitle } from "./components/chat/RenameChat.tsx";
import { DocumentWindow } from "./components/canvas/DocumentWindow.tsx";
import { StatsPage } from "./components/pages/StatsPage.tsx";
import { LibraryPage } from "./components/pages/LibraryPage.tsx";
import { SkillsPage } from "./components/pages/SkillsPage.tsx";
import { StarredPage } from "./components/pages/StarredPage.tsx";
import { NotesPage } from "./components/pages/NotesPage.tsx";
import { SearchPage } from "./components/pages/SearchPage.tsx";
import { IconSidebar } from "./components/ui/icons.tsx";
import { SettingsPage } from "./components/settings/Settings.tsx";
import { Sidebar } from "./components/pages/Sidebar.tsx";
import { navigate, useRoute } from "./router.ts";
import { storage } from "./util.ts";

const SIDEBAR_KEY = "myllama.sidebar";

/** Refresh settings, models and provider status when config files or keys change (DESIGN.md §8.2). */
function useLiveConfig() {
  const qc = useQueryClient();
  useEffect(() => {
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      es = new EventSource("/api/events");
      es.onmessage = (m) => {
        try {
          const ev = JSON.parse(m.data) as ServerEvent;
          if (ev.type === "config_changed") {
            void qc.invalidateQueries({ queryKey: ["settings"] });
            void qc.invalidateQueries({ queryKey: ["models"] });
            void qc.invalidateQueries({ queryKey: ["info"] });
          }
          if (ev.type === "projects_changed") {
            void qc.invalidateQueries({ queryKey: ["projects"] });
            void qc.invalidateQueries({ queryKey: ["projectDocs"] });
          }
          if (ev.type === "document_changed") void qc.invalidateQueries({ queryKey: ["document", ev.id] });
          if (ev.type === "library_status") void qc.invalidateQueries({ queryKey: ["library"] });
          if (ev.type === "mcp_changed") void qc.invalidateQueries({ queryKey: ["mcp"] });
          if (ev.type === "pseudonyms_changed" || ev.type === "names_found") {
            void qc.invalidateQueries({ queryKey: ["pseudonyms"] });
            void qc.invalidateQueries({ queryKey: ["foundNames"] });
          }
          if (ev.type === "rules_changed") void qc.invalidateQueries({ queryKey: ["rules"] });
          if (ev.type === "apis_changed") {
            void qc.invalidateQueries({ queryKey: ["apis"] });
            void qc.invalidateQueries({ queryKey: ["tools"] });
          }
          if (ev.type === "memory_changed") {
            void qc.invalidateQueries({ queryKey: ["memory"] });
            void qc.invalidateQueries({ queryKey: ["context"] });
          }
          if (ev.type === "research_changed") void qc.invalidateQueries({ queryKey: ["conversation", ev.conversationId] });
          if (ev.type === "annotations_changed") {
            void qc.invalidateQueries({ queryKey: ["annotations"] });
            void qc.invalidateQueries({ queryKey: ["tags"] });
          }
          if (ev.type === "skills_changed") {
            void qc.invalidateQueries({ queryKey: ["skills"] });
            void qc.invalidateQueries({ queryKey: ["context"] });
          }
          if (ev.type === "models_changed") {
            void qc.invalidateQueries({ queryKey: ["models"] });
            void qc.invalidateQueries({ queryKey: ["ollama"] });
          }
          if (ev.type === "ollama_pull")
            qc.setQueryData<OllamaPullJob[]>(["ollama", "pulls"], (list = []) => [ev.job, ...list.filter((j) => j.id !== ev.job.id)]);
          if (ev.type === "projects_changed" || ev.type === "file_changed") {
            void qc.invalidateQueries({ queryKey: ["project"] });
            void qc.invalidateQueries({ queryKey: ["context"] });
          }
          emitServerEvent(ev);
        } catch {
          /* ignore malformed events */
        }
      };
      es.onerror = () => {
        es?.close();
        retry = setTimeout(connect, 3000);
      };
    };
    connect();
    return () => {
      clearTimeout(retry);
      es?.close();
    };
  }, [qc]);
}

export function App() {
  const route = useRoute();
  const conversationId = route.page === "chat" ? route.conversationId : null;
  const qc = useQueryClient();
  const [sidebarOpen, setSidebarOpen] = useState(() => storage.get(SIDEBAR_KEY) !== "closed" && window.innerWidth >= 768);
  useLiveConfig();

  const info = useQuery({ queryKey: ["info"], queryFn: api.info, refetchInterval: 30_000 });
  const models = useQuery({ queryKey: ["models"], queryFn: () => api.models(), refetchInterval: 60_000 });
  // Kokoro's voices, for reading aloud (M24); the worker may still be starting, so look again later
  const voice = useQuery({ queryKey: ["voice"], queryFn: api.voice, staleTime: 60_000, refetchInterval: (q) => (q.state.data?.speech?.kokoro.problem?.includes("starting") ? 10_000 : false) });
  useEffect(() => setKokoroVoices(voice.data?.speech?.kokoro.voices ?? []), [voice.data]);
  const chatModelCount = (models.data ?? []).filter((m) => m.capabilities.chat).length;

  const providers = info.data?.providers ?? [];
  const ollama = providers.find((p) => p.id === "ollama");
  const unavailable = providers.filter((p) => !p.available && p.error !== "disabled");
  // Only nag about Ollama when nothing else can answer either.
  const ollamaError = info.isError
    ? "Can't reach the myllama server."
    : ollama && !ollama.available && ollama.error !== "disabled" && models.isSuccess && chatModelCount === 0
      ? `Ollama is not reachable (${ollama.error ?? "unknown error"}). Start it with \`ollama serve\`, or add an API key in Settings.`
      : undefined;

  const { data: conversations } = useQuery<Conversation[]>({ queryKey: ["conversations"], queryFn: api.conversations });
  const { data: projects } = useQuery({ queryKey: ["projects"], queryFn: api.projects });
  const routeProject = route.page === "project" || route.page === "chat" ? route.projectId : undefined;
  const title =
    route.page === "settings"
      ? "Settings"
      : route.page === "stats"
        ? "Stats"
        : route.page === "starred"
          ? "Starred"
          : route.page === "search"
            ? "Search"
          : route.page === "notes"
            ? route.tag ? `Notes · #${route.tag}` : "Notes"
        : route.page === "library"
          ? "Library"
        : route.page === "skills"
          ? route.name ?? "Skills"
      : route.page === "project"
        ? [projects?.find((p) => p.id === route.projectId)?.name, route.view === "settings" ? "settings" : null].filter(Boolean).join(" · ")
        : conversations?.find((c) => c.id === conversationId)?.title;
  useEffect(() => {
    document.title = title ? `${title} · myllama` : "myllama";
  }, [title]);
  // ⌘⇧F / Ctrl+Shift+F: search across chats
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        navigate("/search");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (route.page === "document") return <DocumentWindow documentId={route.documentId} />;

  const toggleSidebar = (open: boolean) => {
    setSidebarOpen(open);
    storage.set(SIDEBAR_KEY, open ? "open" : "closed");
  };

  return (
    <div className="flex h-full">
      {sidebarOpen && (
        <>
          <div className="fixed inset-0 z-20 bg-black/30 md:hidden" onClick={() => toggleSidebar(false)} />
          <div className="fixed inset-y-0 left-0 z-30 md:static md:z-auto">
            <Sidebar activeId={conversationId} activeProject={routeProject ?? null} settingsActive={route.page === "settings"}
              statsActive={route.page === "stats"} starredActive={route.page === "starred"} notesActive={route.page === "notes"}
              libraryActive={route.page === "library"} skillsActive={route.page === "skills"} onClose={() => toggleSidebar(false)} />
          </div>
        </>
      )}
      <main className="relative flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 px-2">
          {!sidebarOpen && (
            <button
              type="button"
              onClick={() => toggleSidebar(true)}
              title="Show sidebar"
              className="rounded-lg p-2 text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
            >
              <IconSidebar size={18} />
            </button>
          )}
          <div className="flex min-w-0 flex-1 text-sm font-medium text-neutral-600 dark:text-neutral-300">
            {route.page === "chat" && conversationId && title ? <EditableTitle key={conversationId} id={conversationId} title={title} className="w-full max-w-xl" /> : <span className="truncate">{title ?? ""}</span>}
          </div>
          {/* chat actions (project, system prompt) are portaled in by ChatView */}
          <div id="header-actions" className="flex shrink-0 items-center gap-1" />
        </header>
        <div className="min-h-0 flex-1">
          {route.page === "settings" ? (
            <SettingsPage tab={route.tab} models={models.data ?? []} />
          ) : route.page === "stats" ? (
            <StatsPage />
          ) : route.page === "starred" ? (
            <StarredPage />
          ) : route.page === "search" ? (
            <SearchPage />
          ) : route.page === "notes" ? (
            <NotesPage tag={route.tag} />
          ) : route.page === "skills" ? (
            <SkillsPage name={route.name} />
          ) : route.page === "library" ? (
            <LibraryPage fileId={route.fileId} page={route.page_} models={models.data ?? []} />
          ) : route.page === "project" ? (
            <ProjectPage projectId={route.projectId} view={route.view} models={models.data ?? []} defaultModel={info.data?.defaultModel ?? null} />
          ) : (
            <ChatView
              projectId={route.projectId}
              conversationId={conversationId}
              models={models.data ?? []}
              modelsLoading={models.isFetching}
              onRefreshModels={async () => {
                qc.setQueryData(["models"], await api.models(true));
              }}
              defaultModel={info.data?.defaultModel ?? null}
              defaultEffort={info.data?.defaultEffort ?? "medium"}
              ollamaError={ollamaError}
              unavailable={unavailable}
              searchProvider={info.data?.search?.provider ?? null}
            />
          )}
        </div>
      </main>
    </div>
  );
}

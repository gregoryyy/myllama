import type { Conversation } from "@myllama/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { ChatView } from "./components/ChatView.tsx";
import { IconSidebar } from "./components/icons.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { useConversationId } from "./router.ts";
import { storage } from "./util.ts";

const SIDEBAR_KEY = "myllama.sidebar";

export function App() {
  const conversationId = useConversationId();
  const qc = useQueryClient();
  const [sidebarOpen, setSidebarOpen] = useState(() => storage.get(SIDEBAR_KEY) !== "closed" && window.innerWidth >= 768);

  const info = useQuery({ queryKey: ["info"], queryFn: api.info, refetchInterval: 30_000 });
  const models = useQuery({ queryKey: ["models"], queryFn: () => api.models(), refetchInterval: 60_000 });

  const ollama = info.data?.providers.find((p) => p.id === "ollama");
  const ollamaError = info.isError
    ? "Can't reach the myllama server."
    : ollama && !ollama.available
      ? `Ollama is not reachable (${ollama.error ?? "unknown error"}). Start it with \`ollama serve\` or the Ollama app.`
      : undefined;

  const { data: conversations } = useQuery<Conversation[]>({ queryKey: ["conversations"], queryFn: api.conversations });
  const title = conversations?.find((c) => c.id === conversationId)?.title;
  useEffect(() => {
    document.title = title ? `${title} · myllama` : "myllama";
  }, [title]);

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
            <Sidebar activeId={conversationId} onClose={() => toggleSidebar(false)} />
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
          <div className="truncate text-sm font-medium text-neutral-600 dark:text-neutral-300">{title ?? ""}</div>
        </header>
        <div className="min-h-0 flex-1">
          <ChatView
            conversationId={conversationId}
            models={models.data ?? []}
            modelsLoading={models.isFetching}
            onRefreshModels={async () => {
              qc.setQueryData(["models"], await api.models(true));
            }}
            defaultModel={info.data?.defaultModel ?? null}
            ollamaError={ollamaError}
          />
        </div>
      </main>
    </div>
  );
}

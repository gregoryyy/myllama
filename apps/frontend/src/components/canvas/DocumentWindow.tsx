// A canvas document in its own browser window (DESIGN.md §12.2 "pop out"). It stays in sync with the
// chat through the server's live events: every new version (yours or the model's) shows up here.
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { api } from "../../api.ts";
import { Canvas } from "./Canvas.tsx";

export function DocumentWindow({ documentId }: { documentId: string }) {
  const doc = useQuery({ queryKey: ["document", documentId, null], queryFn: () => api.document(documentId) });
  const convId = doc.data?.document.conversationId ?? null;
  const conv = useQuery({ queryKey: ["conversation", convId], queryFn: () => api.conversation(convId!), enabled: !!convId, refetchInterval: 5000 });
  useEffect(() => {
    document.title = doc.data ? `${doc.data.document.title} · myllama` : "myllama";
  }, [doc.data]);
  if (doc.isError) return <div className="p-8 text-sm text-neutral-500">This document doesn't exist (any more).</div>;
  return (
    <div className="h-full">
      <Canvas
        openIds={[documentId]}
        activeId={documentId}
        onActivate={() => undefined}
        onCloseDoc={() => window.close()}
        leafId={conv.data?.conversation.activeLeafId ?? null}
        live={{}}
        layout="window"
      />
    </div>
  );
}

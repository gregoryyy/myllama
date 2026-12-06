// The composer's Tools menu wired to a chat's choices: web search and how, the library, documents by
// handle, calculator, MCP servers and APIs. Split out of ChatView.
import type { useChatSettings } from "../../hooks/useChatSettings.ts";
import type { useToolChoices } from "../../hooks/useToolChoices.ts";
import { ToolsMenu } from "./Tools.tsx";

export function ChatToolsMenu({
  tc,
  cs,
  modelRef,
  conversationId,
  searchProvider,
  hasAttachments,
}: {
  tc: ReturnType<typeof useToolChoices>;
  cs: ReturnType<typeof useChatSettings>;
  modelRef: string | null;
  conversationId: string | null;
  searchProvider: string | null;
  /** files are attached now or earlier in the chat */
  hasAttachments: boolean;
}) {
  const ab = tc.abilities(modelRef);
  /** the selected tools with this prefix (mcp:, api:), without it */
  const picked = (prefix: string) => tc.selectedTools.flatMap((t) => (t.startsWith(prefix) ? [t.slice(prefix.length)] : []));
  const setPicked = (prefix: string, names: string[]) =>
    tc.setSelectedTools([...tc.selectedTools.filter((t) => !t.startsWith(prefix)), ...names.map((n) => `${prefix}${n}`)]);
  return (
    <ToolsMenu
      web={{
        on: tc.webSearchOn,
        onChange: tc.chooseWebSearch,
        how: tc.effectiveHow(modelRef),
        onHow: tc.chooseWebHow,
        modes: tc.webModesFor(modelRef),
        nativeLabel: ab.nativeLabel,
        provider: searchProvider,
      }}
      library={{
        on: cs.libraryOn,
        onChange: (v) => void cs.saveLibrary(v),
        ready: tc.libraryReady,
        byTool: ab.tools,
        folders: cs.libraryFolders,
        onFolders: (f) => void cs.saveLibraryFolders(f),
      }}
      documents={conversationId ? { mode: cs.retrieval, own: cs.retrievalOwn, onChange: (m) => void cs.saveRetrieval(m), byTool: ab.tools } : undefined}
      calculator={{
        on: tc.selectedTools.includes("calculator"),
        onChange: (v) => tc.setSelectedTools([...tc.selectedTools.filter((t) => t !== "calculator"), ...(v ? ["calculator"] : [])]),
        available: ab.tools,
      }}
      mcp={{ on: picked("mcp:"), onChange: (names) => setPicked("mcp:", names), available: ab.tools }}
      apis={{ on: picked("api:"), onChange: (names) => setPicked("api:", names), available: ab.tools }}
      attachments={ab.tools && hasAttachments}
    />
  );
}

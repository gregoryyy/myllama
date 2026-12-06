// The chat's header controls (tags and colour, documents, privacy, agent folder, system prompt, project), portaled
// into the app header's #header-actions slot.
import type { AgentSettings, Conversation, PrivacySwitches } from "@myllama/core";
import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AgentMenu } from "./AgentMode.tsx";
import { IconFolder } from "../ui/icons.tsx";
import { ProjectMenu, SystemPromptButton } from "./ChatSettings.tsx";
import { DocumentsMenu } from "./DocumentsMenu.tsx";
import { PrivacyMenu } from "../settings/Privacy.tsx";

export function ChatHeaderActions(p: {
  conversationId: string | null;
  conversation?: Conversation;
  /** what extensions add to the header (tags and colour, M23) */
  extra?: ReactNode;
  busy: boolean;
  documents: { openIds: string[]; canvasShown: boolean; onOpen: (id: string) => void; onToggleCanvas: () => void; onNew: () => void };
  privacy: {
    value: PrivacySwitches;
    projectDefault: { pseudonymize: boolean; mask: boolean };
    onChange: (patch: Partial<PrivacySwitches>) => Promise<void>;
    localModel: boolean;
    ownFileTools?: boolean;
  };
  agent: { value: AgentSettings | null; onChange: (v: AgentSettings | null) => Promise<void>; supported: boolean };
  /** the workspace pane beside an agent chat (M22) */
  workspace?: { shown: boolean; onToggle: () => void };
  systemPrompt: { value: string; onClick: () => void };
  project: { id: string | null; onChange: (id: string | null) => void };
}) {
  const [headerEl, setHeaderEl] = useState<HTMLElement | null>(() => document.getElementById("header-actions"));
  useEffect(() => setHeaderEl(document.getElementById("header-actions")), []);
  if (!headerEl) return null;
  return createPortal(
    <>
      {p.extra}
      {p.conversationId && (
        <DocumentsMenu
          conversationId={p.conversationId}
          openIds={p.documents.openIds}
          canvasShown={p.documents.canvasShown}
          onOpen={p.documents.onOpen}
          onToggleCanvas={p.documents.onToggleCanvas}
          onNew={p.documents.onNew}
        />
      )}
      <PrivacyMenu
        value={p.privacy.value}
        projectDefault={p.privacy.projectDefault}
        onChange={p.privacy.onChange}
        conversationId={p.conversationId}
        localModel={p.privacy.localModel}
        agent={!!p.agent.value && !!p.privacy.ownFileTools}
        disabled={p.busy}
      />
      <AgentMenu value={p.agent.value} onChange={p.agent.onChange} supported={p.agent.supported} disabled={p.busy} />
      {p.workspace && p.agent.value && p.conversationId && (
        <button
          type="button"
          onClick={p.workspace.onToggle}
          aria-pressed={p.workspace.shown}
          title={p.workspace.shown ? "Hide the working folder" : "Show the working folder: its files, the agent's commands, a command box"}
          className={`flex items-center gap-1 rounded-lg px-2 py-1 text-xs ${p.workspace.shown ? "bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300" : "text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"}`}
        >
          <IconFolder size={14} />
          Files
        </button>
      )}
      <SystemPromptButton value={p.systemPrompt.value} onClick={p.systemPrompt.onClick} />
      <ProjectMenu projectId={p.project.id} onChange={p.project.onChange} disabled={p.busy} />
    </>,
    headerEl,
  );
}

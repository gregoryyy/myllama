// The chat's header controls (documents, privacy, agent folder, system prompt, project), portaled
// into the app header's #header-actions slot.
import type { AgentSettings, PrivacySwitches } from "@myllama/core";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AgentMenu } from "./AgentMode.tsx";
import { ProjectMenu, SystemPromptButton } from "./ChatSettings.tsx";
import { DocumentsMenu } from "./DocumentsMenu.tsx";
import { PrivacyMenu } from "./Privacy.tsx";

export function ChatHeaderActions(p: {
  conversationId: string | null;
  busy: boolean;
  documents: { openIds: string[]; canvasShown: boolean; onOpen: (id: string) => void; onToggleCanvas: () => void; onNew: () => void };
  privacy: { value: PrivacySwitches; projectDefault: { pseudonymize: boolean; mask: boolean }; onChange: (patch: Partial<PrivacySwitches>) => Promise<void>; localModel: boolean };
  agent: { value: AgentSettings | null; onChange: (v: AgentSettings | null) => Promise<void>; supported: boolean };
  systemPrompt: { value: string; onClick: () => void };
  project: { id: string | null; onChange: (id: string | null) => void };
}) {
  const [headerEl, setHeaderEl] = useState<HTMLElement | null>(() => document.getElementById("header-actions"));
  useEffect(() => setHeaderEl(document.getElementById("header-actions")), []);
  if (!headerEl) return null;
  return createPortal(
    <>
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
        agent={!!p.agent.value}
        disabled={p.busy}
      />
      <AgentMenu value={p.agent.value} onChange={p.agent.onChange} supported={p.agent.supported} disabled={p.busy} />
      <SystemPromptButton value={p.systemPrompt.value} onClick={p.systemPrompt.onClick} />
      <ProjectMenu projectId={p.project.id} onChange={p.project.onChange} disabled={p.busy} />
    </>,
    headerEl,
  );
}

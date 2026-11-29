// Starred answers in the browser: a star in each answer's action row and the Starred page.
import { defineWebExtension, type ChatSlotProps, type MessageSlotProps } from "@myllama/extension-api/web";
import { IconStar } from "@myllama/ui/icons";
import { messageAction } from "@myllama/ui/ui";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "./api.ts";
import { StarredPage } from "./StarredPage.tsx";

function useStarsChat(p: ChatSlotProps) {
  const qc = useQueryClient();
  const toggle = async (m: MessageSlotProps) => {
    try {
      const node = await api.starNode(m.node.id, !m.node.starredAt);
      p.patchNode(m.node.id, { starredAt: node.starredAt });
      void qc.invalidateQueries({ queryKey: ["starred"] });
    } catch (err) {
      p.notify(`Couldn't star: ${(err as Error).message}`, "error");
    }
  };
  return {
    message: (m: MessageSlotProps) => {
      // answers in a saved chat, once they're written
      if (!p.conversationId || m.live || m.node.role !== "assistant") return null;
      const starred = !!m.node.starredAt;
      return {
        actions: (
          <button
            type="button"
            title={starred ? "Unstar" : "Star this answer (sidebar → Starred)"}
            aria-label={starred ? "Unstar" : "Star"}
            aria-pressed={starred}
            onClick={() => void toggle(m)}
            className={starred ? `${messageAction} !text-amber-500 !opacity-100` : messageAction}
          >
            <IconStar size={15} fill={starred ? "currentColor" : "none"} />
          </button>
        ),
      };
    },
  };
}

export default defineWebExtension({
  pages: [{ path: "starred", title: () => "Starred", Component: StarredPage, nav: { label: "Starred", icon: IconStar } }],
  useChat: useStarsChat,
});

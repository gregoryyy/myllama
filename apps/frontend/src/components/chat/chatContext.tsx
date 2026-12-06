// The chat a message is shown in: its models and what can be done to a message. ChatView provides it,
// so a message takes its own data as props and finds the chat's actions here, instead of each action
// being bound to it and passed down.
import type { AttachmentRef, DocumentRef, MessageNode, ModelInfo } from "@myllama/core";
import { createContext, useContext } from "react";

export interface ChatActions {
  conversationId: string | null;
  /** models that can chat (retry with another) */
  models: ModelInfo[];
  /** an answer is being written: retry, edit and branch wait */
  busy: boolean;
  /** the answer whose citations are being checked */
  checkingId: string | null;
  retry(n: MessageNode, modelRef?: string): void;
  branch(n: MessageNode): void;
  edit(n: MessageNode, text: string): void;
  checkCitations(n: MessageNode): void;
  /** create the document an answer offered (canvas.auto: ask, M33) */
  openOffer(n: MessageNode, index: number): Promise<void>;
  /** answer a tool call waiting for approval */
  approve(id: string, ok: boolean, remember?: boolean, value?: string): void;
  openDocument(ref: DocumentRef): void;
  /** the answer as a canvas document; only in a saved chat */
  openInCanvas?: (n: MessageNode) => void;
  openAttachment(a: AttachmentRef): void;
  /** keep a message word for word through compaction; only in a saved chat */
  toggleKeep?: (n: MessageNode) => void;
}

export const ChatContext = createContext<ChatActions | null>(null);

/** The chat's actions; null outside a chat (a message shown elsewhere has no actions). */
export function useChat(): ChatActions | null {
  return useContext(ChatContext);
}

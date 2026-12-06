// The notes extension's types, shared by its server and web parts.
import type { ChatColor } from "@myllama/core";

/** A highlighted passage of a message, with your note and tags (M23). */
export interface Annotation {
  id: string;
  conversationId: string;
  nodeId: string;
  /** the highlighted text, as selected */
  quote: string;
  /** which occurrence of the quote in the message (0: the first) */
  occurrence: number;
  note: string;
  color: ChatColor;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  /** the chat's title (in lists across chats) */
  chatTitle?: string;
}

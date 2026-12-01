// The browser side of an extension (M34): the places in the UI it can add to. An extension's web part
// exports `defineWebExtension({...})`. The app loads the parts of the extensions that are on when the
// page loads (so the slots don't change while it runs) and calls them where each slot is.
import type { ComponentType, ReactNode, RefObject } from "react";
import type { Conversation, MessageNode, ModelInfo, ResearchState, SendMessageBody, StopReason, ToolCallRecord, Usage } from "@myllama/core";

/** The answer being written right now. */
export interface LiveAnswer {
  conversationId: string;
  nodeId: string;
  text: string;
  thinking: string;
  startedAt: number;
  firstTextAt?: number;
  usage?: Usage;
  stopReason?: StopReason;
  error?: string;
  searching?: string;
  sources?: unknown;
  research?: ResearchState;
  /** auto compaction running before this answer */
  compacting?: boolean;
  tools?: ToolCallRecord[];
  approval?: { id: string; callId: string } | null;
  /** messages you added while it ran, which it took (steering), at the text length then */
  steers?: Array<{ text: string; at: number }>;
}

/** What a chat gives the extensions (ChatView). */
export interface ChatSlotProps {
  conversationId: string | null;
  projectId: string | null;
  conversation: Conversation | null;
  /** the messages on the active path */
  path: MessageNode[];
  live: LiveAnswer | null;
  busy: boolean;
  /** send a message as if typed in the composer */
  send(text: string, extra?: { spoken?: boolean }): void;
  /** add to the answer being written */
  steer(text: string): void;
  /** the saved text of an answer */
  answerText(nodeId: string): string | null;
  /** follow a stream that writes an answer (like a chat answer): POST url with body, events in the chat */
  follow(url: string, body: object): void;
  /** show a canvas document beside the chat */
  openDocument(id: string): void;
  /** change a message in the chat's cache */
  patchNode(id: string, patch: Partial<MessageNode>): void;
  /** a short note under the chat, or an error */
  notify(message: string, kind?: "info" | "error"): void;
  /** the scrolling area with the messages */
  scrollRoot: RefObject<HTMLDivElement | null>;
}

/** A name marked in an answer where it first appears (the knowledge graph's entities, M43): a card on hover, an action on click. */
export interface AnswerMark {
  key: string;
  /** the names to look for, any case, as whole words */
  names: string[];
  card: ReactNode;
  onOpen?: () => void;
  label?: string;
}

/** What a message gives the extensions. */
export interface MessageSlotProps {
  node: MessageNode;
  /** the answer is being written now */
  live: LiveAnswer | null;
  /** its text (the live text while it's written) */
  text: string;
  /** the composer's model (for an answer: the model it was written with) */
  modelRef: string | null;
}

/** What the composer gives the extensions. */
export interface ComposerSlotProps {
  /** put text after what's typed */
  insertText(text: string): void;
  /** show an error above the composer (null clears it) */
  setError(message: string | null): void;
  model: ModelInfo | null;
  /** a web search provider is set up (Settings → Search) */
  searchProvider: string | null;
}

/** What an extension adds to one chat. Returned by its `useChat` hook, called on every render. */
export interface ChatContribution {
  /** in the composer: next to the tools (left), next to the send button (right) */
  composer?: (p: ComposerSlotProps) => { tools?: ReactNode; end?: ReactNode };
  /** above the composer */
  aboveComposer?: ReactNode;
  /** in the chat's header */
  headerActions?: ReactNode;
  /** over the messages (drawn in the scrolling area) */
  overlay?: ReactNode;
  /** per message: buttons in its action row, something above its text */
  message?: (m: MessageSlotProps) => { actions?: ReactNode; top?: ReactNode; marks?: AnswerMark[] } | null;
  /** slash commands it answers ("/remember text"): the rest of the line */
  commands?: Record<string, (arg: string) => void>;
  /** fields added to a message being sent */
  sendExtra?: () => Partial<SendMessageBody>;
  /** the Stop button: stop the answer being written its own way (a job on the server); true when it did */
  stop?: () => boolean;
}

/** What the canvas gives an extension's view of a document type (the notebook, M19). */
export interface DocumentViewProps {
  documentId: string;
  /** the version shown (the current one, or one picked in the canvas) */
  versionId: string | null;
  content: string;
  /** the model is writing it right now */
  streaming: boolean;
  /** the chat the document belongs to (its attachments), if any */
  conversationId: string | null;
}

export interface WebExtension {
  /** tabs in Settings, placed after the tab with id `after` (else at the end) */
  settingsTabs?: Array<{ id: string; label: string; after?: string; wide?: boolean; Component: ComponentType }>;
  /** pages at /<path>; `nav` puts a link in the sidebar */
  pages?: Array<{
    path: string;
    title: (search: URLSearchParams) => string;
    Component: ComponentType<{ search: URLSearchParams }>;
    nav?: { label: string; icon: ComponentType<{ size?: number }> };
  }>;
  /** mounted once, for the whole app (live events, data the extension keeps) */
  App?: ComponentType;
  /** next to a chat's title in the sidebar */
  chatBadge?: ComponentType<{ conversation: Conversation }>;
  /** how the canvas shows a document type it adds ("notebook"), in place of the plain preview */
  documentViews?: Record<string, ComponentType<DocumentViewProps>>;
  /** a section in a project's settings */
  projectSection?: ComponentType<{ projectId: string; path: string }>;
  /** a view of a project at /p/<project>/<id>, with a button next to Settings (the research workspace, M17) */
  projectViews?: Array<{ id: string; label: string; icon?: ComponentType<{ size?: number }>; Component: ComponentType<{ projectId: string; path: string }> }>;
  /** what it adds to a chat (a React hook: it may use state and effects) */
  useChat?: (p: ChatSlotProps) => ChatContribution;
}

export const defineWebExtension = (e: WebExtension): WebExtension => e;

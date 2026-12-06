// The stars extension's types, shared by its server and web parts.

/** A starred answer on the Starred page (GET /api/starred). */
export interface StarredAnswer {
  nodeId: string;
  starredAt: string;
  createdAt: string;
  modelRef?: string;
  /** the question it answers, shortened */
  question: string;
  /** the answer, shortened */
  answer: string;
  /** a chat it can be opened in */
  conversation: { id: string; title: string; projectId: string | null };
}

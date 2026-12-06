import type {
  AppInfo,
  BranchBody,
  LibraryFileInfo,
  LibraryHit,
  LibraryRootConfig,
  LibraryStatus,
  MaskPatterns,
  PseudonymEntry,
  PseudonymKind,
  PseudonymSuggestion,
  FoundName,
  FeatureInfo,
  WorkflowInfo,
  RetrievalMode,
  RuleInfo,
  ServiceInfo,
  NameDetectionStatus,
  AgentSettings,
  McpStatus,
  SkillDetail,
  SkillInfo,
  ToolInfo,
  ToolPolicy,
  UploadInfo,
  WorkerStatus,
  OllamaInstalled,
  OllamaModelDetail,
  OllamaPullJob,
  HfGgufRepo,
  OllamaRunning,
  BudgetConfig,
  BudgetStatus,
  ConversationStats,
  StatsFilter,
  StatsOverview,
  CanvasDocument,
  DocContextMode,
  DocType,
  DocumentVersionMeta,
  DocumentView,
  ProjectDoc,
  CompactBody,
  ContextRequest,
  ContextView,
  Conversation,
  FileVersion,
  ProjectDetail,
  ProjectPatch,
  ChatColor,
  ChatSearchResult,
  ProjectSummary,
  RawFile,
  ConversationDetail,
  EditBody,
  MessageNode,
  ModelInfo,
  RetryBody,
  ConfigFileName,
  ProviderStatus,
  SendMessageBody,
  ServerChatEvent,
  SettingsOp,
  SettingsView,
} from "@myllama/core";

import { ApiError, fetchApi, json, request } from "@myllama/ui/request";
export { ApiError, json, request };

function statsQuery(f: StatsFilter): string {
  return new URLSearchParams(Object.entries(f).filter((e): e is [string, string] => typeof e[1] === "string" && !!e[1])).toString();
}

export const api = {
  info: () => request<AppInfo>("/api/info"),
  models: (refresh = false) => request<ModelInfo[]>(`/api/models${refresh ? "?refresh=1" : ""}`),
  conversations: () => request<Conversation[]>("/api/conversations"),
  conversation: (id: string) => request<ConversationDetail>(`/api/conversations/${id}`),
  patchConversation: (
    id: string,
    patch: {
      title?: string;
      activeLeafId?: string;
      projectId?: string | null;
      systemPrompt?: string | null;
      openDocuments?: string[];
      agent?: AgentSettings | null;
      pseudonymize?: boolean | null;
      mask?: boolean | null;
      library?: boolean | null;
      libraryFolders?: string[] | null;
      retrieval?: RetrievalMode | null;
      tags?: string[];
      color?: ChatColor | null;
    },
  ) =>
    request<Conversation>(`/api/conversations/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    }),
  deleteConversation: (id: string) => request<void>(`/api/conversations/${id}`, { method: "DELETE" }),
  checkCitations: (nodeId: string, body: { conversationId: string; modelRef?: string }) =>
    request<{ node: MessageNode }>(`/api/nodes/${nodeId}/check-citations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  keepNode: (nodeId: string, kept: boolean) => request<MessageNode>(`/api/nodes/${nodeId}/keep`, json("PUT", { kept })),
  searchChats: (q: string, signal?: AbortSignal) => request<ChatSearchResult[]>(`/api/chats/search?q=${encodeURIComponent(q)}`, { signal }),
  rules: () => request<RuleInfo>("/api/rules"),
  workspaceFiles: (conversationId: string) => request<{ cwd: string; files: string[] }>(`/api/conversations/${conversationId}/workspace/files`),
  workspaceFile: (conversationId: string, path: string) =>
    request<{ path: string; text: string }>(`/api/conversations/${conversationId}/workspace/file?path=${encodeURIComponent(path)}`),
  workspaceRun: (conversationId: string, command: string) =>
    request<{ command: string; output: string; code: number | null; timedOut: boolean }>(
      `/api/conversations/${conversationId}/workspace/run`,
      json("POST", { command }),
    ),
  workflows: (projectId?: string | null) => request<WorkflowInfo[]>(`/api/workflows${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`),
  services: () => request<ServiceInfo[]>("/api/services"),
  restartService: (id: string) => request<ServiceInfo[]>(`/api/services/${encodeURIComponent(id)}/restart`, { method: "POST" }),
  features: () => request<FeatureInfo[]>("/api/features"),
  /** a new launch token: this browser stays signed in, the others need the new link (M26) */
  rotateSession: () => request<{ signedIn: true }>("/api/session/rotate", { method: "POST" }),
  session: () => request<{ signedIn: true; tokenRequired: boolean }>("/api/session"),
  /** a message for an answer that is still running (steering) */
  steer: (nodeId: string, text: string) =>
    request<{ ok: true; to: "answer" | "research" }>(`/api/nodes/${nodeId}/steer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
    }),
  branch: (nodeId: string, body: BranchBody) =>
    request<Conversation>(`/api/nodes/${nodeId}/branch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),

  // ----- context meter, compaction (DESIGN.md §3.2, §3.5)
  context: (body: ContextRequest, signal?: AbortSignal) => request<ContextView>("/api/context", { ...json("POST", body), signal }),
  compact: (conversationId: string, body: Omit<CompactBody, "conversationId">) =>
    request<{ node: MessageNode }>(`/api/conversations/${conversationId}/compact`, json("POST", body)),

  // ----- projects (DESIGN.md §3.3)
  projects: () => request<ProjectSummary[]>("/api/projects"),
  project: (id: string) => request<ProjectDetail>(`/api/projects/${id}`),
  createProject: (body: { name: string; description?: string }) => request<ProjectDetail>("/api/projects", json("POST", body)),
  patchProject: (id: string, patch: ProjectPatch) => request<ProjectDetail>(`/api/projects/${id}`, json("PATCH", patch)),
  deleteProject: (id: string) => request<void>(`/api/projects/${id}`, { method: "DELETE" }),
  addModule: (id: string, title: string) => request<{ file: string; project: ProjectDetail }>(`/api/projects/${id}/modules`, json("POST", { title })),
  deleteModule: (id: string, file: string) => request<ProjectDetail>(`/api/projects/${id}/modules/${encodeURIComponent(file)}`, { method: "DELETE" }),

  // ----- editable prompt files (DESIGN.md §12.1)
  file: (path: string) => request<RawFile>(`/api/files/raw?path=${encodeURIComponent(path)}`),
  saveFile: (path: string, text: string, baseHash?: string) =>
    request<RawFile>(`/api/files/raw?path=${encodeURIComponent(path)}`, json("PUT", { text, baseHash })),
  fileVersions: (path: string) => request<FileVersion[]>(`/api/files/versions?path=${encodeURIComponent(path)}`),
  fileVersion: (path: string, id: number) => request<{ text: string; hash: string }>(`/api/files/versions/${id}?path=${encodeURIComponent(path)}`),

  // ----- canvas documents (DESIGN.md §12.2)
  documents: (conversationId: string) => request<CanvasDocument[]>(`/api/conversations/${conversationId}/documents`),
  document: (id: string, leaf?: string | null) => request<DocumentView>(`/api/documents/${id}${leaf ? `?leaf=${encodeURIComponent(leaf)}` : ""}`),
  documentVersion: (id: string, versionId: string) => request<{ version: DocumentVersionMeta; content: string }>(`/api/documents/${id}/versions/${versionId}`),
  createDocument: (body: {
    title: string;
    type?: DocType;
    language?: string;
    content?: string;
    conversationId?: string;
    nodeId?: string | null;
    open?: boolean;
  }) => request<DocumentView>("/api/documents", json("POST", body)),
  saveDocument: (id: string, body: { content: string; baseVersionId: string; nodeId?: string | null }) =>
    request<{ version: DocumentVersionMeta }>(`/api/documents/${id}/content`, json("PUT", body)),
  restoreDocument: (id: string, versionId: string, nodeId?: string | null) =>
    request<{ version: DocumentVersionMeta }>(`/api/documents/${id}/restore`, json("POST", { versionId, nodeId })),
  renameDocument: (id: string, title: string) => request<CanvasDocument>(`/api/documents/${id}`, json("PATCH", { title })),
  deleteDocument: (id: string) => request<void>(`/api/documents/${id}`, { method: "DELETE" }),
  saveDocumentToProject: (id: string, projectId: string, context?: DocContextMode) =>
    request<{ document: CanvasDocument; file: string }>(`/api/documents/${id}/save-to-project`, json("POST", { projectId, context })),
  exportUrl: (id: string, format: "md" | "html" | "docx" | "file", opts: { version?: string; inline?: boolean } = {}) =>
    `/api/documents/${id}/export?format=${format}${opts.version ? `&version=${opts.version}` : ""}${opts.inline ? "&inline=1" : ""}`,

  // ----- project documents (DESIGN.md §12.3)
  projectDocs: (id: string) => request<ProjectDoc[]>(`/api/projects/${id}/docs`),
  newProjectDoc: (id: string, body: { title: string; content?: string; context?: DocContextMode }) =>
    request<{ files: string[]; errors: string[]; docs: ProjectDoc[] }>(`/api/projects/${id}/docs`, json("POST", body)),
  uploadProjectDocs: (id: string, files: File[]) => {
    const form = new FormData();
    for (const f of files) form.append("file", f);
    return fetchApi(`/api/projects/${id}/docs`, { method: "POST", body: form }).then(
      async (r) => (await r.json()) as { files?: string[]; errors?: string[]; docs?: ProjectDoc[]; error?: string },
    );
  },
  setProjectDocContext: (id: string, file: string, context: DocContextMode) =>
    request<ProjectDoc[]>(`/api/projects/${id}/docs/${encodeURIComponent(file)}`, json("PATCH", { context })),
  deleteProjectDoc: (id: string, file: string) => request<ProjectDoc[]>(`/api/projects/${id}/docs/${encodeURIComponent(file)}`, { method: "DELETE" }),

  // ----- usage statistics (DESIGN.md §3.6)
  statsOverview: (f: StatsFilter, stackBy: "provider" | "model" = "provider") =>
    request<StatsOverview>(`/api/stats/overview?${statsQuery(f)}&stackBy=${stackBy}`),
  conversationStats: (id: string, leaf?: string | null) =>
    request<ConversationStats>(`/api/stats/conversations/${id}${leaf ? `?leaf=${encodeURIComponent(leaf)}` : ""}`),
  statsExportUrl: (f: StatsFilter, format: "csv" | "json") => `/api/stats/export?${statsQuery(f)}&format=${format}`,
  budgets: () => request<BudgetStatus[]>("/api/stats/budgets"),
  saveBudgets: (budgets: BudgetConfig[]) => request<BudgetStatus[]>("/api/stats/budgets", json("PUT", { budgets })),

  // ----- Ollama model management (DESIGN.md §1.2)
  ollamaModels: () => request<OllamaInstalled[]>("/api/ollama/models"),
  ollamaRunning: () => request<OllamaRunning[]>("/api/ollama/ps"),
  ollamaShow: (name: string) => request<OllamaModelDetail>(`/api/ollama/show?name=${encodeURIComponent(name)}`),
  ollamaPulls: () => request<OllamaPullJob[]>("/api/ollama/pulls"),
  ollamaPull: (name: string) => request<OllamaPullJob>("/api/ollama/pull", json("POST", { name })),
  /** a Hugging Face repository's GGUF quantizations (M25) */
  ollamaHf: (repo: string) => request<HfGgufRepo>(`/api/ollama/hf?repo=${encodeURIComponent(repo)}`),
  ollamaCancelPull: (id: string) => request<{ ok: boolean }>(`/api/ollama/pulls/${id}`, { method: "DELETE" }),
  ollamaDelete: (name: string) => request<{ ok: boolean }>(`/api/ollama/models/${encodeURIComponent(name)}`, { method: "DELETE" }),
  ollamaCopy: (source: string, destination: string, rename = false) =>
    request<{ ok: boolean }>("/api/ollama/copy", json("POST", { source, destination, rename })),
  ollamaCreate: (name: string, modelfile: string) => request<{ ok: boolean }>("/api/ollama/create", json("POST", { name, modelfile })),
  ollamaLoad: (name: string) => request<{ ok: boolean }>("/api/ollama/load", json("POST", { name })),
  ollamaUnload: (name: string) => request<{ ok: boolean }>("/api/ollama/unload", json("POST", { name })),

  // ----- uploads (DESIGN.md §4)
  uploadFiles: (files: File[]) => {
    const form = new FormData();
    for (const f of files) form.append("file", f);
    return fetchApi("/api/uploads", { method: "POST", body: form }).then(
      async (r) => (await r.json()) as { files?: UploadInfo[]; errors?: string[]; error?: string },
    );
  },
  upload: (sha: string) => request<UploadInfo>(`/api/uploads/${sha}`),
  uploadText: (sha: string) => fetchApi(`/api/uploads/${sha}/text`).then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`)))),
  uploadRawUrl: (sha: string) => `/api/uploads/${sha}/raw`,
  worker: () => request<WorkerStatus>("/api/worker"),

  // ----- tools (DESIGN.md §10)
  tools: () => request<ToolInfo[]>("/api/tools"),
  setToolPolicy: (name: string, policy: ToolPolicy) => request<ToolInfo[]>(`/api/tools/${name}/policy`, json("PUT", { policy })),
  mcpSignOut: (name: string) => request<McpStatus>(`/api/mcp/${encodeURIComponent(name)}/signout`, { method: "POST" }),
  mcpAttachResource: (server: string, uri: string) =>
    request<UploadInfo & { name: string }>(`/api/mcp/${encodeURIComponent(server)}/resources/attach`, json("POST", { uri })),
  mcpPrompt: (server: string, prompt: string, args: Record<string, string>) =>
    request<{ text: string; description?: string }>(
      `/api/mcp/${encodeURIComponent(server)}/prompts/${encodeURIComponent(prompt)}`,
      json("POST", { arguments: args }),
    ),
  rewrite: (b: {
    text: string;
    instruction: string;
    modelRef: string;
    conversationId: string | null;
    projectId?: string | null;
    pseudonymize?: boolean | null;
    mask?: boolean | null;
  }) => request<{ text: string }>("/api/rewrite", json("POST", b)),
  openOffer: (nodeId: string, index: number) => request<{ documentId: string }>(`/api/nodes/${nodeId}/offers/${index}/open`, { method: "POST" }),
  stopAnswer: (nodeId: string) => request<{ ok: boolean }>(`/api/nodes/${nodeId}/stop`, { method: "POST" }),
  runningAnswers: () => request<Array<{ conversationId: string; nodeId: string }>>("/api/answers/running"),
  /** `value`: a key the tool asked for (M46), which goes to the Keychain */
  approveTool: (id: string, approve: boolean, remember?: boolean, value?: string) =>
    request<{ ok: boolean }>(`/api/tool-approvals/${id}`, json("POST", { approve, remember, value })),

  // ----- pseudonymization (privacy)
  setMaskPatterns: (p: MaskPatterns) => request<PseudonymsView>("/api/pseudonyms/patterns", json("PUT", p)),
  previewPseudonyms: (text: string) => request<{ text: string }>("/api/pseudonyms/preview", json("POST", { text })),
  pseudonyms: () => request<PseudonymsView>("/api/pseudonyms"),
  foundNames: (conversationId?: string | null, unreviewed = false) =>
    request<FoundName[]>(
      `/api/pseudonyms/found?${new URLSearchParams({ ...(conversationId ? { conversationId } : {}), ...(unreviewed ? { unreviewed: "1" } : {}) })}`,
    ),
  setFoundName: (name: string, status: FoundName["status"]) => request<FoundName[]>("/api/pseudonyms/found", json("PATCH", { name, status })),
  reviewFoundNames: (conversationId: string) => request<{ ok: boolean }>("/api/pseudonyms/found/review", json("POST", { conversationId })),
  listFoundName: (name: string) => request<PseudonymsView>("/api/pseudonyms/found/list", json("POST", { name })),
  forgetFoundName: (name: string) => request<FoundName[]>(`/api/pseudonyms/found?name=${encodeURIComponent(name)}`, { method: "DELETE" }),
  nameDetection: () => request<NameDetectionStatus>("/api/pseudonyms/detection"),
  addPseudonyms: (names: Array<{ name: string; aliases?: string[]; kind?: PseudonymKind }>) =>
    request<PseudonymsView>("/api/pseudonyms", json("POST", { names })),
  importPseudonyms: (text: string) => request<PseudonymsView>("/api/pseudonyms/import", json("POST", { text })),
  updatePseudonym: (name: string, patch: { aliases?: string[]; kind?: PseudonymKind }) =>
    request<PseudonymsView>("/api/pseudonyms", json("PATCH", { name, patch })),
  deletePseudonym: (name: string) => request<PseudonymsView>(`/api/pseudonyms?name=${encodeURIComponent(name)}`, { method: "DELETE" }),
  suggestPseudonyms: (source: { conversationId?: string; sha?: string; text?: string }) =>
    request<{ model: string; suggestions: PseudonymSuggestion[] }>("/api/pseudonyms/suggest", json("POST", source)),

  // ----- agent mode (DESIGN.md §1.5)
  agentFolder: (path: string) => request<{ cwd: string }>("/api/agent/folder", json("POST", { path })),
  agentChoose: () => request<{ cwd: string | null }>("/api/agent/choose", { method: "POST" }),
  agentRecent: () => request<string[]>("/api/agent/recent"),

  // ----- MCP servers (DESIGN.md §10)
  mcp: () => request<McpStatus>("/api/mcp"),
  mcpReload: () => request<McpStatus>("/api/mcp/reload", { method: "POST" }),
  mcpRestart: (name: string) => request<McpStatus>(`/api/mcp/${encodeURIComponent(name)}/restart`, { method: "POST" }),
  mcpSetEnabled: (name: string, enabled: boolean) => request<McpStatus>(`/api/mcp/${encodeURIComponent(name)}/enabled`, json("PUT", { enabled })),
  mcpAdd: (text: string) => request<{ added: string[]; status: McpStatus }>("/api/mcp/servers", json("POST", { json: text })),

  // ----- skills (DESIGN.md §3.4)
  skills: (projectId?: string | null) => request<SkillInfo[]>(`/api/skills${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`),
  skill: (name: string, projectId?: string | null) =>
    request<SkillDetail>(`/api/skills/${encodeURIComponent(name)}${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`),
  claudeSkills: () => request<SkillInfo[]>("/api/skills/claude"),
  importSkill: (name: string) => request<SkillInfo[]>("/api/skills/import", json("POST", { name })),
  setSkillEnabled: (name: string, enabled: boolean) => request<SkillInfo[]>(`/api/skills/${encodeURIComponent(name)}/enabled`, json("PUT", { enabled })),
  /** a project's own switch for a skill (M32); reset: back to the global switch */
  setProjectSkill: (projectId: string, name: string, s: { enabled: boolean } | { reset: true }) =>
    request<SkillInfo[]>(`/api/skills/${encodeURIComponent(name)}/enabled`, json("PUT", { projectId, ...s })),
  createSkill: (body: { name: string; description: string; projectId: string | null }) =>
    request<{ name: string; file: string }>("/api/skills", json("POST", body)),

  // ----- library (DESIGN.md §5)
  libraryStatus: () => request<LibraryStatus>("/api/library/status"),
  libraryFiles: (q: { root?: string; status?: string; q?: string } = {}) =>
    request<LibraryFileInfo[]>(`/api/library/files?${new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => !!e[1])).toString()}`),
  libraryFile: (id: number) => request<LibraryFileInfo>(`/api/library/files/${id}`),
  libraryFileText: (id: number) => fetchApi(`/api/library/files/${id}/text`).then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`)))),
  libraryReveal: (id: number) => request<{ ok: boolean }>(`/api/library/files/${id}/reveal`, { method: "POST" }),
  libraryFolders: () => request<Array<{ path: string; root: string; rel: string; files: number }>>("/api/library/folders"),
  libraryQuery: (query: string, k = 8) => request<LibraryHit[]>("/api/library/query", json("POST", { query, k })),
  libraryReindex: (full = false) => request<LibraryStatus>("/api/library/reindex", json("POST", { full })),
  librarySetRoots: (roots: LibraryRootConfig[]) => request<LibraryStatus>("/api/library/roots", json("PUT", { roots })),
  librarySetEmbedModel: (model: string | null) => request<LibraryStatus>("/api/library/embed-model", json("PUT", { model })),

  settings: () => request<SettingsView>("/api/settings"),
  patchSettings: (file: ConfigFileName, ops: SettingsOp[]) => request<SettingsView>(`/api/settings/${file}`, json("PATCH", { ops })),
  rawSettings: (file: ConfigFileName) => request<{ path: string; text: string }>(`/api/settings/${file}/raw`),
  putRawSettings: (file: ConfigFileName, text: string) => request<SettingsView>(`/api/settings/${file}/raw`, json("PUT", { text })),
  setProviderKey: (id: string, value: string) => request<SettingsView>(`/api/providers/${id}/key`, json("PUT", { value })),
  acceptProviderTerms: (id: string, accepted: boolean) => request<SettingsView>(`/api/providers/${id}/terms`, json("PUT", { accepted })),
  deleteProviderKey: (id: string) => request<SettingsView>(`/api/providers/${id}/key`, { method: "DELETE" }),
  setSearchKey: (name: "brave" | "tavily", value: string) => request<SettingsView>(`/api/search/keys/${name}`, json("PUT", { value })),
  deleteSearchKey: (name: "brave" | "tavily") => request<SettingsView>(`/api/search/keys/${name}`, { method: "DELETE" }),
  testSearch: (query: string) =>
    request<{ ok: boolean; provider?: string; results?: Array<{ title: string; url: string; snippet: string }>; error?: string }>(
      "/api/search/test",
      json("POST", { query }),
    ),
  testProvider: (id: string) => request<{ status: ProviderStatus; models: number }>(`/api/providers/${id}/test`, { method: "POST" }),
};

export interface PseudonymsView {
  file: string;
  error: string | null;
  names: PseudonymEntry[];
  patterns: MaskPatterns;
  patternErrors: string[];
}

export type StreamRequest =
  | { kind: "send"; body: SendMessageBody }
  | { kind: "edit"; nodeId: string; body: EditBody }
  | { kind: "retry"; nodeId: string; body: RetryBody }
  /** a stream an extension starts that writes an answer (deep research resuming or followed) */
  | { kind: "follow"; url: string; body: object };

function streamUrl(req: StreamRequest): string {
  if (req.kind === "send") return "/api/messages";
  if (req.kind === "follow") return req.url;
  return `/api/nodes/${req.nodeId}/${req.kind}`;
}

/** POST a chat request and yield its SSE events. */
export async function* streamChat(req: StreamRequest, signal: AbortSignal): AsyncGenerator<ServerChatEvent> {
  const res = await fetchApi(streamUrl(req), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(req.body),
    signal,
  });
  if (!res.ok || !res.body) {
    const err = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(err?.error ?? `HTTP ${res.status}`, res.status);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let sep: number;
    while ((sep = buf.indexOf("\n\n")) >= 0) {
      const frame = buf.slice(0, sep);
      buf = buf.slice(sep + 2);
      const data = frame
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).replace(/^ /, ""))
        .join("\n");
      if (data) yield JSON.parse(data) as ServerChatEvent;
    }
  }
}

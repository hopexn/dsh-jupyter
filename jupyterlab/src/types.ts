/** Shared types for the notebook copilot UI and agent loop. */

export type CellType = 'code' | 'markdown' | 'raw';

export interface CellSnapshot {
  id: string;
  index: number;
  type: CellType;
  source: string;
  sourceTruncated: boolean;
  executionCount?: number | null;
  outputs?: string;
}

export interface NotebookSnapshot {
  path: string;
  name: string;
  cells: CellSnapshot[];
  activeCellId: string | null;
  selectedCellIds: string[];
  kernelStatus: string;
  kernelName?: string;
  dirty: boolean;
}

export interface ServerConfig {
  has_api_key: boolean;
  key_source: 'env' | 'dsh' | 'none' | string;
  model: string;
  api_base: string;
  max_tokens: number;
  temperature: number;
  dsh_detected: boolean;
  extension_version: string;
}

export interface ModelInfo {
  id: string;
  label: string;
  supports_effort: boolean;
  effort_levels: string[];
  default_effort: string | null;
}

export interface ModelCatalog {
  models: ModelInfo[];
  default_model: string;
  catalog_available: boolean;
  provider: string;
  fetched_at: number | null;
  error: string | null;
}

export interface GenerationSettings {
  model: string;
  effort: string | null;
}

export interface NotebookFocusState {
  mode: 'command' | 'edit';
  activeCellId: string | null;
  activeCellIndex: number | null;
  editingCellId: string | null;
  editingCellIndex: number | null;
  isEditing: boolean;
  editorFocused: boolean;
  notebookFocused: boolean;
  cursor: { line: number; column: number } | null;
  selectedText: string;
  selectedLines: number;
  recentEditing: {
    cellId: string;
    cellIndex: number;
    at: number;
    cursor: { line: number; column: number } | null;
    selectedText: string;
    selectedLines: number;
  } | null;
}

export interface ConversationMeta {
  id: string;
  notebookPath: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  model: string;
  effort: string | null;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedTokens: number;
}

export interface ConversationUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedTokens: number;
  lastPromptTokens: number;
  rounds: number;
  steps: number;
  generationMs: number;
}

export interface ConversationPayload {
  messages: ChatMessage[];
  history: LLMMessage[];
  usage?: ConversationUsage;
}

export interface StoredConversation extends ConversationMeta {
  version: 1;
}

export interface ToolSchema {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ToolOutcome {
  ok: boolean;
  summary: string;
  detail?: string;
  /** Structured payload returned to the model. */
  data?: Record<string, unknown>;
  error?: {
    code: string;
    message: string;
    hint?: string;
  };
}

export interface ToolPart {
  type: 'tool';
  id: string;
  name: string;
  label: string;
  status: 'running' | 'ok' | 'error' | 'stopped';
  argsText?: string;
  summary?: string;
  detail?: string;
  startedAt: number;
  finishedAt?: number;
}

export interface TextPart {
  type: 'text';
  text: string;
}

export interface ReasoningPart {
  type: 'reasoning';
  text: string;
}

export type AssistantPart = TextPart | ReasoningPart | ToolPart;

export interface ChatAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  content: string;
  truncated?: boolean;
}

export interface UserMessage {
  role: 'user';
  id: string;
  content: string;
  createdAt: number;
  attachments?: ChatAttachment[];
}

export interface AssistantMessage {
  role: 'assistant';
  id: string;
  parts: AssistantPart[];
  status: 'streaming' | 'done' | 'stopped' | 'error';
  error?: string;
  createdAt: number;
}

export type ChatMessage = UserMessage | AssistantMessage;

export type ChatStatus = 'idle' | 'thinking' | 'streaming' | 'tools' | 'error';

export interface ChatViewState {
  notebookPath: string | null;
  notebookName: string | null;
  messages: ChatMessage[];
  status: ChatStatus;
  statusText: string;
  config: ServerConfig | null;
  configError: string | null;
  configLoading: boolean;
  canSend: boolean;
  focus: NotebookFocusState | null;
  conversations: ConversationMeta[];
  activeConversationId: string | null;
  activeConversationTitle: string | null;
  threadsLoading: boolean;
  threadsError: string | null;
  modelCatalog: ModelCatalog | null;
  catalogLoading: boolean;
  catalogError: string | null;
  activeModel: string | null;
  activeEffort: string | null;
  usage: ConversationUsage | null;
}

export type LLMRole = 'system' | 'user' | 'assistant' | 'tool';

export interface LLMToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface LLMMessage {
  role: LLMRole;
  content: string | null;
  tool_call_id?: string;
  tool_calls?: LLMToolCall[];
}

export interface StreamDelta {
  content?: string;
  reasoning?: string;
}

export interface FinalToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface ModelTurnResult {
  content: string;
  reasoning: string;
  toolCalls: FinalToolCall[];
  finishReason: string | null;
  usage: TokenUsage | null;
}

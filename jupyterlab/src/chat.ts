import { ServerConnection } from '@jupyterlab/services';
import { URLExt } from '@jupyterlab/coreutils';
import { INotebookTracker, NotebookPanel } from '@jupyterlab/notebook';

import { AgentError, runAgentTurn } from './agent';
import { ChatRequestError, LLMClient } from './llm';
import { NotebookBridge } from './notebook';
import { ConversationStore } from './storage';
import { TOOL_LABELS } from './tools';
import {
  AssistantMessage,
  ChatAttachment,
  ChatMessage,
  ChatStatus,
  ChatViewState,
  ConversationMeta,
  ConversationPayload,
  ConversationUsage,
  FinalToolCall,
  GenerationSettings,
  LLMMessage,
  ModelCatalog,
  ModelInfo,
  NotebookFocusState,
  TokenUsage,
  ServerConfig,
  ToolOutcome,
  ToolPart,
  UserMessage
} from './types';

let messageCounter = 0;
function nextId(prefix: string): string {
  messageCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${messageCounter.toString(36)}`;
}

export function notebookKey(panel: NotebookPanel): string {
  return panel.context.path || panel.content.title.label || 'untitled.ipynb';
}

function emptyUsage(): ConversationUsage {
  return {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    cachedTokens: 0,
    lastPromptTokens: 0,
    rounds: 0,
    steps: 0,
    generationMs: 0
  };
}

function attachmentBlock(attachments: ChatAttachment[]): string {
  if (attachments.length === 0) {
    return '';
  }
  const sections = attachments.map(
    (file, index) =>
      `<attached_file index="${index + 1}" name=${JSON.stringify(file.name)} type="${file.mimeType}" bytes="${file.size}">\n` +
      file.content +
      (file.truncated ? '\n[... file truncated ...]' : '') +
      '\n</attached_file>'
  );
  return `\n\n<attached_files>\n${sections.join('\n\n')}\n</attached_files>`;
}

function deriveTitle(text: string): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (!compact) {
    return '新对话';
  }
  return compact.length > 36 ? `${compact.slice(0, 36)}…` : compact;
}

interface SessionDelegate {
  notify: () => void;
  getConfig: () => ServerConfig | null;
  persist: (session: ChatSession, immediate: boolean) => void;
}

interface NotebookThreads {
  path: string;
  metas: ConversationMeta[];
  activeId: string | null;
  session: ChatSession | null;
  loading: boolean;
  error: string | null;
}

/**
 * One conversation attached to one notebook.
 *
 * A session owns its LLM transcript and revision map. Persistence is delegated
 * to the controller, which debounces writes to IndexedDB. Focus and notebook
 * switching are handled by the controller so a background model can never
 * edit a notebook the user has left.
 */
export class ChatSession {
  readonly meta: ConversationMeta;
  messages: ChatMessage[] = [];
  usage: ConversationUsage = emptyUsage();
  status: ChatStatus = 'idle';
  statusText = '';

  private _panel: NotebookPanel;
  private _bridge: NotebookBridge;
  private _client: LLMClient;
  private _history: LLMMessage[] = [];
  private _abort: AbortController | null = null;
  private _assistant: AssistantMessage | null = null;
  private readonly _delegate: SessionDelegate;
  private _notifyTimer: number | null = null;
  private _disposed = false;
  private readonly _onNotebookChanged = (): void => {
    this._bridge.noteFocus();
    this._scheduleNotify();
  };

  constructor(
    panel: NotebookPanel,
    settings: ServerConnection.ISettings,
    delegate: SessionDelegate,
    meta: ConversationMeta,
    payload?: ConversationPayload
  ) {
    this._panel = panel;
    this._bridge = new NotebookBridge(panel);
    this._client = new LLMClient(settings);
    this._delegate = delegate;
    this.meta = { ...meta };
    this.messages = payload?.messages ?? [];
    this._history = payload?.history ?? [];
    this.usage = { ...emptyUsage(), ...(payload?.usage ?? {}) };
    this._connectPanelSignals();
  }

  get panel(): NotebookPanel {
    return this._panel;
  }

  get isBusy(): boolean {
    return this.status !== 'idle';
  }

  get name(): string {
    return this._panel.content.title.label || this.meta.notebookPath;
  }

  get generation(): GenerationSettings {
    return { model: this.meta.model, effort: this.meta.effort };
  }

  get focus(): NotebookFocusState | null {
    return this._bridge.isDisposed ? null : this._bridge.focusState();
  }

  get title(): string {
    return this.meta.title;
  }

  setGeneration(model: string, effort: string | null): boolean {
    if (this.isBusy) {
      return false;
    }
    this.meta.model = model;
    this.meta.effort = effort;
    this.meta.updatedAt = Date.now();
    this._delegate.notify();
    this._delegate.persist(this, true);
    return true;
  }

  rename(title: string): boolean {
    const clean = title.trim().slice(0, 80);
    if (!clean || clean === this.meta.title) {
      return false;
    }
    this.meta.title = clean;
    this.meta.updatedAt = Date.now();
    this._delegate.notify();
    this._delegate.persist(this, true);
    return true;
  }

  stop(): void {
    if (this._abort) {
      this._abort.abort();
      this.statusText = '正在停止…';
      this._delegate.notify();
    }
  }

  dispose(): void {
    this._disposed = true;
    if (this._abort) {
      this._abort.abort();
    }
    this._disconnectPanelSignals();
    if (this._notifyTimer !== null) {
      window.clearTimeout(this._notifyTimer);
      this._notifyTimer = null;
    }
  }

  snapshot(): ConversationPayload {
    return JSON.parse(
      JSON.stringify({
        messages: this.messages,
        history: this._history,
        usage: this.usage
      })
    ) as ConversationPayload;
  }

  async send(text: string, attachments: ChatAttachment[] = []): Promise<void> {
    const trimmed = text.trim();
    const files = attachments.filter(file => file.content.length > 0);
    if ((!trimmed && files.length === 0) || this.isBusy || this._disposed) {
      return;
    }
    if (!this._delegate.getConfig()?.has_api_key) {
      return;
    }

    const displayText = trimmed || '请阅读我附加的文件。';
    const userText = `${displayText}${attachmentBlock(files)}`;
    if (this.messages.length === 0) {
      this.meta.title = deriveTitle(displayText);
      this.meta.createdAt = this.meta.createdAt || Date.now();
    }
    const user: UserMessage = {
      role: 'user',
      id: nextId('user'),
      content: displayText,
      createdAt: Date.now(),
      ...(files.length > 0 ? { attachments: files } : {})
    };
    const assistant: AssistantMessage = {
      role: 'assistant',
      id: nextId('assistant'),
      parts: [],
      status: 'streaming',
      createdAt: Date.now()
    };
    this.messages.push(user, assistant);
    this.meta.messageCount = this.messages.length;
    this.meta.updatedAt = Date.now();
    this._assistant = assistant;
    this._status('thinking', '正在读取当前 Notebook…');
    this._delegate.notify();
    this._delegate.persist(this, true);

    const historyStart = this._history.length;
    const abort = new AbortController();
    this._abort = abort;

    try {
      await runAgentTurn({
        client: this._client,
        bridge: this._bridge,
        history: this._history,
        userText,
        signal: abort.signal,
        generation: this.generation,
        callbacks: {
          onTextDelta: delta => this._appendText(delta),
          onReasoningDelta: delta => this._appendReasoning(delta),
          onToolStart: call => this._toolStart(call),
          onToolEnd: (call, outcome, duration) =>
            this._toolEnd(call, outcome, duration),
          onUsage: (usage, durationMs) => this._recordUsage(usage, durationMs),
          onStatus: nextStatus => {
            if (nextStatus === 'thinking') {
              this._status('thinking', '正在思考…');
            } else if (nextStatus === 'streaming') {
              this._status('streaming', '正在生成回复…');
            } else if (nextStatus === 'tools') {
              this._status('tools', '正在操作 Notebook…');
            }
          }
        }
      });

      if (!assistant.parts.some(part => part.type === 'text' && part.text.trim())) {
        this._appendText('已完成。');
      }
      assistant.status = 'done';
      this.status = 'idle';
      this.statusText = '';
    } catch (error) {
      this._history.splice(historyStart);
      if (isAbortError(error) || abort.signal.aborted) {
        assistant.status = 'stopped';
        this._markRunningToolsStopped();
        this.status = 'idle';
        this.statusText = '';
      } else {
        const message = describeError(error);
        assistant.status = 'error';
        assistant.error = message;
        this._markRunningToolsStopped();
        this.status = 'error';
        this.statusText = '';
      }
    } finally {
      this._abort = null;
      this._assistant = null;
      this.meta.messageCount = this.messages.length;
      this.meta.updatedAt = Date.now();
      this._delegate.notify();
      this._delegate.persist(this, true);
    }
  }

  private _connectPanelSignals(): void {
    const notebook = this._panel.content;
    notebook.activeCellChanged.connect(this._onNotebookChanged);
    notebook.stateChanged.connect(this._onNotebookChanged);
    notebook.node.addEventListener('focusin', this._onNotebookChanged, true);
    notebook.node.addEventListener('focusout', this._onNotebookChanged, true);
    this._onNotebookChanged();
  }

  private _disconnectPanelSignals(): void {
    const notebook = this._panel.content;
    notebook.activeCellChanged.disconnect(this._onNotebookChanged);
    notebook.stateChanged.disconnect(this._onNotebookChanged);
    notebook.node.removeEventListener('focusin', this._onNotebookChanged, true);
    notebook.node.removeEventListener('focusout', this._onNotebookChanged, true);
  }

  private _status(status: ChatStatus, text: string): void {
    this.status = status;
    this.statusText = text;
    this._scheduleNotify();
  }

  private _currentAssistant(): AssistantMessage {
    if (!this._assistant) {
      throw new Error('Assistant message missing.');
    }
    return this._assistant;
  }

  private _appendText(text: string): void {
    const assistant = this._currentAssistant();
    const last = assistant.parts[assistant.parts.length - 1];
    if (last && last.type === 'text') {
      last.text += text;
    } else {
      assistant.parts.push({ type: 'text', text });
    }
    this._contentChanged(false);
  }

  private _appendReasoning(text: string): void {
    const assistant = this._currentAssistant();
    const last = assistant.parts[assistant.parts.length - 1];
    if (last && last.type === 'reasoning') {
      last.text += text;
    } else {
      assistant.parts.push({ type: 'reasoning', text });
    }
    this._contentChanged(false);
  }

  private _toolStart(call: FinalToolCall): void {
    this.usage.steps += 1;
    const assistant = this._currentAssistant();
    const part: ToolPart = {
      type: 'tool',
      id: call.id,
      name: call.name,
      label: TOOL_LABELS[call.name] ?? call.name,
      status: 'running',
      argsText: call.arguments,
      startedAt: Date.now()
    };
    assistant.parts.push(part);
    this._contentChanged(false);
  }

  private _recordUsage(usage: TokenUsage | null, durationMs: number): void {
    this.usage.rounds += 1;
    this.usage.generationMs += Math.max(0, durationMs);
    if (usage) {
      this.usage.promptTokens += usage.promptTokens;
      this.usage.completionTokens += usage.completionTokens;
      this.usage.totalTokens += usage.totalTokens;
      this.usage.cachedTokens += usage.cachedTokens;
      this.usage.lastPromptTokens = usage.promptTokens;
    }
    this.meta.updatedAt = Date.now();
    this._delegate.notify();
    this._delegate.persist(this, false);
  }

  private _toolEnd(
    call: FinalToolCall,
    outcome: ToolOutcome,
    durationMs: number
  ): void {
    const assistant = this._currentAssistant();
    const part = assistant.parts.find(
      (item): item is ToolPart => item.type === 'tool' && item.id === call.id
    );
    if (!part) {
      return;
    }
    part.status = outcome.ok ? 'ok' : 'error';
    part.summary = outcome.summary;
    part.detail = outcome.detail;
    part.finishedAt = Date.now();
    if (durationMs > 5000) {
      part.summary = `${part.summary ?? ''} · ${(durationMs / 1000).toFixed(1)}s`;
    }
    this._contentChanged(false);
  }

  private _markRunningToolsStopped(): void {
    const assistant = this._assistant;
    if (!assistant) {
      return;
    }
    for (const part of assistant.parts) {
      if (part.type === 'tool' && part.status === 'running') {
        part.status = 'stopped';
        part.summary = '已停止';
        part.finishedAt = Date.now();
      }
    }
  }

  private _contentChanged(immediate: boolean): void {
    this.meta.messageCount = this.messages.length;
    this.meta.updatedAt = Date.now();
    this._delegate.notify();
    this._delegate.persist(this, immediate);
  }

  private _scheduleNotify(): void {
    if (this._disposed) {
      return;
    }
    if (this._notifyTimer !== null) {
      return;
    }
    this._notifyTimer = window.setTimeout(() => {
      this._notifyTimer = null;
      this._delegate.notify();
    }, 45);
  }
}

export class ChatController {
  private readonly _tracker: INotebookTracker;
  private readonly _settings: ServerConnection.ISettings;
  private readonly _store = new ConversationStore();
  private readonly _sessions = new Set<ChatSession>();
  private readonly _listeners = new Set<() => void>();
  private readonly _persistTimers = new Map<string, number>();
  private readonly _panelPaths = new Map<NotebookPanel, string>();
  private readonly _panelCleanups = new Map<NotebookPanel, () => void>();
  private _threads: NotebookThreads | null = null;
  private _currentPanel: NotebookPanel | null = null;
  private _config: ServerConfig | null = null;
  private _configError: string | null = null;
  private _configLoading = false;
  private _catalog: ModelCatalog | null = null;
  private _catalogLoading = false;
  private _catalogError: string | null = null;
  private _lastGeneration: GenerationSettings | null = null;
  private _disposed = false;
  private _loadToken = 0;
  private readonly _onCurrentChanged = (): void => this._syncCurrentNotebook();
  private readonly _onWidgetAdded = (
    _sender: INotebookTracker,
    panel: NotebookPanel
  ): void => {
    this._watchPanel(panel);
  };

  constructor(tracker: INotebookTracker) {
    this._tracker = tracker;
    this._settings = ServerConnection.makeSettings();
    tracker.currentChanged.connect(this._onCurrentChanged);
    tracker.widgetAdded.connect(this._onWidgetAdded);
    tracker.forEach(panel => this._watchPanel(panel));
    this._syncCurrentNotebook();
    void this.refreshConfig();
    void this.refreshModels();
  }

  get settings(): ServerConnection.ISettings {
    return this._settings;
  }

  subscribe(listener: () => void): () => void {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  getState(): ChatViewState {
    const threads = this._threads;
    const session = threads?.session ?? null;
    const conversations = this._conversationsForState(threads, session);
    const model = session?.meta.model ?? this._defaultGeneration().model;
    return {
      notebookPath: threads?.path ?? null,
      notebookName: this._currentPanel?.content.title.label ?? null,
      messages: session?.messages ?? [],
      status: session?.status ?? 'idle',
      statusText: session?.statusText ?? '',
      config: this._config,
      configError: this._configError,
      configLoading: this._configLoading,
      canSend:
        !!session &&
        !threads?.loading &&
        !this._configLoading &&
        !!this._config?.has_api_key &&
        session.status === 'idle',
      focus: session?.focus ?? null,
      conversations,
      activeConversationId: session?.meta.id ?? null,
      activeConversationTitle: session?.meta.title ?? null,
      threadsLoading: threads?.loading ?? false,
      threadsError: threads?.error ?? null,
      modelCatalog: this._catalog,
      catalogLoading: this._catalogLoading,
      catalogError: this._catalogError,
      activeModel: model,
      activeEffort: session?.meta.effort ?? this._defaultEffort(model),
      usage: session?.usage ?? null
    };
  }

  async send(text: string, attachments: ChatAttachment[] = []): Promise<void> {
    const session = this._threads?.session;
    if (!session || !this._config?.has_api_key) {
      return;
    }
    await session.send(text, attachments);
  }

  stop(): void {
    this._threads?.session?.stop();
  }

  async newChat(): Promise<void> {
    const threads = this._threads;
    const session = threads?.session;
    if (!threads || !this._currentPanel || threads.loading) {
      return;
    }
    if (session?.isBusy) {
      return;
    }
    if (session && session.messages.length === 0) {
      // Already on an empty draft.
      return;
    }
    if (session) {
      await this._flushSession(session);
      this._disposeSession(session);
    }
    const draft = this._createSession(this._currentPanel, this._newMeta(threads.path));
    threads.session = draft;
    threads.activeId = draft.meta.id;
    threads.error = null;
    this._store.setActiveId(threads.path, draft.meta.id);
    this._notify();
  }

  async selectConversation(id: string): Promise<void> {
    const threads = this._threads;
    if (!threads || !this._currentPanel || threads.loading) {
      return;
    }
    if (threads.activeId === id) {
      return;
    }
    if (threads.session?.isBusy) {
      return;
    }
    const token = ++this._loadToken;
    const previous = threads.session;
    if (previous) {
      await this._flushSession(previous);
      this._disposeSession(previous);
    }
    threads.loading = true;
    this._notify();
    const loaded = await this._store.load(id);
    if (token !== this._loadToken || this._threads !== threads) {
      return;
    }
    if (!loaded) {
      threads.loading = false;
      threads.error = '对话不存在或已被删除。';
      threads.session = this._createSession(
        this._currentPanel,
        this._newMeta(threads.path)
      );
      threads.activeId = threads.session.meta.id;
      this._notify();
      return;
    }
    const session = this._createSession(
      this._currentPanel,
      loaded.meta,
      loaded.payload
    );
    threads.session = session;
    threads.activeId = id;
    threads.loading = false;
    threads.error = null;
    this._upsertMeta(threads, session.meta);
    this._store.setActiveId(threads.path, id);
    this._notify();
  }

  async deleteConversation(id: string): Promise<void> {
    const threads = this._threads;
    if (!threads || threads.loading) {
      return;
    }
    if (threads.session?.meta.id === id && threads.session.isBusy) {
      return;
    }
    await this._store.delete(id);
    threads.metas = threads.metas.filter(meta => meta.id !== id);
    if (threads.activeId !== id) {
      this._notify();
      return;
    }
    this._disposeSession(threads.session);
    const next = threads.metas[0];
    if (next && this._currentPanel) {
      const loaded = await this._store.load(next.id);
      if (loaded && this._threads === threads) {
        threads.session = this._createSession(
          this._currentPanel,
          loaded.meta,
          loaded.payload
        );
        threads.activeId = next.id;
        this._store.setActiveId(threads.path, next.id);
      } else {
        this._createDraft(threads);
      }
    } else {
      this._createDraft(threads);
    }
    this._notify();
  }

  async renameConversation(id: string, title: string): Promise<void> {
    const threads = this._threads;
    const session = threads?.session;
    if (!threads) {
      return;
    }
    if (session?.meta.id === id) {
      if (session.rename(title)) {
        this._upsertMeta(threads, session.meta);
        this._notify();
      }
      return;
    }
    const loaded = await this._store.load(id);
    if (!loaded || !threads.metas.some(meta => meta.id === id)) {
      return;
    }
    const meta = {
      ...loaded.meta,
      title: title.trim().slice(0, 80),
      updatedAt: Date.now()
    };
    if (!meta.title) {
      return;
    }
    await this._store.save(meta, loaded.payload);
    this._upsertMeta(threads, meta);
    this._notify();
  }

  async setModel(modelId: string): Promise<void> {
    const session = this._threads?.session;
    if (!session || session.isBusy) {
      return;
    }
    const info = this._catalog?.models.find(model => model.id === modelId);
    const effort =
      info?.supports_effort &&
      session.meta.effort &&
      info.effort_levels.includes(session.meta.effort)
        ? session.meta.effort
        : (info?.default_effort ?? null);
    if (session.setGeneration(modelId, effort)) {
      this._lastGeneration = { model: modelId, effort };
      this._notify();
    }
  }

  async setEffort(effort: string): Promise<void> {
    const session = this._threads?.session;
    if (!session || session.isBusy) {
      return;
    }
    const info = this._modelInfo(session.meta.model);
    if (!info?.effort_levels.includes(effort)) {
      return;
    }
    if (session.setGeneration(session.meta.model, effort)) {
      this._lastGeneration = { model: session.meta.model, effort };
      this._notify();
    }
  }

  async refreshConfig(): Promise<void> {
    if (this._disposed) {
      return;
    }
    this._configLoading = true;
    this._configError = null;
    this._notify();
    try {
      const url = URLExt.join(
        this._settings.baseUrl,
        'dsh-jupyterlab',
        'api',
        'config'
      );
      const response = await ServerConnection.makeRequest(
        url,
        { method: 'GET', cache: 'no-store' },
        this._settings
      );
      if (!response.ok) {
        throw new Error(
          response.status === 404
            ? 'Jupyter Server 扩展未加载。请确认已安装 dsh-jupyterlab 并重启 JupyterLab。'
            : `无法读取配置（HTTP ${response.status}）。`
        );
      }
      this._config = (await response.json()) as ServerConfig;
    } catch (error) {
      this._config = null;
      this._configError = error instanceof Error ? error.message : String(error);
    } finally {
      this._configLoading = false;
      this._notify();
    }
  }

  async refreshModels(): Promise<void> {
    if (this._disposed) {
      return;
    }
    this._catalogLoading = true;
    this._catalogError = null;
    this._notify();
    try {
      const url = URLExt.join(
        this._settings.baseUrl,
        'dsh-jupyterlab',
        'api',
        'models'
      );
      const response = await ServerConnection.makeRequest(
        url,
        { method: 'GET', cache: 'no-store' },
        this._settings
      );
      if (!response.ok) {
        throw new Error(`无法读取模型目录（HTTP ${response.status}）。`);
      }
      this._catalog = (await response.json()) as ModelCatalog;
      this._catalogError = this._catalog.error ?? null;
      if (this._threads?.session) {
        this._normalizeSessionGeneration(this._threads.session);
      }
    } catch (error) {
      this._catalog = null;
      this._catalogError = error instanceof Error ? error.message : String(error);
    } finally {
      this._catalogLoading = false;
      this._notify();
    }
  }

  async refresh(): Promise<void> {
    await Promise.all([this.refreshConfig(), this.refreshModels()]);
  }

  dispose(): void {
    this._disposed = true;
    this._tracker.currentChanged.disconnect(this._onCurrentChanged);
    this._tracker.widgetAdded.disconnect(this._onWidgetAdded);
    for (const cleanup of this._panelCleanups.values()) {
      cleanup();
    }
    this._panelCleanups.clear();
    this._panelPaths.clear();
    for (const timer of this._persistTimers.values()) {
      window.clearTimeout(timer);
    }
    this._persistTimers.clear();
    for (const session of this._sessions) {
      session.dispose();
    }
    this._sessions.clear();
    this._listeners.clear();
  }

  private _syncCurrentNotebook(): void {
    const panel = this._tracker.currentWidget;
    if (!panel) {
      this._threads?.session?.stop();
      this._disposeSession(this._threads?.session ?? null);
      this._threads = null;
      this._currentPanel = null;
      this._notify();
      return;
    }
    this._watchPanel(panel);
    const path = notebookKey(panel);
    if (this._threads && this._currentPanel === panel && this._threads.path === path) {
      return;
    }

    this._loadToken += 1;
    this._threads?.session?.stop();
    this._disposeSession(this._threads?.session ?? null);
    this._currentPanel = panel;
    this._threads = {
      path,
      metas: [],
      activeId: null,
      session: null,
      loading: true,
      error: null
    };
    this._notify();
    void this._loadThreads(path, panel, this._loadToken);
  }

  /**
   * Watch every notebook panel's context path, not only the active one. A
   * rename emits `pathChanged` while the panel keeps its live model, so the
   * conversation list can follow the notebook without reloading it.
   */
  private _watchPanel(panel: NotebookPanel): void {
    if (this._panelCleanups.has(panel)) {
      return;
    }
    this._panelPaths.set(panel, notebookKey(panel));
    const onPathChanged = (): void => {
      const oldPath = this._panelPaths.get(panel);
      const newPath = notebookKey(panel);
      if (!oldPath || oldPath === newPath) {
        this._panelPaths.set(panel, newPath);
        return;
      }
      this._panelPaths.set(panel, newPath);
      void this._handleNotebookPathChanged(panel, oldPath, newPath);
    };
    const onDisposed = (): void => this._unwatchPanel(panel);
    panel.context.pathChanged.connect(onPathChanged);
    panel.disposed.connect(onDisposed);
    this._panelCleanups.set(panel, () => {
      panel.context.pathChanged.disconnect(onPathChanged);
      panel.disposed.disconnect(onDisposed);
    });
  }

  private _unwatchPanel(panel: NotebookPanel): void {
    const cleanup = this._panelCleanups.get(panel);
    if (cleanup) {
      cleanup();
      this._panelCleanups.delete(panel);
    }
    this._panelPaths.delete(panel);
  }

  private async _handleNotebookPathChanged(
    panel: NotebookPanel,
    oldPath: string,
    newPath: string
  ): Promise<void> {
    const threads = this._threads;
    const affectsCurrent =
      !!threads && this._currentPanel === panel && threads.path === oldPath;
    const savedActive = this._store.activeId(oldPath);

    // Update the live session before the async store migration so a pending
    // debounced save cannot write the old path back after the move.
    if (affectsCurrent && threads) {
      threads.path = newPath;
      if (threads.session) {
        threads.session.meta.notebookPath = newPath;
      }
      for (const meta of threads.metas) {
        if (meta.notebookPath === oldPath) {
          meta.notebookPath = newPath;
        }
      }
    }

    try {
      await this._store.reassignNotebook(oldPath, newPath);
    } catch (error) {
      // eslint-disable-next-line no-console
      console.warn('dsh-jupyterlab could not move conversations after rename', error);
    }
    this._store.setActiveId(
      newPath,
      savedActive ?? (affectsCurrent ? (threads?.activeId ?? null) : null)
    );
    this._store.setActiveId(oldPath, null);

    if (affectsCurrent && threads) {
      if (threads.loading) {
        // A load against the old path may still be in flight. Invalidate it
        // and restore the list from the migrated records.
        const token = ++this._loadToken;
        void this._loadThreads(newPath, panel, token);
      } else {
        this._notify();
      }
    }
  }

  private _createDraft(threads: NotebookThreads): void {
    if (!this._currentPanel) {
      return;
    }
    const session = this._createSession(
      this._currentPanel,
      this._newMeta(threads.path)
    );
    threads.session = session;
    threads.activeId = session.meta.id;
    threads.loading = false;
    this._store.setActiveId(threads.path, session.meta.id);
  }

  private async _loadThreads(
    path: string,
    panel: NotebookPanel,
    token: number
  ): Promise<void> {
    try {
      const metas = await this._store.list(path);
      if (token !== this._loadToken || this._threads?.path !== path) {
        return;
      }
      const threads = this._threads;
      if (!threads) {
        return;
      }
      threads.metas = metas;
      const savedActive = this._store.activeId(path);
      const activeId =
        (savedActive && metas.some(meta => meta.id === savedActive)
          ? savedActive
          : metas[0]?.id) ?? null;
      let session: ChatSession | null = null;
      if (activeId) {
        const loaded = await this._store.load(activeId);
        if (
          token !== this._loadToken ||
          this._threads !== threads ||
          threads.path !== path
        ) {
          return;
        }
        if (loaded) {
          session = this._createSession(panel, loaded.meta, loaded.payload);
        }
      }
      if (!session) {
        session = this._createSession(panel, this._newMeta(path));
      }
      threads.session = session;
      threads.activeId = session.meta.id;
      threads.loading = false;
      threads.error = null;
      this._upsertMeta(threads, session.meta);
      this._store.setActiveId(path, session.meta.id);
      this._normalizeSessionGeneration(session);
      this._notify();
    } catch (error) {
      if (token !== this._loadToken) {
        return;
      }
      const threads = this._threads;
      if (!threads || threads.path !== path) {
        return;
      }
      threads.loading = false;
      threads.error = error instanceof Error ? error.message : '对话历史加载失败。';
      const recovered = this._createSession(panel, this._newMeta(path));
      threads.session = recovered;
      threads.activeId = recovered.meta.id;
      this._notify();
    }
  }

  private _createSession(
    panel: NotebookPanel,
    meta: ConversationMeta,
    payload?: ConversationPayload
  ): ChatSession {
    const session = new ChatSession(
      panel,
      this._settings,
      {
        notify: () => this._notify(),
        getConfig: () => this._config,
        persist: (target, immediate) => this._schedulePersist(target, immediate)
      },
      meta,
      payload
    );
    this._sessions.add(session);
    return session;
  }

  private _disposeSession(session: ChatSession | null): void {
    if (!session) {
      return;
    }
    session.dispose();
    this._sessions.delete(session);
  }

  private _newMeta(path: string): ConversationMeta {
    const generation = this._lastGeneration ?? this._defaultGeneration();
    const now = Date.now();
    return {
      id: `thread-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      notebookPath: path,
      title: '新对话',
      createdAt: now,
      updatedAt: now,
      messageCount: 0,
      model: generation.model,
      effort: generation.effort
    };
  }

  private _defaultGeneration(): GenerationSettings {
    if (this._lastGeneration) {
      return this._lastGeneration;
    }
    const model =
      this._catalog?.default_model ?? this._config?.model ?? 'deepseek-flash';
    return { model, effort: this._defaultEffort(model) };
  }

  private _defaultEffort(modelId: string): string | null {
    const info = this._modelInfo(modelId);
    return info?.default_effort ?? null;
  }

  private _modelInfo(modelId: string): ModelInfo | null {
    return this._catalog?.models.find(model => model.id === modelId) ?? null;
  }

  private _normalizeSessionGeneration(session: ChatSession): void {
    const info = this._modelInfo(session.meta.model);
    if (!info) {
      if (session.messages.length === 0) {
        const fallback = this._defaultGeneration();
        session.meta.model = fallback.model;
        session.meta.effort = fallback.effort;
      }
      return;
    }
    if (!info.supports_effort) {
      session.meta.effort = null;
      return;
    }
    if (!session.meta.effort || !info.effort_levels.includes(session.meta.effort)) {
      session.meta.effort = info.default_effort;
    }
  }

  private _schedulePersist(session: ChatSession, immediate: boolean): void {
    if (session.messages.length === 0) {
      return;
    }
    session.meta.updatedAt = Date.now();
    session.meta.messageCount = session.messages.length;
    const id = session.meta.id;
    const existing = this._persistTimers.get(id);
    if (existing !== undefined) {
      window.clearTimeout(existing);
      this._persistTimers.delete(id);
    }
    const perform = (): void => {
      this._persistTimers.delete(id);
      void this._persistNow(session);
    };
    if (immediate) {
      perform();
    } else {
      const timer = window.setTimeout(perform, 700);
      this._persistTimers.set(id, timer);
    }
  }

  private async _persistNow(session: ChatSession): Promise<void> {
    if (session.messages.length === 0) {
      return;
    }
    const meta: ConversationMeta = { ...session.meta };
    const payload = session.snapshot();
    try {
      await this._store.save(meta, payload);
      const threads = this._threads;
      if (threads && threads.path === meta.notebookPath) {
        this._upsertMeta(threads, meta);
        this._notify();
      }
    } catch (error) {
      // eslint-disable-next-line no-console
      console.warn('dsh-jupyterlab could not persist conversation', error);
    }
  }

  private async _flushSession(session: ChatSession | null): Promise<void> {
    if (!session || session.messages.length === 0) {
      return;
    }
    const timer = this._persistTimers.get(session.meta.id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      this._persistTimers.delete(session.meta.id);
    }
    await this._persistNow(session);
  }

  private _conversationsForState(
    threads: NotebookThreads | null,
    session: ChatSession | null
  ): ConversationMeta[] {
    if (!threads) {
      return [];
    }
    const list = threads.metas.map(meta => ({ ...meta }));
    if (session) {
      const index = list.findIndex(meta => meta.id === session.meta.id);
      const activeMeta = { ...session.meta };
      if (index >= 0) {
        list[index] = activeMeta;
      } else {
        list.unshift(activeMeta);
      }
    }
    return list.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  private _upsertMeta(threads: NotebookThreads, meta: ConversationMeta): void {
    const index = threads.metas.findIndex(item => item.id === meta.id);
    const copy = { ...meta };
    if (index >= 0) {
      threads.metas[index] = copy;
    } else {
      threads.metas.unshift(copy);
    }
    threads.metas.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  private _notify(): void {
    if (this._disposed) {
      return;
    }
    for (const listener of this._listeners) {
      try {
        listener();
      } catch {
        // Keep one broken listener from taking down the panel.
      }
    }
  }
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

function describeError(error: unknown): string {
  if (error instanceof ChatRequestError) {
    if (error.status === 401 || error.status === 403) {
      return `DeepSeek API Key 无效或无权限：${error.message}`;
    }
    if (error.status === 503) {
      return `${error.message}${error.hint ? ` ${error.hint}` : ''}`;
    }
    return error.message;
  }
  if (error instanceof AgentError) {
    return error.message;
  }
  if (error instanceof TypeError && /fetch/i.test(error.message)) {
    return '无法连接 DeepSeek（网络错误）。请检查网络和 API 地址配置。';
  }
  return error instanceof Error ? error.message : String(error);
}

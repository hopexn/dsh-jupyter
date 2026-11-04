import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ReactWidget } from '@jupyterlab/ui-components';
import {
  Button,
  DisclosureRow,
  FishLogo,
  InlineEditor,
  Input,
  MarkdownText,
  Menu,
  Modal,
  StateDot,
  Tag,
  TextShimmer,
  Tooltip,
  relativeTime,
  IconBrowseOutlineMedium,
  IconCheckOutlineMedium,
  IconChevronDownOutlineMedium,
  IconChevronLeftOutlineMedium,
  IconChevronRightOutlineMedium,
  IconCloseOutlineMedium,
  IconCodeOutlineMedium,
  IconDatabaseOutlineMedium,
  IconEditOutlineMedium,
  IconGaugeOutlineMedium,
  IconListPenOutlineMedium,
  IconNewChatOutlineMedium,
  IconPaperclipOutlineMedium,
  IconPlayOutlineMedium,
  IconPlusOutlineMedium,
  IconRefreshOutlineMedium,
  IconSearchOutlineMedium,
  IconSendOutlineMedium,
  IconSettingsOutlineMedium,
  IconSlidersTwoOutlineMedium,
  IconSparkleMedium,
  IconStopFillMedium,
  IconThinkOutlineMedium,
  IconTrashOutlineMedium,
  IconWarningOutlineMedium,
  type MenuEntry,
  type MenuItem
} from '@deepseek-ai/dsh-client-ui-primitives';

import { ChatController } from './chat';
import { dshIcon } from './icons';
import {
  AssistantMessage,
  AssistantPart,
  ChatAttachment,
  ChatMessage,
  ChatViewState,
  ConversationMeta,
  ModelInfo,
  NotebookFocusState,
  ServerConfig,
  ToolPart
} from './types';

const MARKDOWN_LABELS = {
  code: { copyLabel: '复制', copiedLabel: '已复制' },
  footnotes: '脚注'
};

const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BYTES = 512 * 1024;
const MAX_ATTACHMENT_TOTAL_BYTES = 1024 * 1024;
const MAX_ATTACHMENT_CHARS = 120_000;

const TEXT_FILE_EXTENSIONS =
  /\.(txt|md|markdown|py|ipynb|json|csv|tsv|log|ya?ml|toml|ini|cfg|conf|tex|r|jl|sql|js|jsx|ts|tsx|html|css|scss|less|sh|bash|zsh|c|cc|cpp|h|hpp|java|go|rs|rb|php|swift|kt|kts)$/i;

function isTextLikeFile(file: File): boolean {
  return (
    file.type.startsWith('text/') ||
    /^(application\/(json|xml|x-yaml|x-ndjson|javascript|typescript))$/.test(
      file.type
    ) ||
    TEXT_FILE_EXTENSIONS.test(file.name) ||
    file.type === ''
  );
}

function formatTokens(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}K`;
  }
  return String(Math.round(value));
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const EFFORT_LABELS: Record<string, string> = {
  minimal: '极速',
  low: '轻量',
  medium: '均衡',
  high: '标准',
  max: '深入'
};

const TOOL_ICONS_COMPONENTS: Record<
  string,
  (props: { size?: number; className?: string }) => JSX.Element
> = {
  read_notebook: IconBrowseOutlineMedium,
  read_cell: IconBrowseOutlineMedium,
  insert_cell: IconPlusOutlineMedium,
  update_cell: IconEditOutlineMedium,
  delete_cell: IconTrashOutlineMedium,
  move_cell: IconSlidersTwoOutlineMedium,
  execute_cell: IconPlayOutlineMedium
};

const STARTER_PROMPT = '请分析当前 notebook 的结构和数据流，指出潜在问题。';

export class ChatWidget extends ReactWidget {
  private readonly _controller: ChatController;

  constructor(controller: ChatController) {
    super();
    this._controller = controller;
    this.id = 'dsh-jupyterlab-chat';
    this.title.icon = dshIcon;
    this.title.label = 'DeepSeek';
    this.title.caption = 'DeepSeek Harness · Notebook 对话助手';
    this.title.closable = false;
    this.addClass('dsh-chat-widget');
  }

  protected render(): React.ReactElement {
    return (
      <ChatErrorBoundary controller={this._controller}>
        <ChatPanel controller={this._controller} />
      </ChatErrorBoundary>
    );
  }
}

interface ChatPanelProps {
  controller: ChatController;
}

function ChatPanel({ controller }: ChatPanelProps): JSX.Element {
  const [state, setState] = useState<ChatViewState>(() => controller.getState());
  const [draft, setDraft] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [showConversations, setShowConversations] = useState(false);
  const [generationMenuOpen, setGenerationMenuOpen] = useState(false);
  const [generationPane, setGenerationPane] = useState<'root' | 'model' | 'effort'>(
    'root'
  );
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useDshThemeHost();

  useEffect(() => {
    return controller.subscribe(() => setState(controller.getState()));
  }, [controller]);

  useEffect(() => {
    setAttachments([]);
    setAttachmentError(null);
  }, [state.activeConversationId, state.notebookPath]);

  useEffect(() => {
    if (!state.configLoading && state.config === null) {
      void controller.refreshConfig();
    }
    // The initial connection check should run once when the panel mounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (stickToBottom.current) {
      scrollToBottom(scrollRef.current);
    }
  }, [state.messages, state.status]);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) {
      return;
    }
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(textarea.scrollHeight, 168)}px`;
  }, [draft]);

  const busy = state.status !== 'idle';
  const noNotebook = !state.notebookPath;
  const noKey = !state.config?.has_api_key;
  const model = state.activeModel ?? state.config?.model ?? '';
  const modelInfo = state.modelCatalog?.models.find(item => item.id === model);
  const modelLabel = compactModelLabel(modelInfo?.label ?? model);
  const effortOptions = useMemo(() => {
    const levels = modelInfo?.effort_levels ?? [];
    return levels.map(level => ({
      value: level,
      label: EFFORT_LABELS[level] ?? level,
      title: `思考强度：${EFFORT_LABELS[level] ?? level}`
    }));
  }, [modelInfo]);
  const effortValue = state.activeEffort ?? effortOptions[0]?.value ?? null;
  const usage = state.usage;
  const tokensPerSecond =
    usage && usage.generationMs > 0
      ? Math.round(usage.completionTokens / (usage.generationMs / 1000))
      : 0;
  const cacheRate =
    usage && usage.promptTokens > 0
      ? Math.round((usage.cachedTokens / usage.promptTokens) * 100)
      : 0;

  const submit = (): void => {
    const text = draft.trim();
    const files = attachments;
    if ((!text && files.length === 0) || busy || noNotebook) {
      return;
    }
    if (noKey) {
      setShowSettings(true);
      return;
    }
    setDraft('');
    setAttachments([]);
    setAttachmentError(null);
    stickToBottom.current = true;
    void controller.send(text, files);
  };

  const addFiles = async (
    event: React.ChangeEvent<HTMLInputElement>
  ): Promise<void> => {
    const selected = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (selected.length === 0) {
      return;
    }
    const next = [...attachments];
    let error: string | null = null;
    let total = next.reduce((sum, file) => sum + file.size, 0);
    for (const file of selected) {
      if (next.length >= MAX_ATTACHMENTS) {
        error = `最多附加 ${MAX_ATTACHMENTS} 个文件。`;
        break;
      }
      if (!isTextLikeFile(file)) {
        error = `${file.name} 不是文本/代码文件，暂不支持。`;
        continue;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        error = `${file.name} 超过 ${formatFileSize(MAX_ATTACHMENT_BYTES)}。`;
        continue;
      }
      if (total + file.size > MAX_ATTACHMENT_TOTAL_BYTES) {
        error = `附件总大小不能超过 ${formatFileSize(MAX_ATTACHMENT_TOTAL_BYTES)}。`;
        break;
      }
      let content = await file.text();
      if (content.includes('\u0000')) {
        error = `${file.name} 看起来是二进制文件，暂不支持。`;
        continue;
      }
      let truncated = false;
      if (content.length > MAX_ATTACHMENT_CHARS) {
        content = content.slice(0, MAX_ATTACHMENT_CHARS);
        truncated = true;
      }
      next.push({
        id: `file-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        name: file.name,
        mimeType: file.type || 'text/plain',
        size: file.size,
        content,
        ...(truncated ? { truncated } : {})
      });
      total += file.size;
    }
    setAttachments(next);
    setAttachmentError(error);
  };

  const removeAttachment = (id: string): void => {
    setAttachments(current => current.filter(file => file.id !== id));
    setAttachmentError(null);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (
      event.nativeEvent.isComposing ||
      (event.nativeEvent as KeyboardEvent).keyCode === 229
    ) {
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
    if (event.key === 'Escape') {
      textareaRef.current?.blur();
    }
  };

  const onScroll = (): void => {
    const node = scrollRef.current;
    if (!node) {
      return;
    }
    stickToBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < 90;
  };

  const sendStarterPrompt = (): void => {
    if (busy || noNotebook) {
      return;
    }
    if (noKey) {
      setDraft(STARTER_PROMPT);
      setShowSettings(true);
      return;
    }
    const files = attachments;
    setAttachments([]);
    setAttachmentError(null);
    stickToBottom.current = true;
    void controller.send(STARTER_PROMPT, files);
  };

  const modelChoices: MenuItem[] = (state.modelCatalog?.models ?? []).map(item => ({
    id: `model:${item.id}`,
    label: item.label,
    icon:
      item.id === model ? (
        <IconCheckOutlineMedium size={14} />
      ) : (
        <IconSparkleMedium size={14} />
      ),
    disabled: busy
  }));
  const effortChoices: MenuItem[] = effortOptions.map(item => ({
    id: `effort:${item.value}`,
    label: item.label,
    icon:
      item.value === effortValue ? (
        <IconCheckOutlineMedium size={14} />
      ) : (
        <IconGaugeOutlineMedium size={14} />
      ),
    disabled: busy
  }));
  const backRow: MenuItem = {
    id: 'generation:back',
    label: '返回',
    icon: <IconChevronLeftOutlineMedium size={14} />
  };
  const generationItems: MenuEntry[] =
    generationPane === 'model'
      ? [backRow, { type: 'label', id: 'model-heading', text: '模型' }, ...modelChoices]
      : generationPane === 'effort'
        ? [
            backRow,
            { type: 'label', id: 'effort-heading', text: '推理等级' },
            ...effortChoices
          ]
        : [
            {
              id: 'generation:model',
              label: (
                <span className="dsh-generation-cell">
                  <span className="dsh-generation-cell-label">模型</span>
                  <span className="dsh-generation-cell-value">
                    {modelInfo?.label ?? model}
                  </span>
                  <IconChevronRightOutlineMedium size={12} />
                </span>
              )
            },
            ...(effortChoices.length >= 2
              ? [
                  {
                    id: 'generation:effort',
                    label: (
                      <span className="dsh-generation-cell">
                        <span className="dsh-generation-cell-label">推理等级</span>
                        <span className="dsh-generation-cell-value">
                          {EFFORT_LABELS[effortValue ?? ''] ?? effortValue ?? '—'}
                        </span>
                        <IconChevronRightOutlineMedium size={12} />
                      </span>
                    )
                  } as MenuItem
                ]
              : [])
          ];

  const closeConversations = (): void => {
    setDeleteId(null);
    setShowConversations(false);
  };

  const openConversations = (): void => {
    if (noNotebook || state.threadsLoading) {
      return;
    }
    setDeleteId(null);
    setShowConversations(true);
  };

  return (
    <div className="dsh-chat">
      <header className="dsh-header">
        <div className="dsh-brand">
          <span className="dsh-brand-mark">
            <FishLogo size={25} />
          </span>
          <div className="dsh-brand-text">
            <span className="dsh-brand-name">DeepSeek</span>
            <span className="dsh-brand-kicker">HARNESS · JUPYTER</span>
          </div>
        </div>
        <div className="dsh-header-actions">
          <Tooltip label="新对话" portal>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="dsh-icon-button"
              aria-label="新对话"
              disabled={busy || noNotebook}
              icon={<IconNewChatOutlineMedium size={18} />}
              onClick={() => void controller.newChat()}
              data-testid="new-chat"
            />
          </Tooltip>
          <Tooltip label="对话历史" portal>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="dsh-icon-button dsh-history-button"
              aria-label="对话历史"
              disabled={noNotebook || state.threadsLoading}
              icon={<IconListPenOutlineMedium size={18} />}
              onClick={openConversations}
            />
          </Tooltip>
          <Tooltip label="设置" portal>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="dsh-icon-button"
              aria-label="设置"
              icon={<IconSettingsOutlineMedium size={18} />}
              onClick={() => setShowSettings(true)}
            />
          </Tooltip>
        </div>
      </header>

      <div className="dsh-context-bar">
        <span
          className={`dsh-context-dot ${
            noNotebook ? 'is-muted' : noKey ? 'is-warn' : 'is-ok'
          }`}
        />
        <span className="dsh-context-name" title={state.notebookName ?? ''}>
          {noNotebook ? '未打开 Notebook' : state.notebookName}
        </span>
        <FocusIndicator focus={state.focus} />
        <span className="dsh-context-spacer" />
        {busy && <StateDot state="ongoing" size={12} />}
      </div>

      {!noNotebook && (
        <div className="dsh-thread-bar">
          <button
            type="button"
            className="dsh-thread-trigger"
            onClick={openConversations}
            disabled={state.threadsLoading}
            title="切换对话"
            data-testid="conversation-trigger"
          >
            <IconListPenOutlineMedium size={14} />
            <span
              className="dsh-thread-title"
              title={
                state.threadsLoading
                  ? undefined
                  : (state.activeConversationTitle ?? '新对话')
              }
            >
              {state.threadsLoading
                ? '正在载入对话…'
                : (state.activeConversationTitle ?? '新对话')}
            </span>
            <IconChevronDownOutlineMedium size={13} />
          </button>
          {state.messages.length > 0 && (
            <span className="dsh-thread-count">{state.messages.length} 条</span>
          )}
        </div>
      )}

      <div className="dsh-messages" ref={scrollRef} onScroll={onScroll}>
        {noNotebook ? (
          <EmptyNotebook />
        ) : state.threadsLoading ? (
          <ThreadsLoading />
        ) : state.messages.length === 0 ? (
          <Welcome
            config={state.config}
            configError={state.configError}
            loading={state.configLoading}
            threadsError={state.threadsError}
            onStarterPrompt={sendStarterPrompt}
            onOpenSettings={() => setShowSettings(true)}
          />
        ) : (
          state.messages.map(message => (
            <MessageView key={message.id} message={message} />
          ))
        )}
        {busy && state.statusText && (
          <div className="dsh-status-line" role="status">
            <StateDot state="ongoing" size={12} />
            <TextShimmer active className="dsh-status-text">
              {state.statusText}
            </TextShimmer>
          </div>
        )}
      </div>

      <div className="dsh-composer-wrap">
        <div className={`dsh-composer ${busy ? 'is-busy' : ''}`}>
          {attachments.length > 0 && (
            <div className="dsh-composer-attachments">
              {attachments.map(file => (
                <span className="dsh-attachment-chip" key={file.id}>
                  <IconPaperclipOutlineMedium size={13} />
                  <span className="dsh-attachment-name" title={file.name}>
                    {file.name}
                  </span>
                  <span className="dsh-attachment-size">
                    {formatFileSize(file.size)}
                  </span>
                  <button
                    type="button"
                    className="dsh-attachment-remove"
                    aria-label={`移除 ${file.name}`}
                    onClick={() => removeAttachment(file.id)}
                  >
                    <IconCloseOutlineMedium size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}

          {attachmentError && (
            <div className="dsh-attachment-error" role="alert">
              {attachmentError}
            </div>
          )}

          <textarea
            ref={textareaRef}
            className="dsh-composer-input"
            rows={1}
            value={draft}
            placeholder={
              noNotebook
                ? '先打开一个 Notebook，然后和我聊聊…'
                : noKey
                  ? '配置 DeepSeek API Key 后即可开始…'
                  : '给 DeepSeek 发消息，或让我修改 Notebook…'
            }
            disabled={noNotebook}
            onChange={event => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
            aria-label="给 DeepSeek 发送消息"
          />

          <div className="dsh-composer-toolbar">
            <input
              ref={fileInputRef}
              className="dsh-file-input"
              type="file"
              multiple
              accept=".txt,.md,.markdown,.py,.ipynb,.json,.csv,.tsv,.log,.yaml,.yml,.toml,.ini,.cfg,.conf,.tex,.r,.jl,.sql,.js,.jsx,.ts,.tsx,.html,.css,.scss,.less,.sh,.bash,.zsh,.c,.cc,.cpp,.h,.hpp,.java,.go,.rs,.rb,.php,.swift,.kt,.kts"
              data-testid="file-input"
              onChange={event => void addFiles(event)}
            />
            <Tooltip label="添加文件" portal>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="dsh-composer-tool"
                aria-label="添加文件"
                data-testid="attach-button"
                disabled={busy || noNotebook}
                icon={<IconPlusOutlineMedium size={17} />}
                onClick={() => fileInputRef.current?.click()}
              />
            </Tooltip>

            {state.catalogError && (
              <Tooltip label={state.catalogError} portal>
                <span className="dsh-catalog-warning">
                  <IconWarningOutlineMedium size={13} />
                </span>
              </Tooltip>
            )}

            <span className="dsh-composer-spacer" />

            {!noNotebook && (
              <Menu
                open={generationMenuOpen}
                anchor={
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="dsh-composer-generation"
                    aria-label="选择模型和思考强度"
                    disabled={busy}
                    title={
                      effortValue
                        ? `${modelInfo?.label ?? model} · ${
                            EFFORT_LABELS[effortValue] ?? effortValue
                          }`
                        : (modelInfo?.label ?? model)
                    }
                    onClick={() => {
                      setGenerationPane('root');
                      setGenerationMenuOpen(value => !value);
                    }}
                    data-testid="model-trigger"
                  >
                    <span className="dsh-model-label">{modelLabel}</span>
                    {effortValue && (
                      <span className="dsh-effort-label">
                        {EFFORT_LABELS[effortValue] ?? effortValue}
                      </span>
                    )}
                    <IconChevronDownOutlineMedium size={12} />
                  </Button>
                }
                items={generationItems}
                onSelect={id => {
                  if (id === 'generation:model') {
                    setGenerationPane('model');
                    return;
                  }
                  if (id === 'generation:effort') {
                    setGenerationPane('effort');
                    return;
                  }
                  if (id === 'generation:back') {
                    setGenerationPane('root');
                    return;
                  }
                  setGenerationMenuOpen(false);
                  setGenerationPane('root');
                  if (id.startsWith('model:')) {
                    void controller.setModel(id.slice('model:'.length));
                  } else if (id.startsWith('effort:')) {
                    void controller.setEffort(id.slice('effort:'.length));
                  }
                }}
                onClose={() => {
                  setGenerationMenuOpen(false);
                  setGenerationPane('root');
                }}
                align="end"
                side="top"
                portal
                dense
                listClassName="dsh-generation-menu"
              />
            )}

            {busy ? (
              <Tooltip label="停止" portal>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="dsh-send-button is-stop"
                  aria-label="停止"
                  icon={<IconStopFillMedium size={16} />}
                  onClick={() => controller.stop()}
                />
              </Tooltip>
            ) : (
              <Tooltip label="发送" portal>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  className="dsh-send-button"
                  aria-label="发送"
                  disabled={(!draft.trim() && attachments.length === 0) || noNotebook}
                  icon={<IconSendOutlineMedium size={16} />}
                  onClick={submit}
                  data-testid="send-button"
                />
              </Tooltip>
            )}
          </div>
        </div>
        {usage && usage.rounds > 0 && (
          <div className="dsh-usage-bar" aria-label="用量统计" data-testid="usage-bar">
            <span
              className="dsh-usage-item"
              title={`${usage.rounds} 次模型调用，${usage.steps} 次工具调用`}
            >
              <IconRefreshOutlineMedium size={11} />
              {usage.rounds} 轮 {usage.steps} 步
              {tokensPerSecond > 0 ? ` · ${tokensPerSecond} tok/s` : ''}
            </span>
            {usage.totalTokens > 0 && (
              <span
                className="dsh-usage-item"
                title={`prompt ${usage.promptTokens} · completion ${usage.completionTokens} · cached ${usage.cachedTokens}`}
              >
                <IconDatabaseOutlineMedium size={11} />
                {formatTokens(usage.totalTokens)} tok · 缓存命中 {cacheRate}%
              </span>
            )}
            {usage.lastPromptTokens > 0 && (
              <span className="dsh-usage-item" title="最近一次请求的 prompt token 数">
                <IconGaugeOutlineMedium size={11} />
                上下文 {formatTokens(usage.lastPromptTokens)} tok
              </span>
            )}
          </div>
        )}
      </div>

      <Modal
        open={showSettings}
        onClose={() => setShowSettings(false)}
        title="连接与设置"
        description="DeepSeek Harness 的模型、凭据与 Notebook 集成。"
        closeLabel="关闭设置"
        className="dsh-modal dsh-settings-modal"
        contentClassName="dsh-modal-scroll"
        footer={
          <Button
            type="button"
            variant="primary"
            size="md"
            onClick={() => setShowSettings(false)}
          >
            完成
          </Button>
        }
      >
        <SettingsBody
          config={state.config}
          configError={state.configError}
          loading={state.configLoading}
          catalog={state.modelCatalog}
          onRefresh={() => void controller.refresh()}
        />
      </Modal>

      <Modal
        open={showConversations}
        onClose={closeConversations}
        title="对话"
        description={`${state.notebookName ?? '当前 Notebook'} · 对话保存在本机浏览器中`}
        closeLabel="关闭对话列表"
        className="dsh-modal dsh-conversations-modal"
        contentClassName="dsh-modal-scroll"
        footer={
          <Button
            type="button"
            variant="primary"
            size="md"
            icon={<IconPlusOutlineMedium size={16} />}
            disabled={busy || noNotebook}
            onClick={() => {
              closeConversations();
              void controller.newChat();
            }}
          >
            新对话
          </Button>
        }
      >
        <ConversationList
          conversations={state.conversations}
          activeId={state.activeConversationId}
          busy={busy}
          deleteId={deleteId}
          onDelete={id => setDeleteId(id)}
          onCancelDelete={() => setDeleteId(null)}
          onConfirmDelete={id => {
            setDeleteId(null);
            void controller.deleteConversation(id);
          }}
          onRename={(id, title) => void controller.renameConversation(id, title)}
          onSelect={id => {
            closeConversations();
            void controller.selectConversation(id);
          }}
        />
      </Modal>
    </div>
  );
}

function FocusIndicator({
  focus
}: {
  focus: NotebookFocusState | null;
}): JSX.Element | null {
  if (!focus || focus.activeCellIndex === null) {
    return null;
  }
  if (!focus.isEditing) {
    if (
      focus.recentEditing &&
      focus.recentEditing.cellId === focus.activeCellId &&
      Date.now() - focus.recentEditing.at < 10 * 60 * 1000
    ) {
      return (
        <span
          className="dsh-focus-pill is-recent"
          title="你最近在这个单元格中编辑过；DeepSeek 会优先保护它"
        >
          <IconEditOutlineMedium size={12} />
          <span>最近编辑 #{focus.recentEditing.cellIndex}</span>
        </span>
      );
    }
    return (
      <span className="dsh-context-cell" title="当前活动单元格">
        当前 #{focus.activeCellIndex}
      </span>
    );
  }
  const label = focus.editorFocused
    ? `正在编辑 #${focus.editingCellIndex}`
    : `编辑模式 #${focus.editingCellIndex}`;
  return (
    <span
      className={`dsh-focus-pill ${focus.editorFocused ? 'is-focused' : ''}`}
      title={
        focus.editorFocused
          ? `DeepSeek 正在感知你编辑的单元格${focus.cursor ? `，光标位于第 ${focus.cursor.line} 行` : ''}`
          : 'Notebook 仍处于编辑模式；AI 会避免覆盖当前单元格'
      }
    >
      <IconEditOutlineMedium size={12} />
      <span>{label}</span>
      {focus.editorFocused && <span className="dsh-focus-live" />}
    </span>
  );
}

function EmptyNotebook(): JSX.Element {
  return (
    <div className="dsh-empty">
      <div className="dsh-empty-mark">
        <IconCodeOutlineMedium size={22} />
      </div>
      <h2>打开一个 Notebook</h2>
      <p>
        我只会操作你当前打开的
        notebook。打开后，可以直接让我读取、修改、插入或执行单元格。
      </p>
      <div className="dsh-empty-keys">
        <div>
          <kbd>双击</kbd>
          <span>进入编辑</span>
        </div>
        <div>
          <kbd>Esc</kbd>
          <span>退出编辑</span>
        </div>
        <div>
          <kbd>Shift</kbd> + <kbd>Enter</kbd>
          <span>执行单元格</span>
        </div>
      </div>
    </div>
  );
}

function ThreadsLoading(): JSX.Element {
  return (
    <div className="dsh-thread-loading" role="status">
      <StateDot state="ongoing" size={12} />
      <TextShimmer active>正在恢复对话历史…</TextShimmer>
    </div>
  );
}

interface WelcomeProps {
  config: ServerConfig | null;
  configError: string | null;
  loading: boolean;
  threadsError: string | null;
  onStarterPrompt: () => void;
  onOpenSettings: () => void;
}

function Welcome({
  config,
  configError,
  loading,
  threadsError,
  onStarterPrompt,
  onOpenSettings
}: WelcomeProps): JSX.Element {
  const noKey = !loading && !config?.has_api_key;
  return (
    <div className="dsh-welcome">
      <div className="dsh-welcome-mark" aria-hidden="true">
        <FishLogo size={32} />
      </div>
      <h1>探索这一页 Notebook</h1>
      <p className="dsh-welcome-lead">
        编辑器仍然归你：双击改代码、按 <kbd>Esc</kbd> 退出、按 <kbd>Shift+Enter</kbd>{' '}
        执行。需要时再让我读取、修改或运行单元格。
      </p>

      {(configError || noKey) && (
        <div className="dsh-setup-card" role="alert">
          <div className="dsh-setup-title">
            <IconWarningOutlineMedium size={15} />
            <span>{noKey ? '还差一步：连接 DeepSeek' : '服务未连接'}</span>
          </div>
          <p>
            {configError ||
              (config?.key_source === 'none'
                ? '尚未找到 API Key。可以在 DeepSeek Harness 登录后自动读取，或设置环境变量 DEEPSEEK_API_KEY 后重启 JupyterLab。'
                : '请检查服务配置。')}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={onOpenSettings}>
            查看连接设置
          </Button>
        </div>
      )}
      {threadsError && (
        <div className="dsh-setup-card" role="alert">
          <div className="dsh-setup-title">
            <IconWarningOutlineMedium size={15} />
            <span>对话历史暂不可用</span>
          </div>
          <p>{threadsError}</p>
        </div>
      )}

      {!noKey && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="dsh-welcome-action"
          icon={<IconSparkleMedium size={14} />}
          disabled={loading}
          onClick={onStarterPrompt}
        >
          分析当前 Notebook
        </Button>
      )}
      <div className="dsh-welcome-foot">
        <span className="dsh-mini-dot" />
        对话保存在本机，刷新后继续。
      </div>
    </div>
  );
}

function MessageView({ message }: { message: ChatMessage }): JSX.Element {
  if (message.role === 'user') {
    return (
      <div className="dsh-message dsh-message-user">
        <span className="dsh-message-marker" aria-hidden="true" />
        <div className="dsh-message-content">
          <div className="dsh-user-bubble">{message.content}</div>
          {message.attachments && message.attachments.length > 0 && (
            <div className="dsh-message-attachments">
              {message.attachments.map(file => (
                <span className="dsh-attachment-chip" key={file.id}>
                  <IconPaperclipOutlineMedium size={13} />
                  <span className="dsh-attachment-name" title={file.name}>
                    {file.name}
                  </span>
                  <span className="dsh-attachment-size">
                    {formatFileSize(file.size)}
                  </span>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }
  return <AssistantMessageView message={message} />;
}

function AssistantMessageView({ message }: { message: AssistantMessage }): JSX.Element {
  const streaming = message.status === 'streaming';
  const lastTextIndex = message.parts.reduce(
    (last, part, index) => (part.type === 'text' ? index : last),
    -1
  );
  return (
    <div className="dsh-message dsh-message-assistant">
      <span className="dsh-message-marker" aria-hidden="true" />
      <div className="dsh-message-content">
        <div className="dsh-assistant-head">
          <span className="dsh-assistant-name">DeepSeek</span>
          {streaming && (
            <TextShimmer active className="dsh-typing-label">
              生成中
            </TextShimmer>
          )}
          {message.status === 'stopped' && (
            <Tag tone="warning" className="dsh-message-state">
              已停止
            </Tag>
          )}
        </div>
        <div className="dsh-assistant-body">
          {message.parts.length === 0 && streaming && (
            <div className="dsh-typing" aria-label="正在生成">
              <span />
              <span />
              <span />
            </div>
          )}
          {message.parts.map((part, index) => (
            <AssistantPartView
              key={`${message.id}-${index}`}
              part={part}
              streaming={streaming}
              streamThisText={streaming && index === lastTextIndex}
            />
          ))}
          {message.error && (
            <div className="dsh-error-card" role="alert">
              <IconWarningOutlineMedium size={16} />
              <div>
                <strong>这次没有完成</strong>
                <p>{message.error}</p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function AssistantPartView({
  part,
  streaming,
  streamThisText
}: {
  part: AssistantPart;
  streaming: boolean;
  streamThisText: boolean;
}): JSX.Element {
  if (part.type === 'text') {
    return (
      <div className="dsh-markdown">
        <MarkdownText
          text={part.text}
          streaming={streamThisText}
          labels={MARKDOWN_LABELS}
        />
      </div>
    );
  }
  if (part.type === 'reasoning') {
    return <ReasoningBlock text={part.text} streaming={streaming} />;
  }
  return <ToolCard part={part} />;
}

function ReasoningBlock({
  text,
  streaming
}: {
  text: string;
  streaming: boolean;
}): JSX.Element {
  const [open, setOpen] = useState(streaming);
  useEffect(() => {
    setOpen(streaming);
  }, [streaming]);
  return (
    <div className="dsh-reasoning">
      <DisclosureRow
        icon={<IconThinkOutlineMedium size={14} />}
        title={`思考过程 · ${text.length.toLocaleString()} 字`}
        open={open}
        expandable
        running={streaming}
        onToggle={() => setOpen(value => !value)}
        expandOnRowClick
      >
        <div className="dsh-reasoning-text">{text}</div>
      </DisclosureRow>
    </div>
  );
}

function ToolCard({ part }: { part: ToolPart }): JSX.Element {
  const Icon = TOOL_ICONS_COMPONENTS[part.name] ?? IconCodeOutlineMedium;
  const [open, setOpen] = useState(part.status === 'error');
  useEffect(() => {
    if (part.status === 'error') {
      setOpen(true);
    }
  }, [part.status]);
  const state =
    part.status === 'running'
      ? 'ongoing'
      : part.status === 'error'
        ? 'error'
        : part.status === 'stopped'
          ? 'warning'
          : 'done';
  return (
    <div className={`dsh-tool-card dsh-tool-${part.status}`}>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="dsh-tool-row"
        onClick={() => part.detail && setOpen(value => !value)}
        aria-expanded={part.detail ? open : undefined}
      >
        <span className="dsh-tool-glyph" aria-hidden="true">
          <Icon size={14} />
        </span>
        <span className="dsh-tool-label">{part.label}</span>
        <span className="dsh-tool-summary" title={part.summary ?? undefined}>
          {part.summary ?? ''}
        </span>
        <StateDot state={state} size={11} />
        {part.detail && (
          <IconChevronDownOutlineMedium
            size={13}
            className={`dsh-tool-chevron ${open ? 'is-open' : ''}`}
          />
        )}
      </Button>
      {open && part.detail && <pre className="dsh-tool-detail">{part.detail}</pre>}
    </div>
  );
}

function ConversationList({
  conversations,
  activeId,
  busy,
  deleteId,
  onSelect,
  onDelete,
  onCancelDelete,
  onConfirmDelete,
  onRename
}: {
  conversations: ConversationMeta[];
  activeId: string | null;
  busy: boolean;
  deleteId: string | null;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  onCancelDelete: () => void;
  onConfirmDelete: (id: string) => void;
  onRename: (id: string, title: string) => void;
}): JSX.Element {
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');

  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visible = normalizedQuery
    ? conversations.filter(meta =>
        meta.title.toLocaleLowerCase().includes(normalizedQuery)
      )
    : conversations;

  const startRename = (meta: ConversationMeta): void => {
    onCancelDelete();
    setEditingId(meta.id);
    setEditingTitle(meta.title);
  };

  const finishRename = (): void => {
    const id = editingId;
    const title = editingTitle.trim();
    setEditingId(null);
    if (id && title) {
      onRename(id, title);
    }
  };

  if (conversations.length === 0) {
    return (
      <div className="dsh-conversations-empty">
        <IconListPenOutlineMedium size={24} />
        <p>还没有对话。发出第一条消息后会出现在这里。</p>
      </div>
    );
  }

  return (
    <div className="dsh-conversation-shell">
      <div className="dsh-conversation-search">
        <Input
          className="dsh-conversation-search-input"
          icon={<IconSearchOutlineMedium size={14} />}
          value={query}
          placeholder="搜索对话"
          aria-label="搜索对话"
          onChange={event => setQuery(event.currentTarget.value)}
        />
      </div>
      {visible.length === 0 ? (
        <div className="dsh-conversations-empty">
          <IconListPenOutlineMedium size={22} />
          <p>没有匹配的对话。</p>
        </div>
      ) : (
        <div className="dsh-conversation-list" data-testid="conversation-list">
          {visible.map(meta => {
            const active = meta.id === activeId;
            const relative = formatRelative(meta.updatedAt);
            return (
              <div
                className={`dsh-conversation-row ${active ? 'is-active' : ''}`}
                key={meta.id}
                data-testid="conversation-row"
                data-conversation-id={meta.id}
              >
                {editingId === meta.id ? (
                  <div className="dsh-conversation-edit">
                    <span className="dsh-conversation-mark">
                      <IconEditOutlineMedium size={15} />
                    </span>
                    <InlineEditor
                      value={editingTitle}
                      label="重命名对话"
                      onChange={setEditingTitle}
                      onSave={finishRename}
                      onCancel={() => setEditingId(null)}
                      className="dsh-conversation-inline-editor"
                    />
                  </div>
                ) : deleteId === meta.id ? (
                  <div className="dsh-conversation-confirm">
                    <span>删除这个对话？</span>
                    <div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={onCancelDelete}
                      >
                        取消
                      </Button>
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        onClick={() => onConfirmDelete(meta.id)}
                      >
                        删除
                      </Button>
                    </div>
                  </div>
                ) : (
                  <>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="dsh-conversation-main"
                      disabled={busy}
                      onClick={() => onSelect(meta.id)}
                    >
                      <span className="dsh-conversation-mark">
                        {active ? (
                          <IconCheckOutlineMedium size={15} />
                        ) : (
                          <IconListPenOutlineMedium size={15} />
                        )}
                      </span>
                      <span className="dsh-conversation-copy">
                        <span className="dsh-conversation-title" title={meta.title}>
                          {meta.title}
                        </span>
                        <span className="dsh-conversation-meta">
                          {meta.messageCount} 条 · {relative}
                        </span>
                      </span>
                      {active && (
                        <Tag tone="info" className="dsh-active-tag">
                          当前
                        </Tag>
                      )}
                    </Button>
                    <div className="dsh-conversation-actions">
                      <Tooltip
                        label={busy ? '正在生成，暂不能重命名' : '重命名对话'}
                        portal
                      >
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="dsh-icon-button dsh-conversation-rename"
                          aria-label="重命名对话"
                          disabled={busy}
                          icon={<IconEditOutlineMedium size={15} />}
                          onClick={() => startRename(meta)}
                        />
                      </Tooltip>
                      <Tooltip
                        label={busy ? '正在生成，暂不能删除' : '删除对话'}
                        portal
                      >
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="dsh-icon-button dsh-conversation-delete"
                          aria-label="删除对话"
                          disabled={busy}
                          icon={<IconTrashOutlineMedium size={15} />}
                          onClick={() => onDelete(meta.id)}
                        />
                      </Tooltip>
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function SettingsBody({
  config,
  configError,
  loading,
  catalog,
  onRefresh
}: {
  config: ServerConfig | null;
  configError: string | null;
  loading: boolean;
  catalog: ChatViewState['modelCatalog'];
  onRefresh: () => void;
}): JSX.Element {
  const connected = !!config?.has_api_key;
  const sourceLabel =
    config?.key_source === 'env'
      ? '环境变量 DEEPSEEK_API_KEY'
      : config?.key_source === 'dsh'
        ? 'DeepSeek Harness 本地凭据'
        : '未检测到';
  return (
    <div className="dsh-settings-body">
      <div className="dsh-settings-status">
        <StateDot state={connected ? 'done' : 'warning'} size={10} />
        <div>
          <strong>
            {loading
              ? '正在检查连接…'
              : connected
                ? 'DeepSeek 已连接'
                : 'DeepSeek 未连接'}
          </strong>
          <p>
            {configError ??
              (connected
                ? '请求经由 Jupyter Server 安全代理，API Key 不会进入浏览器。'
                : '需要配置 API Key 才能开始对话。')}
          </p>
        </div>
      </div>

      <dl className="dsh-settings-grid">
        <div>
          <dt>默认模型</dt>
          <dd>{config?.model ?? '—'}</dd>
        </div>
        <div>
          <dt>API 地址</dt>
          <dd title={config?.api_base}>{config?.api_base ?? '—'}</dd>
        </div>
        <div>
          <dt>凭据来源</dt>
          <dd>{sourceLabel}</dd>
        </div>
        <div>
          <dt>最大输出</dt>
          <dd>{config ? config.max_tokens.toLocaleString() : '—'} tokens</dd>
        </div>
      </dl>

      {catalog && (
        <div className="dsh-settings-note dsh-settings-model-note">
          <IconSparkleMedium size={14} />
          <span>
            已加载 {catalog.models.length} 个模型
            {catalog.catalog_available ? '' : '（当前使用默认模型）'}。
            模型与思考强度按对话单独保存。
          </span>
        </div>
      )}

      {!connected && !loading && (
        <div className="dsh-settings-help">
          <h3>如何连接</h3>
          <ol>
            <li>
              登录 DeepSeek Harness，插件会自动读取{' '}
              <code>~/.dsh/.credentials.yaml</code> 中的 API Key。
            </li>
            <li>
              或者在启动 JupyterLab 的终端中设置 <code>DEEPSEEK_API_KEY</code>
              ，然后重启服务。
            </li>
          </ol>
          <p className="dsh-settings-note">
            {config?.dsh_detected
              ? '已检测到 DeepSeek Harness 配置目录，但没有找到可用 Key。'
              : '未检测到 DeepSeek Harness 配置目录，请使用环境变量方式。'}
          </p>
        </div>
      )}

      <div className="dsh-settings-native">
        <h3>编辑器仍然是 JupyterLab 的原生编辑器</h3>
        <p>
          对话修改通过共享 cell model 完成；双击单元格编辑、<kbd>Esc</kbd> 退出、
          <kbd>Shift</kbd>+<kbd>Enter</kbd> 执行都由 JupyterLab
          自己处理。插件会感知当前编辑焦点，模型在动手前能看到你正在编辑哪个
          cell、光标位置以及选中的文本。
        </p>
      </div>

      <div className="dsh-settings-actions">
        <Button
          type="button"
          variant="outline"
          size="sm"
          icon={<IconRefreshOutlineMedium size={15} />}
          disabled={loading}
          onClick={onRefresh}
        >
          {loading ? '检查中…' : '刷新连接与模型'}
        </Button>
      </div>
      <p className="dsh-settings-version">
        dsh-jupyterlab {config?.extension_version ?? ''}
      </p>
    </div>
  );
}

class ChatErrorBoundary extends React.Component<
  { controller: ChatController; children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { controller: ChatController; children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  componentDidCatch(error: Error): void {
    // eslint-disable-next-line no-console
    console.error('DeepSeek chat panel error', error);
  }

  render(): React.ReactNode {
    if (this.state.error) {
      return (
        <div className="dsh-crash">
          <div className="dsh-crash-title">对话面板遇到了一个渲染问题</div>
          <p>{this.state.error.message}</p>
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={() => {
              this.setState({ error: null });
              void this.props.controller.newChat();
            }}
          >
            重置对话面板
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}

function useDshThemeHost(): void {
  useEffect(() => {
    const body = document.body;
    body.classList.add('dsh-dsh-theme');
    const apply = (): void => {
      body.dataset.dshTheme = isJupyterThemeDark() ? 'dark' : 'light';
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(body, {
      attributes: true,
      attributeFilter: [
        'class',
        'data-jp-theme-light',
        'data-jp-theme-name',
        'data-jp-theme-scrollbars'
      ]
    });
    return () => {
      observer.disconnect();
      body.classList.remove('dsh-dsh-theme');
      delete body.dataset.dshTheme;
    };
  }, []);
}

function isJupyterThemeDark(): boolean {
  const body = document.body;
  const themeLight = body.getAttribute('data-jp-theme-light');
  if (themeLight === 'true') {
    return false;
  }
  if (themeLight === 'false') {
    return true;
  }
  const themeName = body.getAttribute('data-jp-theme-name') ?? '';
  return /dark|high contrast/i.test(themeName);
}

function compactModelLabel(label: string): string {
  return label
    .replace(/^DeepSeek[-\s]*/i, '')
    .replace(/-/g, ' ')
    .trim();
}

function formatRelative(at: number): string {
  const value = relativeTime(at, Date.now());
  switch (value.unit) {
    case 'now':
      return '刚刚';
    case 'minutes':
      return `${value.n} 分钟前`;
    case 'hours':
      return `${value.n} 小时前`;
    case 'days':
      return `${value.n} 天前`;
    case 'months':
      return `${value.n} 个月前`;
    case 'years':
      return `${value.n} 年前`;
    default:
      return '';
  }
}

function scrollToBottom(node: HTMLDivElement | null): void {
  if (!node) {
    return;
  }
  window.requestAnimationFrame(() => {
    node.scrollTop = node.scrollHeight;
  });
}
